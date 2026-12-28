import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isSystemFolder } from './util/projectSignature';
import { IGNORE_DIRS } from './constants';
import { isAnchorExportDir } from './paths';
import { log } from './log';
import { createIgnoreMatcher } from './ignoreMatch';
import type { IgnoreMatcher } from './ignoreMatch';
import { withLanguageIgnores } from './languages/registry';
import { errorText } from './util/text';

/**
 * b679 (SV3): an input root and its file filter, shared by the watcher (watchRoots) and the fingerprint
 * (src/scan/fingerprint.ts). Which roots a project has: projectInputRoots (src/scan/inputs.ts).
 */

/** One folder a page build reads. */
export interface InputRoot {
  /** Absolute folder (it may not exist yet: then it holds nothing). */
  dir: string;
  /** File extensions with the dot ('.ts', '.c4', ...): other files are never reported. */
  extensions: string[];
  /** false: only the files directly in `dir`. */
  recursive: boolean;
  /** When set, only these file names directly in `dir` (a dot name such as `.c4pmrc.json` is allowed). */
  files?: string[];
}

/** What inputDropReason needs besides the root: the repo (ignore patterns are repo-relative) and the matcher. */
export interface InputFilter {
  repoRoot: string;
  /** config.ignore plus the languages' default ignores (inputFilter builds it). */
  ignore: IgnoreMatcher;
}

/** The filter of one repo: config.ignore plus the languages' default ignores (as the source walk uses them). */
export function inputFilter(repoRoot: string, config: { ignore?: string[]; languages?: string[] }): InputFilter {
  return { repoRoot: path.resolve(repoRoot), ignore: createIgnoreMatcher(withLanguageIgnores(config.ignore, config.languages)) };
}

/** b1351: <home>/Library, /Applications, /AppData and what is inside them are never inputs, unless the repo itself lives in one. */
function isInSkippedSystemFolder(abs: string, repoRoot: string): boolean {
  const home = os.homedir();
  return isSystemFolder(abs, home) && !isSystemFolder(repoRoot, home);
}

/**
 * Why `absFile` is not an input of `root`, or null when it is. Below the root: a dot folder or dot file, an
 * IGNORE_DIRS folder (`out/` among them) or the anchor's `C4PM/` export folder drop it (so a root may sit inside
 * `.c4pm/`); inside the repo the ignore and language patterns apply to the repo-relative path (as the source walk and
 * .c4 discovery do); last the root's names and extensions.
 */
export function inputDropReason(root: InputRoot, absFile: string, filter: InputFilter): string | null {
  const rel = path.relative(root.dir, absFile).split(path.sep).join('/');
  if (!rel) return 'empty path';
  if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) return 'outside root';
  const segments = rel.split('/');
  if (!root.recursive && segments.length > 1) return 'not directly in root';
  if (root.files) {
    if (!root.files.includes(rel)) return 'name not listed';
  } else if (segments.some(s => s.startsWith('.'))) {
    return 'dot-dir';
  }
  const ignoredDir = segments.find(s => IGNORE_DIRS.includes(s));
  if (ignoredDir) return `ignore-dir ${ignoredDir}`;
  if (isInSkippedSystemFolder(absFile, filter.repoRoot)) return 'system-folder';
  for (let i = 0; i < segments.length - 1; i++) {
    if (isAnchorExportDir(path.join(root.dir, ...segments.slice(0, i + 1)))) return 'anchor-export-dir';
  }
  const repoRel = path.relative(filter.repoRoot, absFile).split(path.sep).join('/');
  if (!repoRel.startsWith('../') && !path.isAbsolute(repoRel) && filter.ignore.matches(repoRel)) return 'ignore-pattern';
  if (!root.extensions.includes(path.extname(rel))) return 'extension-not-matched';
  return null;
}

/** The files of `root` that inputDropReason accepts: absolute, sorted; a missing folder gives none. */
export function inputRootFiles(root: InputRoot, filter: InputFilter): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR') return;
      throw err;
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (root.recursive && walksInto(e.name, abs, filter)) walk(abs);
      } else if (e.isFile() && inputDropReason(root, abs, filter) === null) {
        out.push(abs);
      }
    }
  };
  walk(root.dir);
  return out.sort();
}

/**
 * Whether the walk of a recursive root goes into folder `abs` (named `name`). b1113 (polling walks this often): a dot
 * or IGNORE_DIRS folder holds no input (inputDropReason drops its files), nor a system folder (b1351).
 */
function walksInto(name: string, abs: string, filter: InputFilter): boolean {
  return !name.startsWith('.') && !IGNORE_DIRS.includes(name) && !isInSkippedSystemFolder(abs, filter.repoRoot);
}

/**
 * The folders of `root` the input walk goes into: root.dir first, then (recursive only) every folder below it that
 * walksInto allows. A missing folder gives none. watchRoots watches each one on its own where fs.watch is not
 * natively recursive (WatchTuning.nativeRecursive).
 */
export function inputRootFolders(root: InputRoot, filter: InputFilter): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR') return;
      throw err;
    }
    out.push(dir);
    if (!root.recursive) return;
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory() && walksInto(e.name, abs, filter)) walk(abs);
    }
  };
  walk(root.dir);
  return out;
}

/** b1113: fs.watch, or a stand-in with the same call (tests inject one that fails). */
export type WatchFn = (dir: string, options: { recursive: boolean }, listener: (eventType: string, filename: string | null) => void) => fs.FSWatcher;

/** Polling after a failed watch: the first interval and the cap (ms); the interval doubles while nothing changes. */
export const DEFAULT_POLL = { minMs: 2000, maxMs: 30000 };

/**
 * b1113: what watchRoots does when watching fails. A watch failure on a folder that is still there (EMFILE, ENOSPC, ...)
 * is not retried: the watchers close and the roots are polled (DEFAULT_POLL unless `poll`); `onFallback` hears it once.
 */
export interface WatchTuning {
  watch?: WatchFn;
  poll?: { minMs: number; maxMs: number };
  /** Called once, when polling takes over, with the watch error and the polling intervals. */
  onFallback?: (err: unknown, poll: { minMs: number; maxMs: number }) => void;
  /** Called at each poll with the interval that came before it (debug and tests). */
  onPoll?: (delayMs: number) => void;
  /**
   * false: a recursive root is watched folder by folder (one non-recursive watcher each, new folders added as they
   * appear). Node's recursive fs.watch is native on macOS and Windows only; on Linux it watches each file's inode, so a
   * file replaced by rename (writeAtomic) is seen once and its later changes never. Default: NATIVE_RECURSIVE_WATCH with
   * the real fs.watch, true with an injected `watch`.
   */
  nativeRecursive?: boolean;
}

/** fs.watch(dir, { recursive: true }) is the OS's own on these platforms (see WatchTuning.nativeRecursive). */
export const NATIVE_RECURSIVE_WATCH = process.platform === 'darwin' || process.platform === 'win32';

/** b1214: the polling intervals of a tuning (DEFAULT_POLL unless set), at least 1 ms, the cap not below the first. */
export function pollIntervals(poll?: { minMs: number; maxMs: number }): { minMs: number; maxMs: number } {
  const minMs = Math.max(1, poll?.minMs ?? DEFAULT_POLL.minMs);
  return { minMs, maxMs: Math.max(minMs, poll?.maxMs ?? DEFAULT_POLL.maxMs) };
}

/**
 * b1113/b1214: the polling loop of a watch that fell back. `tick` runs after `poll.minMs`, then again after an interval
 * that doubles while it returns false (nothing changed) up to `poll.maxMs` and drops back to `poll.minMs` after a change.
 * A tick that throws is logged and counts as no change. `onPoll` hears the interval before each tick. Returns the stop.
 */
export function pollWithBackoff(poll: { minMs: number; maxMs: number }, tick: () => boolean, onPoll?: (delayMs: number) => void): () => void {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const run = (delay: number): void => {
    timer = null;
    if (stopped) return;
    onPoll?.(delay);
    let changed = false;
    try {
      changed = tick();
    } catch (err) {
      log('watch', 'poll failed', { err: String(err) });
    }
    if (stopped) return;
    const next = changed ? poll.minMs : Math.min(delay * 2, poll.maxMs);
    timer = setTimeout(() => run(next), next);
  };
  timer = setTimeout(() => run(poll.minMs), poll.minMs);
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
}

/** b1113/b1214: the one warning line when watching falls back to polling (c4mp watch, serve, lsp print it on stderr). */
export function watchFallbackMessage(err: unknown, poll: { minMs: number; maxMs: number }): string {
  return `warning: cannot watch the files (${errorText(err)}); ` +
    `checking for changes every ${poll.minMs / 1000}-${poll.maxMs / 1000} s instead (slower while nothing changes)`;
}

/**
 * Watch the source files of one repo (`.c4` plus `extensions`): the repo folder as one root of watchRoots, so dot
 * folders, IGNORE_DIRS, the anchor's `C4PM/` export folder and the ignore patterns are dropped. Returns the stop function.
 */
export function watchRepo(
  repoRoot: string,
  opts: { debounceMs: number; ignore: string[]; languages?: string[]; extensions: string[]; onChange: (files: string[]) => void } & WatchTuning
): () => void {
  const { extensions, ...rest } = opts;
  // b679: the one-root case of watchRoots (`.c4` always counts, as before)
  return watchRoots([{ dir: path.resolve(repoRoot), extensions: ['.c4', ...extensions], recursive: true }], { repoRoot, ...rest });
}

/**
 * b679 (SV3): watchRepo generalised. One `fs.watch` per root folder not inside a recursive one (a root inside a dot
 * folder, such as `.c4pm/projects/x/board`, is seen through the repo's watcher or its own). An event counts when a
 * root accepts it (inputDropReason: the dot, IGNORE_DIRS and export rules apply below that root only). A root folder
 * that does not exist yet is waited for: its nearest existing parent is watched (not recursive) until it appears, then
 * the folder gets its watcher and the files already in it are reported. Where recursive fs.watch is not native
 * (Linux: WatchTuning.nativeRecursive), a recursive root is watched folder by folder, so a file replaced by rename is
 * seen every time. Files are reported repo-relative inside the repo, else absolute; debounced, sorted. Returns the stop
 * function.
 */
export function watchRoots(
  roots: InputRoot[],
  opts: { repoRoot: string; debounceMs: number; ignore: string[]; languages?: string[]; onChange: (files: string[]) => void } & WatchTuning
): () => void {
  const { debounceMs, onChange } = opts;
  const watchFn: WatchFn = opts.watch ?? ((dir, o, listener) => fs.watch(dir, o, listener));
  const native = opts.nativeRecursive ?? (opts.watch ? true : NATIVE_RECURSIVE_WATCH);
  const poll = pollIntervals(opts.poll);
  const filter = inputFilter(opts.repoRoot, opts);
  const repoRoot = filter.repoRoot;
  const changedPaths = new Set<string>();
  let debounceTimer: NodeJS.Timeout | null = null;
  const watchers = new Map<string, fs.FSWatcher>();   // key `${recursive}:${dir}`
  let waiting: InputRoot[] = [];
  let stopped = false;
  let armed = false;   // true after the first arm(): a later watch failure falls back to polling, not thrown
  // b1113: after a watch failure (EMFILE, ENOSPC, ...) on a folder that still exists: polling, never a re-watch loop
  let polling = false;
  let stopPoll: (() => void) | null = null;
  let pollSeen = new Map<string, string>();   // abs file -> `mtimeMs:size`
  // b1214: fs.watch fails a moment after it opens (the 'error' comes later): a file changed in between is in the first
  // poll snapshot already, so it is reported when polling starts if its mtime is not before the watch began
  const startedAt = Date.now();

  const flush = () => {
    if (changedPaths.size > 0) {
      const sorted = Array.from(changedPaths).sort();
      log('watch', 'flush', sorted);
      onChange(sorted);
      changedPaths.clear();
    }
  };
  const reschedule = () => {
    if (debounceTimer !== null) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(flush, debounceMs);
  };
  const report = (abs: string): void => {
    const rel = path.relative(repoRoot, abs).split(path.sep).join('/');
    changedPaths.add(rel.startsWith('../') || path.isAbsolute(rel) ? abs : rel);
    reschedule();
  };
  const accept = (abs: string, eventType: string): void => {
    const reasons = roots.map(r => inputDropReason(r, abs, filter));
    if (reasons.includes(null)) {
      log('watch', 'accept', { event: eventType, path: abs });
      report(abs);
    } else {
      log('watch', 'drop', { path: abs, reasons: [...new Set(reasons)] });
    }
  };
  const onEvent = (watchDir: string, eventType: string, filename: string | null): void => {
    if (stopped || polling) return;
    if (!filename) {
      log('watch', 'drop', { reason: 'null-filename' });
      return;
    }
    const abs = path.join(watchDir, filename);
    accept(abs, eventType);
    // a waited-for folder (or a parent of it) may have appeared: arm again
    if (waiting.some(r => r.dir === abs || r.dir.startsWith(abs + path.sep) || abs.startsWith(r.dir + path.sep))) arm();
    else if (!native) folderEvent(abs);
  };
  // Folder by folder (not native): a folder that appeared in a watched one gets its watcher, and the files already in it
  // (made before the watcher was up) are reported; a watched folder that went has its watcher closed.
  const folderEvent = (abs: string): void => {
    let isDir = false;
    try { isDir = fs.statSync(abs).isDirectory(); } catch { /* gone */ }
    const watched = watchers.has(`false:${abs}`);
    if (isDir === watched) return;
    if (isDir && (!walksInto(path.basename(abs), abs, filter) || !roots.some(r => r.recursive && abs.startsWith(r.dir + path.sep)))) return;
    arm();
    if (!isDir) return;
    for (const dir of inputRootFolders({ dir: abs, extensions: [], recursive: true }, filter)) {
      let names: fs.Dirent[] = [];
      try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* gone meanwhile */ }
      for (const e of names) if (e.isFile()) accept(path.join(dir, e.name), 'rename');
    }
  };
  const nearestExisting = (dir: string): string => {
    let d = dir;
    while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
    return d;
  };

  // b1113: polling. Every input file of every root (a missing root has none, so one that appears reports its files)
  // with its mtime and size; a tick reports the files added, changed or gone. The interval doubles while nothing
  // changes (poll.minMs .. poll.maxMs, pollWithBackoff) and drops back to poll.minMs after a change.
  const pollSnapshot = (): Map<string, string> => {
    const seen = new Map<string, string>();
    for (const r of roots) {
      for (const f of inputRootFiles(r, filter)) {
        if (seen.has(f)) continue;
        try {
          const st = fs.statSync(f);
          seen.set(f, `${st.mtimeMs}:${st.size}`);
        } catch { /* gone between the walk and the stat: not there */ }
      }
    }
    return seen;
  };
  // one poll: report the files added, changed or gone since the last one
  const pollTick = (): boolean => {
    let changed = false;
    const now = pollSnapshot();
    for (const [f, sig] of now) if (pollSeen.get(f) !== sig) { report(f); changed = true; }
    for (const f of pollSeen.keys()) if (!now.has(f)) { report(f); changed = true; }
    pollSeen = now;
    return changed;
  };
  const startPolling = (dir: string, err: unknown): void => {
    if (polling || stopped) return;
    polling = true;
    log('watch', 'polling', { dir, err: String(err), ...poll });
    for (const w of watchers.values()) w.close();
    watchers.clear();
    waiting = [];
    try {
      pollSeen = pollSnapshot();
      for (const [f, sig] of pollSeen) if (Number(sig.slice(0, sig.indexOf(':'))) >= startedAt) report(f);
    } catch (e) {
      log('watch', 'poll failed', { err: String(e) });
    }
    opts.onFallback?.(err, poll);
    stopPoll = pollWithBackoff(poll, pollTick, opts.onPoll);
  };

  // The watch set: each root's folder (or, while it is missing, its nearest existing parent, not recursive), without
  // the folders a recursive entry already covers. New entries get a watcher; a root that just appeared reports its files.
  function arm(): void {
    if (polling || stopped) return;
    const wanted = new Map<string, { dir: string; recursive: boolean }>();
    const nowWaiting: InputRoot[] = [];
    for (const r of roots) {
      const exists = fs.existsSync(r.dir);
      if (!exists) nowWaiting.push(r);
      // not native: a recursive root is each of its folders, not recursive
      const entries = !exists ? [{ dir: nearestExisting(r.dir), recursive: false }]
        : r.recursive && !native ? inputRootFolders(r, filter).map(dir => ({ dir, recursive: false }))
          : [{ dir: r.dir, recursive: r.recursive }];
      for (const entry of entries) wanted.set(`${entry.recursive}:${entry.dir}`, entry);
    }
    const all = [...wanted.values()];
    const covered = (e: { dir: string; recursive: boolean }): boolean => all.some(o => o !== e && o.recursive &&
      (e.dir.startsWith(o.dir + path.sep) || (o.dir === e.dir && !e.recursive)));
    const keep = all.filter(e => !covered(e));
    const appeared = waiting.filter(r => !nowWaiting.includes(r));
    waiting = nowWaiting;
    for (const [key, w] of watchers) {
      if (!keep.some(e => `${e.recursive}:${e.dir}` === key)) { w.close(); watchers.delete(key); }
    }
    for (const e of keep) {
      const key = `${e.recursive}:${e.dir}`;
      if (watchers.has(key)) continue;
      log('watch', 'watch', e);
      let w: fs.FSWatcher;
      try {
        w = watchFn(e.dir, { recursive: e.recursive }, (eventType, filename) => onEvent(e.dir, eventType, filename));
      } catch (err) {
        // folder by folder: a sub-folder removed since the walk is no input (its parent's watcher reports it)
        if (!native && !fs.existsSync(e.dir)) continue;
        if (!armed) throw err;   // at the start the caller hears it; later (inside an event) polling takes over
        startPolling(e.dir, err);
        return;
      }
      // A watched folder removed: drop that watcher and arm again (the root then waits). Any other watch error (the
      // folder is still there: EMFILE, ENOSPC, ...) would fail again at once (b1113: that loop spun a core): poll instead.
      w.on('error', (err) => {
        log('watch', 'error', { dir: e.dir, err: String(err) });
        w.close();
        watchers.delete(key);
        if (stopped || polling) return;
        if (fs.existsSync(e.dir)) startPolling(e.dir, err);
        else arm();
      });
      watchers.set(key, w);
    }
    for (const r of appeared) for (const f of inputRootFiles(r, filter)) report(f);
  }
  try {
    arm();
  } catch (err) {
    for (const w of watchers.values()) w.close();
    throw err;
  }
  armed = true;

  return () => {
    log('watch', 'stop');
    stopped = true;
    for (const w of watchers.values()) w.close();
    watchers.clear();
    waiting = [];
    stopPoll?.();
    stopPoll = null;
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };
}
