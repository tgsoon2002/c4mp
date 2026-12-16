import { createWatchedJob, type WatchedJobOptions, type WatchedRun } from '../src/scan/watchedJob';
import type { C4pmConfig } from '../src/types';

// Phase 17 E4 (b814): the generic watched loop (src/scan/watchedJob.ts) with a non-page payload: a counter. Fake
// timers, an injected watcher and fingerprint. The live model's own rules stay in test/live-model.test.ts.

const config = {} as C4pmConfig;

/** The seams: `fp` is the fingerprint, `work` the run (a counter by default; may throw), `order` the start order. */
function harness(extra: Partial<WatchedJobOptions<number>> = {}) {
  const h = {
    fp: 'fp1',
    count: 0,
    work: (): number => ++h.count,
    runs: [] as WatchedRun<number>[],
    queued: 0,
    stops: 0,
    order: [] as string[],
    onChange: null as null | ((files: string[]) => void),
    debounce: -1,
  };
  const job = createWatchedJob<number>('/repo', config, {
    debounceMs: 20,
    run: () => h.work(),
    onDone: (r) => h.runs.push(r),
    onQueued: () => { h.queued++; },
    fingerprint: () => { h.order.push('fingerprint'); return h.fp; },
    watch: (_root, _config, o) => { h.order.push('watch'); h.onChange = o.onChange; h.debounce = o.debounceMs; return () => { h.stops++; }; },
    ...extra,
  });
  /** A watcher change with a new fingerprint (unless `fp` is given). */
  const change = (files: string[], fp = `fp${Math.random()}`): void => { h.fp = fp; h.onChange!(files); };
  return { h, job, change };
}

describe('createWatchedJob (fake timers, counter payload)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('takes the fingerprint, then starts the watcher with the debounce; runs nothing before a change', () => {
    const { h, job } = harness();
    expect(h.order).toEqual(['fingerprint', 'watch']);
    expect(h.debounce).toBe(20);
    jest.runAllTimers();
    expect(h.runs).toEqual([]);
    job.stop();
  });

  it('a change: queued at once, one run on the next turn with the sorted files and the value', () => {
    const { h, job, change } = harness();
    change(['src/b.ts', 'src/a.ts']);
    expect(h.queued).toBe(1);
    expect(h.count).toBe(0);
    jest.runOnlyPendingTimers();
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0]).toMatchObject({ value: 1, error: null, skipped: false, files: ['src/a.ts', 'src/b.ts'], again: false });
    expect(h.runs[0].ms).toBeGreaterThanOrEqual(0);
    job.stop();
  });

  it('the same fingerprint skips the run (skipped, no value); force runs it anyway', () => {
    const { h, job, change } = harness();
    change(['src/a.ts'], 'fp1');
    jest.runOnlyPendingTimers();
    expect(h.runs[0]).toMatchObject({ value: null, error: null, skipped: true });
    expect(h.count).toBe(0);
    job.trigger(['src/a.ts'], true);
    jest.runOnlyPendingTimers();
    expect(h.runs[1]).toMatchObject({ value: 1, skipped: false, files: ['src/a.ts'] });
    job.trigger();   // no files, not forced, same fingerprint
    jest.runOnlyPendingTimers();
    expect(h.runs[2]).toMatchObject({ skipped: true, files: [] });
    job.stop();
  });

  it('changes before the run starts join it: one run with every file, onQueued once', () => {
    const { h, job, change } = harness();
    change(['src/b.ts']);
    change(['src/a.ts', 'src/b.ts']);
    job.trigger(['src/c.ts']);
    jest.runOnlyPendingTimers();
    expect(h.queued).toBe(1);
    expect(h.runs.map(r => r.files)).toEqual([['src/a.ts', 'src/b.ts', 'src/c.ts']]);
    expect(h.count).toBe(1);
    job.stop();
  });

  it('changes during a run queue exactly one more run (again: true), never two at once', () => {
    const { h, job, change } = harness();
    let running = 0;
    let most = 0;
    h.work = () => {
      running++;
      most = Math.max(most, running);
      if (h.count === 0) { change(['src/late.ts']); change(['src/later.ts']); }
      running--;
      return ++h.count;
    };
    change(['src/a.ts']);
    jest.runOnlyPendingTimers();
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0]).toMatchObject({ value: 1, again: true, files: ['src/a.ts'] });
    jest.runOnlyPendingTimers();
    expect(h.runs).toHaveLength(2);
    expect(h.runs[1]).toMatchObject({ value: 2, again: false, files: ['src/late.ts', 'src/later.ts'] });
    jest.runAllTimers();
    expect(h.runs).toHaveLength(2);
    expect(most).toBe(1);
    expect(h.queued).toBe(1);   // busy from the first change to the end of the second run
    job.stop();
  });

  it('a throwing run reports its error and no value; the next run clears it', () => {
    const { h, job, change } = harness();
    h.work = () => { throw new Error('broken input'); };
    change(['src/a.ts']);
    jest.runOnlyPendingTimers();
    expect(h.runs[0]).toMatchObject({ value: null, error: 'broken input', skipped: false, again: false });
    h.work = () => ++h.count;
    change(['src/a.ts']);
    jest.runOnlyPendingTimers();
    expect(h.runs[1]).toMatchObject({ value: 1, error: null });
    job.stop();
  });

  it('a throwing fingerprint fails the run (the first one throws to the caller)', () => {
    expect(() => createWatchedJob<number>('/repo', config, {
      debounceMs: 20, run: () => 7, onDone: () => {}, watch: null, fingerprint: () => { throw new Error('no repo'); },
    })).toThrow('no repo');
    const runs: WatchedRun<number>[] = [];
    let n = 0;
    const job = createWatchedJob<number>('/repo', config, {
      debounceMs: 20, run: () => 7, onDone: (r) => runs.push(r), watch: null,
      fingerprint: () => { if (n++ === 0) return 'x'; throw new Error('no stat'); },
    });
    job.trigger(['a.ts']);
    jest.runOnlyPendingTimers();
    expect(runs).toEqual([expect.objectContaining({ value: null, error: 'no stat', skipped: false })]);
    job.stop();
  });

  it('stop: the watcher stops, a queued run is dropped, no timer is left, later changes do nothing', () => {
    const { h, job, change } = harness();
    change(['src/a.ts']);
    job.stop();
    expect(h.stops).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
    change(['src/b.ts']);
    job.trigger(['src/c.ts'], true);
    jest.runAllTimers();
    expect(h.runs).toEqual([]);
    expect(h.queued).toBe(1);
    job.stop();
    expect(h.stops).toBe(1);
  });

  it('stop inside onDone, with one more run queued, drops it and leaves no timer', () => {
    const runs: WatchedRun<number>[] = [];
    let stops = 0;
    let n = 0;
    let onChange: (files: string[]) => void = () => {};
    const job = createWatchedJob<number>('/repo', config, {
      debounceMs: 20,
      run: () => { onChange(['src/late.ts']); return 1; },
      onDone: (r) => { runs.push(r); job.stop(); },
      fingerprint: () => `fp${n++}`,
      watch: (_root, _config, o) => { onChange = o.onChange; return () => { stops++; }; },
    });
    onChange(['src/a.ts']);
    jest.runOnlyPendingTimers();
    expect(runs).toEqual([expect.objectContaining({ value: 1, again: true })]);
    expect(stops).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('watch: null starts no watcher; trigger alone runs', () => {
    const runs: WatchedRun<number>[] = [];
    let fp = 'a';
    const job = createWatchedJob<number>('/repo', config, { debounceMs: 20, run: () => 42, onDone: (r) => runs.push(r), watch: null, fingerprint: () => fp });
    fp = 'b';
    job.trigger(['x.ts']);
    jest.runOnlyPendingTimers();
    expect(runs).toEqual([expect.objectContaining({ value: 42, files: ['x.ts'] })]);
    job.stop();
    expect(jest.getTimerCount()).toBe(0);
  });
});
