import * as fs from 'fs';
import * as path from 'path';
import { DATA_DIR, LEGACY_DATA_DIR } from '../constants';
import { handlerExtensions } from '../languages';
import { compareSnapshots } from '../compare/index';
import { readerExtensions } from '../schema/readers';
import { pollIntervals, pollWithBackoff, watchFallbackMessage, watchRepo, watchRoots } from '../watch';
import type { WatchFn, WatchTuning } from '../watch';
import { log } from '../log';
import { projectInputRoots } from './inputs';
import { openProject } from './project';
import { scanWithPlan } from './planScan';
import type { C4pmConfig, SnapshotDiff } from '../types';

/** What startWatch reports back; the caller decides what to print. */
export interface WatchCallbacks {
  /** Before each scan: no files for the initial snapshot, else the changed files that trigger the re-scan. */
  onScanStart?: (changed?: string[]) => void;
  /** After each re-scan: the diff from the previous snapshot to the new one. */
  onSnapshot: (diff: SnapshotDiff) => void;
  /** A re-scan (or onSnapshot) threw: watching goes on and the previous snapshot stays the base. */
  onError: (err: unknown) => void;
  /** b1113: watching the files failed (EMFILE, ...): called once, polling takes over (WatchTuning.onFallback). */
  onWatchFallback?: WatchTuning['onFallback'];
}

/**
 * Watch mode, the work behind `c4pm watch`: load the config, take the initial snapshot, watch the source files
 * of the configured languages and re-scan after each debounced change, handing the diff to onSnapshot.
 * Writes nothing. Throws when the config or the initial snapshot fails; returns the stop function.
 */
export function startWatch(
  repoRoot: string,
  cliConfig: Partial<C4pmConfig>,
  opts: { debounceMs: number; tuning?: Omit<WatchTuning, 'onFallback'> } & WatchCallbacks,
): () => void {
  // the merged config (no anchor needed, no store): openProject reads it as loadConfig + configOptsFor did
  const { config } = openProject(repoRoot, cliConfig);

  // The handlers decide which extensions trigger a re-scan
  const extensions = handlerExtensions(config.languages);

  // quiet, write-free, without a plan
  const scan = () => scanWithPlan(repoRoot, config, undefined);

  opts.onScanStart?.();
  let prevSnapshot = scan();

  return watchRepo(repoRoot, {
    ...opts.tuning,
    onFallback: opts.onWatchFallback,
    debounceMs: opts.debounceMs,
    ignore: config.ignore,
    languages: config.languages,
    extensions,
    onChange: (files) => {
      try {
        opts.onScanStart?.(files);
        const newSnapshot = scan();
        opts.onSnapshot(compareSnapshots(prevSnapshot, newSnapshot));
        prevSnapshot = newSnapshot;
      } catch (err) {
        opts.onError(err);
      }
    },
  });
}

/**
 * b679 (SV3): watch everything a page build reads (projectInputRoots: code and the storage readers' files, plan,
 * wireframes, board, s-items, config) and hand the debounced changed files to onChange (repo-relative inside the repo,
 * else absolute). No scan: the caller (the live model) rebuilds. A data folder that appears, goes or is renamed in the
 * repo root (`c4mp migrate`) re-opens the roots at the new place and reports it as a change. b1214: when watching
 * fails after the start (EMFILE, ...) the roots and the data-folder check fall back to polling, as `c4mp watch` does
 * (b1113, WatchTuning: injectable); one warning (tuning.onFallback, default one stderr line). Returns the stop function.
 */
export function startProjectWatch(
  repoRoot: string,
  config: C4pmConfig,
  opts: { debounceMs: number; onChange: (files: string[]) => void; tuning?: WatchTuning },
): () => void {
  const tuning = opts.tuning ?? {};
  const watchFn: WatchFn = tuning.watch ?? ((dir, o, listener) => fs.watch(dir, o, listener));
  // b1214: one warning for the whole watch (the roots and the data-folder watcher may both fall back, and a re-open
  // after a move may fall back again); default one stderr line, as c4mp watch prints it
  let warned = false;
  const onFallback: NonNullable<WatchTuning['onFallback']> = (err, poll) => {
    if (warned) return;
    warned = true;
    if (tuning.onFallback) tuning.onFallback(err, poll);
    else console.error(watchFallbackMessage(err, poll));
  };
  const open = (): (() => void) => watchRoots(projectInputRoots(repoRoot, config, readerExtensions()), {
    ...tuning,
    onFallback,
    repoRoot,
    debounceMs: opts.debounceMs,
    ignore: config.ignore,
    languages: config.languages,
    onChange: opts.onChange,
  });
  // b1035: the roots (plan, board, config folders) are fixed when the watch opens. `c4mp migrate` moving .c4pm to .c4mp
  // under a running watch would leave them pointing at the old folder: open them again at the new one and report the move.
  const dataDirs = (): Set<string> => new Set([DATA_DIR, LEGACY_DATA_DIR].filter(n => fs.existsSync(path.join(repoRoot, n))));
  let dirsSeen = dataDirs();   // the data folders the roots were opened for
  let stopRoots = open();
  let stopped = false;
  const reopen = (names: string[]): void => {
    dirsSeen = dataDirs();
    stopRoots();
    stopRoots = open();
    opts.onChange(names);
  };
  let dirWatcher: fs.FSWatcher | null = null;
  let stopDirPoll: (() => void) | null = null;
  // b1214: the data-folder watcher failed (EMFILE, ...): poll which data folders exist instead (pollWithBackoff, as
  // watchRoots polls its files); a folder that appears or goes re-opens the roots and is reported
  const pollDataDirs = (err: unknown): void => {
    dirWatcher?.close();
    dirWatcher = null;
    if (stopped || stopDirPoll) return;
    const poll = pollIntervals(tuning.poll);
    onFallback(err, poll);
    // against the folders of the last open, so a move made before the watcher failed is seen at once
    const check = (): boolean => {
      const now = dataDirs();
      const changed = [DATA_DIR, LEGACY_DATA_DIR].filter(n => now.has(n) !== dirsSeen.has(n));
      if (changed.length === 0 || stopped) return false;
      reopen(changed.sort());
      return true;
    };
    try {
      check();
    } catch (e) {
      log('watch', 'poll failed', { err: String(e) });
    }
    stopDirPoll = pollWithBackoff(poll, check);
  };
  try {
    dirWatcher = watchFn(repoRoot, { recursive: false }, (_event, name) => {
      if (stopped || (name !== DATA_DIR && name !== LEGACY_DATA_DIR)) return;
      reopen([name]);
    });
  } catch (err) {
    stopRoots();
    throw err;
  }
  dirWatcher.on('error', (err) => {
    log('watch', 'error', { dir: repoRoot, err: String(err) });
    pollDataDirs(err);
  });
  return () => {
    stopped = true;
    dirWatcher?.close();
    dirWatcher = null;
    stopDirPoll?.();
    stopRoots();
  };
}
