import * as fs from 'fs';
import * as path from 'path';
import { log } from './log';
import { CMD_NAME } from './constants';
import { hookRefs, prepareHookDataDir, recordCommit } from './scan/commit';
import type { CommitRecord } from './scan/commit';
import { writeProjectView } from './page/viewExport';
import { acquireFileLock, withFileLock, LockBusyError } from './util/fileLock';
import { writeAtomic } from './util/fsAtomic';
import { errorText } from './util/text';

/** How long a hook waits for the one before it (same project) before it gives up with 'skipped: busy'. */
const HOOK_LOCK_WAIT_MS = 10 * 60_000;
/** b629 (rule B): a live hook keeps its lock this long; the age test only guards against a reused or hung pid. */
const HOOK_LOCK_MAX_AGE_MS = 6 * 60 * 60_000;
/** last-hook.txt keeps this many lines, newest last. */
const HOOK_LOG_LINES = 20;
/** b1116: the runs waiting to be recorded, one JSON line each (QueuedHook), in the data dir. */
const HOOK_QUEUE_FILE = 'hook.queue';
/** b1116: held by the one hook that waits for hook.lock; a hook that finds it held only queues its run and exits. */
const HOOK_WAIT_FILE = 'hook.wait';
/** b1116: hook.queue.lock guards a read or write of the small queue file only. */
const HOOK_QUEUE_LOCK_WAIT_MS = 30_000;

export interface HookOpts {
  store?: string;
  lockWaitMs?: number;
  /** HEAD sha the hook block read when git fired the hook (`--head`); absent for blocks installed before 0.8.0. */
  head?: string;
  /** ORIG_HEAD sha the post-merge block read (`--orig-head`); absent when git had none, or for old blocks. */
  origHead?: string;
}

type HookShas = { head: string | null; origHead: string | null };

/** b1116: one hook run waiting in hook.queue: its kind, the shas git had when it fired, when it fired, a sha read error. */
interface QueuedHook extends HookShas {
  kind: 'post-commit' | 'post-merge';
  at: number;
  error?: string;
}

/** A full commit sha as `git rev-parse --verify` prints it. */
const SHA_RE = /^[0-9a-f]{40}$/;

/**
 * HEAD and ORIG_HEAD for this run. The hook block (0.8.0 on) reads them in the foreground and passes them, so a
 * hook whose node start is slow still records its own commit. A passed value that is not a 40-hex sha is ignored
 * (logged) and read late with hookRefs, as are both when nothing was passed (a block installed before 0.8.0).
 * post-merge: a valid --head without --orig-head means the block found no ORIG_HEAD, so none is read late
 * (a later git command may have written one since). post-commit never needs ORIG_HEAD.
 */
function hookShas(kind: 'post-commit' | 'post-merge', repoRoot: string, opts: HookOpts): HookShas {
  if (opts.head === undefined && opts.origHead === undefined) return hookRefs(repoRoot);
  const head = passedSha('--head', opts.head);
  const origHead = kind === 'post-merge' ? passedSha('--orig-head', opts.origHead) : null;
  const origKnown = kind === 'post-commit' || origHead !== null || (head !== null && opts.origHead === undefined);
  if (head !== null && origKnown) return { head, origHead };
  const late = hookRefs(repoRoot);
  log('hook', 'shas read late', { kind, head: late.head, origHead: late.origHead });
  return { head: head ?? late.head, origHead: origKnown ? origHead : late.origHead };
}

/** The passed sha when it is a full sha; null (logged) when absent or malformed. */
function passedSha(flag: string, value: string | undefined): string | null {
  if (value === undefined) return null;
  if (SHA_RE.test(value)) return value;
  log('hook', 'ignored a malformed sha', { flag, value });
  return null;
}

/** The fields of one last-hook.txt line; '-' where the run did not get that far. */
interface HookLine {
  kind: string;
  head: string;
  refs: string;
  drift: string;
  page: string;
  result: string;
}

/**
 * Logic behind `c4pm hook <kind>` (what the git hooks run in the background).
 * NEVER throws: a failing hook must never block git. Steps: capture HEAD and ORIG_HEAD (before any wait), find the
 * project (no anchor: return, nothing created), append this run to `<dataDir>/hook.queue` (b1116), then take
 * `<dataDir>/hook.wait` without waiting: when another hook holds it, that hook is waiting and will record this run,
 * so this one exits at once (rapid commits keep one running and one waiting process, not one per commit). Else wait
 * for `<dataDir>/hook.lock` (one hook per project at a time; up to 10 min, then 'skipped: busy', the run stays
 * queued), give hook.wait up, and record every queued run (runQueued): Project & scan records the commit
 * (recordCommit), Page build writes the page once after the last. Every recorded run appends one line to
 * `<dataDir>/last-hook.txt` (last 20 kept): start, kind, head, refs recorded, drift, page, seconds, peak memory,
 * result ('ok' / 'skipped: busy' / 'failed: msg').
 * opts.lockWaitMs: how long to wait for the lock (default 10 min; tests use a short one).
 * opts.head / opts.origHead: the shas the hook block read when git fired the hook (see hookShas).
 */
export function runHook(kind: string, repoRoot: string, opts: HookOpts = {}): void {
  const startMs = Date.now();
  log('hook', 'start', { kind, repoRoot, opts });
  try {
    if (kind !== 'post-commit' && kind !== 'post-merge') {
      log('hook', 'unknown kind, nothing to do', { kind });
      return;
    }
    // first thing, before waiting for the lock: a queued hook must record the state git had when it fired
    let refs: HookShas | null = null;
    let refsError: unknown = null;
    try {
      refs = hookShas(kind, repoRoot, opts);
    } catch (err) {
      refsError = err; // reported in last-hook.txt below once the project is known
    }

    const dataDir = prepareHookDataDir(repoRoot);
    if (!dataDir) {
      log('hook', 'no anchor, silent no-op', { repoRoot });
      return;
    }

    // b1116: queue this run's commit, then wait only if no other hook is waiting already: that one records it.
    const entry: QueuedHook = { kind, head: refs?.head ?? null, origHead: refs?.origHead ?? null, at: startMs };
    if (refsError) entry.error = errorText(refsError);
    updateHookQueue(dataDir, queue => [...queue, entry]);
    let releaseWait: () => void;
    try {
      releaseWait = acquireFileLock(path.join(dataDir, HOOK_WAIT_FILE), { waitMs: 0, maxAgeMs: HOOK_LOCK_MAX_AGE_MS });
    } catch (err) {
      if (!(err instanceof LockBusyError)) throw err;
      log('hook', 'queued: the waiting hook records this commit', { kind, repoRoot, head: entry.head });
      return;
    }

    try {
      withFileLock(path.join(dataDir, 'hook.lock'), () => {
        releaseWait(); // from here a new hook waits in our place; we take only what is queued now
        runQueued(repoRoot, dataDir, opts);
      }, { waitMs: opts.lockWaitMs ?? HOOK_LOCK_WAIT_MS, maxAgeMs: HOOK_LOCK_MAX_AGE_MS });
    } catch (err) {
      // the lock itself: held past the wait, or the lock file could not be made; the queue stays for the next hook
      const line = lineOf(entry);
      line.result = err instanceof LockBusyError ? 'skipped: busy' : `failed: ${errorText(err)}`;
      log('hook', 'not run', { kind, repoRoot, result: line.result });
      appendHookLine(path.join(dataDir, 'last-hook.txt'), startMs, line);
    } finally {
      releaseWait();
    }
  } catch (err) {
    log('hook', 'failed (swallowed)', { kind, repoRoot, error: errorText(err) });
  }
}

/**
 * b1116: the hook runs queued in `<dataDir>/hook.queue` (oldest first) while holding hook.lock: each is recorded and
 * gets its own last-hook.txt line (its start = when its hook fired); the page is written once, after the last. The
 * runs taken are then removed from the head of the queue (hooks only append at its end, and only the hook.lock holder
 * removes). Runs queued after the read are left for the hook waiting next. Never throws for one run: its line says failed.
 */
function runQueued(repoRoot: string, dataDir: string, opts: { store?: string }): void {
  const batch = updateHookQueue(dataDir, queue => queue);
  const logFile = path.join(dataDir, 'last-hook.txt');
  batch.forEach((entry, i) => {
    const line = lineOf(entry);
    try {
      if (entry.error !== undefined) throw new Error(entry.error);
      runLocked(entry.kind, repoRoot, opts, entry, line, i === batch.length - 1);
    } catch (err) {
      line.result = `failed: ${errorText(err)}`;
      log('hook', 'failed', { kind: entry.kind, repoRoot, error: errorText(err) });
    } finally {
      appendHookLine(logFile, entry.at, line); // inside the lock: two hooks never write the file at once
    }
  });
  if (batch.length > 0) updateHookQueue(dataDir, queue => queue.slice(batch.length));
  log('hook', 'queue run', { runs: batch.length });
}

/** The last-hook.txt fields of a queued run before it starts. */
function lineOf(entry: QueuedHook): HookLine {
  return { kind: entry.kind, head: entry.head?.slice(0, 7) ?? '-', refs: '-', drift: '-', page: '-', result: 'ok' };
}

/**
 * b1116: read `<dataDir>/hook.queue` (one JSON run per line; lines that are not a run are dropped), write what `fn`
 * returns when it differs, and return what was read; all inside `hook.queue.lock` (a short wait: only reads and
 * writes of this small file run inside it).
 */
function updateHookQueue(dataDir: string, fn: (queue: QueuedHook[]) => QueuedHook[]): QueuedHook[] {
  const file = path.join(dataDir, HOOK_QUEUE_FILE);
  return withFileLock(`${file}.lock`, () => {
    const queue = readLines(file).map(parseQueued).filter((e): e is QueuedHook => e !== null);
    const next = fn(queue);
    if (next !== queue) writeAtomic(file, next.map(e => JSON.stringify(e) + '\n').join(''));
    return queue;
  }, { waitMs: HOOK_QUEUE_LOCK_WAIT_MS });
}

/** One hook.queue line as a run; null when it is not one. */
function parseQueued(text: string): QueuedHook | null {
  try {
    const e = JSON.parse(text) as Partial<QueuedHook>;
    if (e.kind !== 'post-commit' && e.kind !== 'post-merge') return null;
    if (typeof e.at !== 'number') return null;
    const sha = (v: unknown): string | null => (typeof v === 'string' && SHA_RE.test(v) ? v : null);
    const out: QueuedHook = { kind: e.kind, head: sha(e.head), origHead: sha(e.origHead), at: e.at };
    if (typeof e.error === 'string') out.error = e.error;
    return out;
  } catch {
    return null;
  }
}

/** The hook's work while holding the lock; fills `line` as it goes. writePage false: no page (b1116). Throws like the work it does. */
function runLocked(
  kind: 'post-commit' | 'post-merge',
  repoRoot: string,
  opts: { store?: string },
  refs: { head: string | null; origHead: string | null } | null,
  line: HookLine,
  writePage = true,
): void {
  const record = recordCommit(repoRoot, kind, {
    store: opts.store,
    head: refs?.head ?? undefined,
    origHead: refs?.origHead ?? undefined,
  });
  if (!record) {
    // the anchor was there a moment ago (prepareHookDataDir): it went away while this hook waited
    throw new Error('project anchor disappeared');
  }
  line.refs = record.recorded.length > 0 ? record.recorded.map(c => c.slice(0, 7)).join(' ') : 'none';
  line.drift = driftText(kind, record);

  if (record.drift) {
    const drift = record.drift;
    log('hook', 'drift written', drift);
    if (process.stdout.isTTY) {
      console.log(`${CMD_NAME}: ${drift.changes} warning+ changes since before the merge; details in ${drift.file}`);
    }
  } else if (record.driftError !== undefined) {
    log('hook', 'merge diff failed', { error: record.driftError });
  }

  if (record.viewOnCommit && !writePage) {
    line.page = 'later'; // b1116: a queued run before the last; the last one writes the page
  } else if (record.viewOnCommit) {
    const outFile = writeProjectView(repoRoot, { store: opts.store });
    line.page = 'written';
    log('hook', 'page refreshed', { outFile, projectDir: record.projectDir });
  } else {
    line.page = 'off';
    log('hook', 'viewOnCommit is false, page not refreshed');
  }
}

function driftText(kind: string, record: CommitRecord): string {
  if (kind !== 'post-merge') return 'skipped: not a merge';
  if (record.drift) return `${record.drift.changes} changes`;
  if (record.driftError !== undefined) return `error: ${oneLine(record.driftError)}`;
  return `skipped: ${record.driftSkipped ?? 'unknown'}`;
}

/**
 * Append one line to last-hook.txt, keeping the newest HOOK_LOG_LINES, written atomically. Columns:
 * start (ISO) | kind | head sha7 | refs recorded | drift | page | seconds | peak memory | result.
 */
function appendHookLine(file: string, startMs: number, line: HookLine): void {
  const seconds = ((Date.now() - startMs) / 1000).toFixed(1);
  const text = [
    new Date(startMs).toISOString(),
    line.kind,
    `head ${line.head}`,
    `refs ${line.refs}`,
    `drift ${line.drift}`,
    `page ${line.page}`,
    `${seconds} s`,
    // b640: resourceUsage().maxRSS, labelled as such: on macOS it leaves out compressed and swapped pages,
    // so Activity Monitor's footprint can be higher.
    `maxRSS ${peakMemoryMb()} MB`,
    oneLine(line.result),
  ].join(' | ');
  const old = readLines(file);
  writeAtomic(file, [...old, text].slice(-HOOK_LOG_LINES).join('\n') + '\n');
  log('hook', 'last-hook.txt', { file, line: text });
}

/** The lines of a text file; none when it does not exist yet. */
function readLines(file: string): string[] {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  return text.split('\n').filter(l => l.length > 0);
}

/** Peak resident memory of this process in MB: resourceUsage().maxRSS (KB on node), else the current rss. */
function peakMemoryMb(): number {
  const maxRssKb = typeof process.resourceUsage === 'function' ? process.resourceUsage().maxRSS : 0;
  const bytes = maxRssKb > 0 ? maxRssKb * 1024 : process.memoryUsage().rss;
  return Math.round(bytes / (1024 * 1024));
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
