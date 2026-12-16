import { computeFingerprint } from './fingerprint';
import { startProjectWatch } from './watchSession';
import { readerExtensions } from '../schema/readers';
import type { C4pmConfig } from '../types';
import { errorText } from '../util/text';

// Phase 17 E4 (b814): the one watched loop of a project, taken out of createLiveModel (p30 SV5). The live model of
// c4mp serve (src/page/liveModel.ts) and the LSP check runner (E6) both use it. It lives in src/scan (Project & scan,
// L3) next to the watcher and the fingerprint it defaults to, so the page build (L3) and the language server (L4)
// can both import it.

/** The project watcher: calls onChange with the changed files (after its own debounce); returns the stop. */
export type WatchFn = (repoRoot: string, config: C4pmConfig, opts: { debounceMs: number; onChange: (files: string[]) => void }) => () => void;

/** The input fingerprint: equal strings = nothing a run reads has changed. */
export type FingerprintFn = (repoRoot: string, config: C4pmConfig) => string;

/** What one run attempt gives. */
export interface WatchedRun<T> {
  /** What `run` returned; null when the run was skipped or threw. */
  value: T | null;
  /** The message of what `run` (or the fingerprint) threw, else null. */
  error: string | null;
  /** The fingerprint was unchanged (and no `force`): `run` was not called. */
  skipped: boolean;
  /** The changed files this run took, sorted (empty for a trigger without files). */
  files: string[];
  ms: number;
  /** A change came during this run: exactly one more run is queued (the job stays busy). */
  again: boolean;
}

export interface WatchedJobOptions<T> {
  /** The watcher's debounce: changes closer than this make one run. */
  debounceMs: number;
  /** The work; synchronous, never two at once. */
  run: () => T;
  /** After every run attempt (skipped and failed ones too). */
  onDone: (r: WatchedRun<T>) => void;
  /** A run was queued while the job was idle (it runs on the next turn): a user can show "updating". */
  onQueued?: () => void;
  /** Test seams, default the real ones. `watch: null` = no watcher (only `trigger` starts runs). */
  watch?: WatchFn | null;
  fingerprint?: FingerprintFn;
}

export interface WatchedJob {
  /** Queue a run with these changed files; `force` runs it even when the fingerprint is unchanged. */
  trigger(files?: string[], force?: boolean): void;
  /** Stop the watcher, drop a queued run, clear the timer; later triggers do nothing. */
  stop(): void;
}

/**
 * Watch the project and run `run` after each change. The fingerprint is taken and the watcher started at once (before
 * the caller's first run, so a change made meanwhile is not lost); a throwing fingerprint or watcher throws to the
 * caller. A change queues one run on the next turn; changes before it runs join it; a change during a run queues
 * exactly one more. An unchanged fingerprint skips the run unless forced.
 */
export function createWatchedJob<T>(repoRoot: string, config: C4pmConfig, opts: WatchedJobOptions<T>): WatchedJob {
  const fingerprint = opts.fingerprint ?? ((root: string, cfg: C4pmConfig) => computeFingerprint(root, cfg, readerExtensions()));
  const watch = opts.watch === undefined ? startProjectWatch : opts.watch;

  let pending: Set<string> | null = null;   // changed files not run yet
  let forced = false;                        // a pending trigger asked to run even on the same fingerprint
  let timer: NodeJS.Timeout | null = null;  // the queued run
  let busy = false;                          // a run is queued or running
  let stopped = false;

  const runOnce = (): void => {
    timer = null;
    if (stopped || !pending) return;
    const files = [...pending].sort();
    const force = forced;
    pending = null;
    forced = false;
    const startedAt = Date.now();
    let value: T | null = null;
    let error: string | null = null;
    let skipped = false;
    try {
      const now = fingerprint(repoRoot, config);
      if (now === fp && !force) {
        skipped = true;
      } else {
        fp = now;
        value = opts.run();
      }
    } catch (err) {
      error = errorText(err);
    }
    // a change that came while this run ran: one more run, still busy
    const again = !!pending && !stopped;
    if (again) timer = setTimeout(runOnce, 0);
    else busy = false;
    opts.onDone({ value, error, skipped, files, ms: Date.now() - startedAt, again });
  };

  const trigger = (files: string[] = [], force = false): void => {
    if (stopped) return;
    pending = pending ?? new Set();
    for (const f of files) pending.add(f);
    forced = forced || force;
    if (busy) return;   // the queued or running run takes these files too
    busy = true;
    opts.onQueued?.();
    if (!stopped) timer = setTimeout(runOnce, 0);
  };

  let fp = fingerprint(repoRoot, config);
  const stopWatch = watch ? watch(repoRoot, config, { debounceMs: opts.debounceMs, onChange: (files) => trigger(files) }) : () => {};

  return {
    trigger,
    stop(): void {
      if (stopped) return;
      stopped = true;
      stopWatch();
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
      forced = false;
      busy = false;
    },
  };
}
