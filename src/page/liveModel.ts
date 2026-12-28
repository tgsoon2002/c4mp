import { openProject } from '../scan/project';
import { createWatchedJob, type FingerprintFn, type WatchFn, type WatchedRun } from '../scan/watchedJob';
import { textStamp } from '../util/stamp';
import { marksStamp } from '../release/readLocal';
import { log } from '../log';
import type { C4pmConfig } from '../types';
import { buildPageModel, pageData, type BuildViewOptions } from './html';

/**
 * Phase 30 SV5 (b792, b58 server side): the live model behind `c4pm serve`. It holds the page data of one repo, watches
 * everything a page build reads (startProjectWatch) and rebuilds after a change, in this process (Q8). Builds are
 * synchronous and never overlap. The model always keeps the last good data; a failed build keeps it and records the error.
 */

/** What a page build gives the live model (buildPageModel's result; a test passes its own builder). */
export type PageBuild = ReturnType<typeof buildPageModel>;

/** One build attempt, for the command's log and the timings: which files triggered it, how long it took, what it did. */
export interface LiveBuildReport {
  /** The changed files the watcher reported (empty for the first build). */
  files: string[];
  ms: number;
  /** new: a new generation; same: built, nothing the page sees changed; skipped: fingerprint unchanged, no build; failed. */
  outcome: 'new' | 'same' | 'skipped' | 'failed';
  generation: number;
  error: string | null;
}

export interface LiveModelOptions {
  from?: string | null;
  store?: string;
  sprint?: string | null;
  /** The watcher's debounce: changes closer than this make one rebuild. */
  debounceMs: number;
  /** After every build attempt, the first one included. */
  onBuild?: (report: LiveBuildReport) => void;
  /** Test seams, default the real ones: the page build, the project watcher, the input fingerprint. */
  build?: (opts: BuildViewOptions) => PageBuild;
  watch?: WatchFn;
  fingerprint?: FingerprintFn;
}

/** One state of the model. Replaced (never changed in place) on every change, so a reader may keep it. */
export interface LiveState {
  /** 1 for the first build; one more each time the page data or a stamp changes. */
  generation: number;
  /** JSON.stringify(pageData(model)) of the last good build: the `data` of api/boot, sent as it is. */
  dataJson: string;
  /** textStamp of the plan texts, the board text and the release marks the data was built from (SV10, SV11, b1411: "changed since loaded"). */
  stamps: { plan: string; board: string; marks: string };
  /** True from a change until its rebuild ends. */
  building: boolean;
  /** The message of the last build when it failed; null after a good one. The data is then the last good data. */
  error: string | null;
}

export interface LiveModel {
  current(): LiveState;
  /**
   * The long-poll of api/wait (SV6). Resolves at once when `since` is not the current generation (a newer one, or a page
   * from an earlier server run); else at the next change of the state (a rebuild starts, ends, fails or makes a new
   * generation) or after timeoutMs with the state as it is. stop() resolves every waiter.
   */
  waitFor(since: number, timeoutMs: number): Promise<LiveState>;
  /** Stops the watcher and any queued rebuild and answers every waiter. Nothing is left running. */
  stop(): void;
}

/** The page data and the stamps of one build. */
function builtState(built: PageBuild): Pick<LiveState, 'dataJson' | 'stamps'> {
  return {
    dataJson: JSON.stringify(pageData(built.model)),
    stamps: {
      plan: textStamp(built.inputs.planTexts),
      board: textStamp([['board', built.inputs.boardText]]),
      marks: marksStamp(built.inputs.marksText),
    },
  };
}

/**
 * Build the page data of repoRoot once (a config, plan-scan or `--from` error throws to the caller, nothing is left
 * running), then watch the project and rebuild after each debounced change:
 * - a change while a rebuild is queued or runs joins it or queues one more (never two builds at once);
 * - the input fingerprint (SV3) unchanged since the last build: no build;
 * - the page data and both stamps equal to the last: no new generation (a touched file);
 * - a build that throws keeps the last good data and sets `error`; the next good build clears it.
 * The watcher and the fingerprint use the config read at the start.
 */
export function createLiveModel(repoRoot: string, cli: Partial<C4pmConfig>, opts: LiveModelOptions): LiveModel {
  const build = opts.build ?? buildPageModel;
  // b915: the store view uses (writeProjectView, viewExport.ts:33-38): the explicit store beats config.store, which beats
  // the anchor default; without both, none (buildPageModel would fall back to the legacy ~/.c4pm/store, html.ts:345).
  const opened = openProject(repoRoot, opts.store ? { ...cli, store: opts.store } : cli, { store: 'known' });
  const { config } = opened;
  const buildOpts: BuildViewOptions = { repo: repoRoot, config: cli, from: opts.from, store: opened.store ?? undefined, sprint: opts.sprint };

  const waiters = new Set<{ resolve: (s: LiveState) => void; timer: NodeJS.Timeout }>();
  let stopped = false;

  const report = (files: string[], ms: number, outcome: LiveBuildReport['outcome']): void => {
    const r: LiveBuildReport = { files, ms, outcome, generation: state.generation, error: state.error };
    log('live', 'build', r);
    opts.onBuild?.(r);
  };

  const settle = (w: { resolve: (s: LiveState) => void; timer: NodeJS.Timeout }): void => {
    clearTimeout(w.timer);
    waiters.delete(w);
    w.resolve(state);
  };

  const update = (patch: Partial<LiveState>): void => {
    state = { ...state, ...patch };
    for (const w of [...waiters]) settle(w);
  };

  // The loop (pending files, one run at a time, one more after a change during a run, the fingerprint skip) is the
  // watched job's (E4); the generations, the last good data and the waiters stay here.
  const onDone = (r: WatchedRun<Pick<LiveState, 'dataJson' | 'stamps'>>): void => {
    let patch: Partial<LiveState> = {};
    let outcome: LiveBuildReport['outcome'];
    if (r.error !== null) {
      outcome = 'failed';
      patch = { error: r.error };
    } else if (r.skipped || !r.value) {
      outcome = 'skipped';
    } else {
      const next = r.value;
      const same = next.dataJson === state.dataJson && next.stamps.plan === state.stamps.plan && next.stamps.board === state.stamps.board
        && next.stamps.marks === state.stamps.marks;
      outcome = same ? 'same' : 'new';
      patch = same ? { error: null } : { ...next, generation: state.generation + 1, error: null };
    }
    // a change that came while this build ran: one more build, still `building`
    update(r.again ? patch : { ...patch, building: false });
    report(r.files, r.ms, outcome);
  };

  // The fingerprint before the first build and the watcher before it too: a change made while it runs is not lost.
  const job = createWatchedJob(repoRoot, config, {
    debounceMs: opts.debounceMs,
    run: () => builtState(build(buildOpts)),
    onDone,
    onQueued: () => update({ building: true }),   // waiters hear it first: the page can show "updating"
    watch: opts.watch,
    fingerprint: opts.fingerprint,
  });
  const startedAt = Date.now();
  let state: LiveState;
  try {
    state = { generation: 1, ...builtState(build(buildOpts)), building: false, error: null };
  } catch (err) {
    job.stop();
    throw err;
  }
  report([], Date.now() - startedAt, 'new');

  return {
    current: () => state,
    waitFor(since: number, timeoutMs: number): Promise<LiveState> {
      if (stopped || since !== state.generation) return Promise.resolve(state);
      return new Promise((resolve) => {
        const w = { resolve, timer: setTimeout(() => settle(w), timeoutMs) };
        waiters.add(w);
      });
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      job.stop();
      update({ building: false });
    },
  };
}
