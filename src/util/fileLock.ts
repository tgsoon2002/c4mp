import * as fs from 'fs';

/** Options of withFileLock: how long to wait for a held lock, when a lock is stale, how often to look again. */
export interface FileLockOptions {
  /** Give up after this long and throw LockBusyError (default 10 min). */
  waitMs?: number;
  /** A lock older than this is stale, whoever holds it (default 30 min; guards against a reused pid). */
  maxAgeMs?: number;
  /** Sleep between two tries (default 200 ms). */
  pollMs?: number;
  /** b714: called once, when the lock is first found held by a live holder (its `pid time`, null when not in that form). */
  onWait?: (holder: { pid: number; time: number } | null) => void;
}

/** The lock stayed held by another live holder for the whole wait. `code` is 'ELOCKBUSY'. */
export class LockBusyError extends Error {
  readonly code = 'ELOCKBUSY';
  constructor(
    readonly lockFile: string,
    /** The holder's pid, or null when the lock file is empty or not in the `pid time` form. */
    readonly holderPid: number | null,
    waitedMs: number,
    /** b1112: what the lock file held when given up (says why the holder is unknown); omitted: not said. */
    holderText?: string | null,
  ) {
    super(`lock ${lockFile} is held by ${holderPid === null ? `an unknown holder${unknownWhy(holderText)}` : `pid ${holderPid}`}; waited ${waitedMs} ms`);
    this.name = 'LockBusyError';
  }
}

/**
 * b1112: why a lock's holder is unknown, from the lock's text: ` (empty lock file)`, ` (lock file cannot be read)` or
 * ` (lock file is not in the '<pid> <time>' form)`; '' when the text was not given.
 */
function unknownWhy(text: string | null | undefined): string {
  if (text === undefined) return '';
  if (text === null) return ' (lock file cannot be read)';
  return text === '' ? ' (empty lock file)' : ` (lock file is not in the '<pid> <time>' form)`;
}

/**
 * b733: an EMPTY lock file older than this is stale. tryCreate writes `<pid> <time>` right after its 'wx' create
 * (microseconds apart), so a lock still empty after 5 s is a taker killed in between, not one about to write.
 * 5 s leaves room for a busy or swapping machine; a live taker stalled longer than that between the two calls
 * can lose its lock to another taker (accepted, like the check-then-unlink race below).
 */
const EMPTY_LOCK_STALE_MS = 5_000;

/** What a lock file held when it was looked at: its text (null = could not be read) and its mtime. */
interface Seen {
  text: string | null;
  mtimeMs: number;
}

/**
 * Run `fn` while holding the exclusive lock file `lockFile`, then release it; returns what `fn` returns.
 * Synchronous: every caller is (waits sleep with Atomics.wait). Not re-entrant: the same process taking the same
 * lock again waits for itself until waitMs.
 *
 * Take: create the file with 'wx' (fails when it exists) and write `<pid> <time ms>` into it.
 * When it exists, the holder is read: the lock is stale when that pid is dead (`process.kill(pid, 0)` gives ESRCH;
 * EPERM means alive) or the time is older than maxAgeMs. An empty lock (its creator may not have written yet) counts
 * as held until its mtime is older than EMPTY_LOCK_STALE_MS (5 s; b733), an unreadable one or one in another form
 * until its mtime is older than maxAgeMs. A stale lock is removed only if it still holds
 * what was read (re-read right before unlink), then the take is tried again. A held lock is polled every pollMs
 * until waitMs, then LockBusyError (names the file and the holder pid).
 * Two waiters breaking the same stale lock: the content check keeps one from removing the lock the other just took,
 * except in the moment between that check and the unlink (accepted; local filesystems only, 'wx' is not safe on
 * network mounts). `fn` runs in try/finally; the lock is removed after it only if it still holds our own content.
 * Any other file error is thrown unchanged.
 */
export function withFileLock<T>(lockFile: string, fn: () => T, opts: FileLockOptions = {}): T {
  const release = acquireFileLock(lockFile, opts);
  try {
    return fn();
  } finally {
    release();
  }
}

/**
 * b714/b715: take the lock as withFileLock does and return its release (removes the lock only while it still holds our
 * content; a second call does nothing). For a holder that cannot wrap its work in one synchronous fn: the CLI holds the
 * project write lock from before its action until after it (src/util/writeLock.ts).
 */
export function acquireFileLock(lockFile: string, opts: FileLockOptions = {}): () => void {
  const waitMs = opts.waitMs ?? 10 * 60_000;
  const maxAgeMs = opts.maxAgeMs ?? 30 * 60_000;
  const pollMs = opts.pollMs ?? 200;
  const own = `${process.pid} ${Date.now()}`;
  const start = Date.now();
  let told = false;

  while (!tryCreate(lockFile, own)) {
    const seen = look(lockFile);
    if (!seen) continue; // released between our create and our read: try again at once
    if (isStale(seen, maxAgeMs)) {
      const again = look(lockFile);
      if (again && again.text === seen.text && again.mtimeMs === seen.mtimeMs) removeIfPresent(lockFile);
      continue;
    }
    const waited = Date.now() - start;
    if (waited >= waitMs) throw new LockBusyError(lockFile, holderOf(seen.text)?.pid ?? null, waited, seen.text);
    if (!told) {
      told = true;
      opts.onWait?.(holderOf(seen.text));
    }
    sleep(Math.min(pollMs, waitMs - waited));
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const now = look(lockFile);
    if (now && now.text === own) removeIfPresent(lockFile);
  };
}

/** Create the lock with our content; false when it already exists. A failed write removes the half-made lock. */
function tryCreate(lockFile: string, own: string): boolean {
  let fd: number;
  try {
    fd = fs.openSync(lockFile, 'wx');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
  try {
    fs.writeSync(fd, own);
  } catch (err) {
    fs.closeSync(fd);
    removeIfPresent(lockFile);
    throw err;
  }
  fs.closeSync(fd);
  return true;
}

/** The lock's mtime and text; null when there is no lock file. A text that cannot be read is null (held until maxAge). */
function look(lockFile: string): Seen | null {
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(lockFile).mtimeMs;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    return { text: fs.readFileSync(lockFile, 'utf8'), mtimeMs };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return { text: null, mtimeMs };
  }
}

/** `<pid> <time ms>` from a lock's text; null when the text is missing, empty or in another form. */
function holderOf(text: string | null): { pid: number; time: number } | null {
  const m = text === null ? null : /^(\d+) (\d+)$/.exec(text);
  if (!m) return null;
  const pid = Number(m[1]);
  return pid > 0 ? { pid, time: Number(m[2]) } : null;
}

function isStale(seen: Seen, maxAgeMs: number): boolean {
  const holder = holderOf(seen.text);
  // b733: an empty lock is a taker killed between its 'wx' create and its write (microseconds apart)
  if (seen.text === '') return Date.now() - seen.mtimeMs > Math.min(EMPTY_LOCK_STALE_MS, maxAgeMs);
  if (!holder) return Date.now() - seen.mtimeMs > maxAgeMs;
  return Date.now() - holder.time > maxAgeMs || !isAlive(holder.pid);
}

/** Whether a process with this pid exists: ESRCH = no, EPERM = yes (another user's); any other error is thrown. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return false;
    if (code === 'EPERM') return true;
    throw err;
  }
}

function removeIfPresent(file: string): void {
  try {
    fs.unlinkSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/** Block this thread for `ms` (no busy loop). */
function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(1, ms));
}
