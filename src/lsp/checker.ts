/**
 * Phase 17 E6 (b816): the check runner of `c4mp lsp`, the LspChecker that createLspServer (./server.ts) drives. One
 * watched job (createWatchedJob, src/scan/watchedJob.ts) runs `runCheck` with the disk parse cache and
 * `locateFindings`, keeps the findings at or above the lowest severity shown, turns them into diagnostics per file URI
 * (./diagnostics.ts) and publishes only what changed: a file that lost all its findings gets an empty list. A failed
 * run keeps the last diagnostics and logs the error (window/logMessage, type 1).
 *
 * Triggers: `start` (on `initialized`) runs the first check at once and starts the project watcher; `trigger` (on
 * `didSave`) is debounced here (the watched job's `trigger` has none) and skipped when nothing the check reads changed;
 * `runNow` (executeCommand c4mp.check) runs at once without the skip and answers the counts.
 */
import { MIN_SEVERITIES, SEVERITY_ORDER } from '../constants';
import { isAcknowledged, locateFindings, runCheck, type CheckResult, type LocatedFinding } from '../query/check';
import { openProject } from '../scan/project';
import { createWatchedJob, type FingerprintFn, type WatchFn, type WatchedJob, type WatchedRun } from '../scan/watchedJob';
import type { C4pmConfig, Severity } from '../types';
import { repoCacheDir } from '../util/userCache';
import { diffPublish, toDiagnostics, type LineText, type LspDiagnostic } from './diagnostics';
import type { LspChecker, LspCheckCounts, LspPublisher } from './server';
import { errorText } from '../util/text';

/** The default debounce of saves and watcher changes (plan 4.3: `--debounce`, default 300 ms). */
export const DEFAULT_CHECK_DEBOUNCE_MS = 300;

/**
 * The lowest severity shown by default: `info` (every finding), the same as `c4mp check`.
 * Q7 (Phase 17 plan section 7) waits for K: the plan recommends this default for `c4mp lsp` and `warning` as the VS
 * Code extension's own default (a later task, E10/E11, passes `--min-severity`).
 */
export const DEFAULT_LSP_MIN_SEVERITY: Severity = 'info';

/** The check `run` calls: runCheck's shape, so a test passes a fake. */
export type RunCheckFn = (
  repoRoot: string,
  cli: Partial<C4pmConfig>,
  opts: { sprint?: string; minSeverity?: Severity; parseCacheDir?: string | null },
) => CheckResult | null;

export interface CheckRunnerOptions {
  /** The lowest severity shown (default DEFAULT_LSP_MIN_SEVERITY, `info`; Q7 waits for K). An unknown level throws. */
  minSeverity?: Severity;
  sprint?: string;
  /** The debounce of saves and of the watcher (default 300 ms). */
  debounceMs?: number;
  /** The project watcher (default the real one, startProjectWatch); null = no watcher (`--no-watch`: saves only). */
  watch?: WatchFn | null;
  /** After every run attempt (skipped and failed ones too). */
  onRun?: (r: CheckRun) => void;
  /** The disk parse cache folder (default repoCacheDir(repoRoot); null = the per-process cache only). */
  parseCacheDir?: string | null;
  /** b1351 P5: told the size of every finished check; writes one note per process when a limit is passed (createResourceNote). */
  resourceNote?: { check(m: { files?: number; heapBytes: number; ms: number }): void };
  /** Test seams, default the real ones. */
  runCheck?: RunCheckFn;
  fingerprint?: FingerprintFn;
  lineText?: LineText;
}

/**
 * One run attempt. The counts are of what the editor shows after it: a skipped or failed run keeps the last ones.
 * `located` = the shown findings (at or above the lowest severity), the same list as the counts.
 */
export interface CheckRun extends LspCheckCounts {
  located: LocatedFinding[];
  /** Nothing the check reads changed (a save or a change without effect): no check ran, nothing was sent. */
  skipped: boolean;
  /** The changed files the watcher reported (empty for a start, a save or runNow). */
  files: string[];
  /** publishDiagnostics notifications this run sent. */
  published: number;
}

export interface CheckRunner extends LspChecker {
  /** A check now, without the skip; resolves after it with the counts (error set when it failed or the runner stopped). */
  runNow(): Promise<CheckRun>;
}

/** What one check gives the watched job. */
interface CheckValue {
  located: LocatedFinding[];
  diagnostics: Map<string, LspDiagnostic[]>;
  /** b1351 P5: the source files this check scanned (the snapshot's files; 0 when the repo has no plan). */
  scanned: number;
}

const countsOf = (located: readonly LocatedFinding[]): Record<Severity, number> => {
  const by: Record<Severity, number> = { critical: 0, warning: 0, info: 0 };
  for (const f of located) by[f.severity]++;
  return by;
};

/**
 * The LspChecker of `c4mp lsp` for one repo. Nothing runs and nothing is watched before `start` (or `runNow`); `stop`
 * stops the watcher and the timers and answers a waiting `runNow` with an error. The publisher is the server's.
 */
export function createCheckRunner(
  repoRoot: string,
  cli: Partial<C4pmConfig>,
  publish: LspPublisher,
  opts: CheckRunnerOptions = {},
): CheckRunner {
  const minSeverity = opts.minSeverity ?? DEFAULT_LSP_MIN_SEVERITY;
  const limit = SEVERITY_ORDER.indexOf(minSeverity);
  if (limit < 0) throw new Error(`unknown minimum severity '${String(minSeverity)}'; use ${MIN_SEVERITIES.join(', ')}`);
  const debounceMs = opts.debounceMs ?? DEFAULT_CHECK_DEBOUNCE_MS;
  const check = opts.runCheck ?? runCheck;
  const parseCacheDir = opts.parseCacheDir === undefined ? repoCacheDir(repoRoot) : opts.parseCacheDir;

  let job: WatchedJob | null = null;
  let stopped = false;
  let saveTimer: NodeJS.Timeout | null = null;
  let shown = new Map<string, LspDiagnostic[]>();   // the last published diagnostics, per URI
  let located: LocatedFinding[] = [];                // the findings behind them
  const waiters: ((r: CheckRun) => void)[] = [];

  /** Every finding (runCheck at info), then the lowest-severity cut here, so the check and the cut have one source. */
  const run = (): CheckValue => {
    const result = check(repoRoot, cli, { sprint: opts.sprint, parseCacheDir });
    const all = result ? locateFindings(result) : [];   // no .c4 file: nothing to show (c4mp check prints [])
    // FIND-3 (b326): an acknowledged finding (acknowledged.json) is no diagnostic, as it is no line of the text check.
    const kept = all.filter((f) => SEVERITY_ORDER.indexOf(f.severity) <= limit && !isAcknowledged(f));
    return { located: kept, diagnostics: toDiagnostics(kept, repoRoot, opts.lineText), scanned: result?.snapshot.files.length ?? 0 };
  };

  const report = (r: Omit<CheckRun, 'located' | 'total' | 'bySeverity'>): CheckRun => {
    const out: CheckRun = { ...r, located, total: located.length, bySeverity: countsOf(located) };
    opts.onRun?.(out);
    for (const w of waiters.splice(0)) w(out);
    return out;
  };

  const onDone = (r: WatchedRun<CheckValue>): void => {
    const base = { ms: r.ms, files: r.files, skipped: r.skipped, error: r.error };
    if (r.error !== null) {
      publish.log(`c4mp check failed (the last diagnostics stay): ${r.error}`, 1);
      report({ ...base, published: 0 });
      return;
    }
    if (r.skipped || r.value === null) {
      report({ ...base, published: 0 });
      return;
    }
    const sends = diffPublish(shown, r.value.diagnostics);
    shown = r.value.diagnostics;
    located = r.value.located;
    for (const s of sends) publish.diagnostics(s.uri, s.diagnostics);
    const heapBytes = process.memoryUsage().heapUsed;
    const scanned = r.value.scanned;
    publish.log(
      `c4mp check: ${located.length} finding${located.length === 1 ? '' : 's'} in ${(r.ms / 1000).toFixed(1)} s ` +
        `(${scanned} files, heap ${Math.round(heapBytes / (1024 * 1024))} MB)`,
      3,
    );
    opts.resourceNote?.check({ files: scanned, heapBytes, ms: r.ms });
    report({ ...base, published: sends.length });
  };

  /** The watched job, made on first use: the fingerprint is taken and the watcher started then. */
  const ensureJob = (): WatchedJob => {
    if (job) return job;
    const { config } = openProject(repoRoot, cli);
    job = createWatchedJob<CheckValue>(repoRoot, config, {
      debounceMs,
      run,
      onDone,
      watch: opts.watch,
      fingerprint: opts.fingerprint,
    });
    return job;
  };

  const stoppedRun = (error: string): CheckRun =>
    ({ located, total: located.length, bySeverity: countsOf(located), ms: 0, error, skipped: false, files: [], published: 0 });

  return {
    start(): void {
      if (stopped || job) return;
      ensureJob().trigger([], true);   // the first check runs even though the fingerprint was just taken
    },
    trigger(_reason: string): void {
      if (stopped || !job) return;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        job?.trigger([]);
      }, debounceMs);
    },
    runNow(): Promise<CheckRun> {
      if (stopped) return Promise.resolve(stoppedRun('the check runner is stopped'));
      let j: WatchedJob;
      try {
        j = ensureJob();
      } catch (err) {
        return Promise.resolve(stoppedRun(errorText(err)));
      }
      return new Promise<CheckRun>((resolve) => {
        waiters.push(resolve);
        j.trigger([], true);
      });
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = null;
      job?.stop();
      for (const w of waiters.splice(0)) w(stoppedRun('the check runner is stopped'));
    },
  };
}
