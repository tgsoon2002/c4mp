import * as fs from 'fs';
import * as path from 'path';
import { EventEmitter } from 'events';
import { watchRepo, watchRoots } from '../src/watch';
import type { WatchFn } from '../src/watch';
import { startProjectWatch, startWatch } from '../src/scan/watchSession';
import { openProject } from '../src/scan/project';
import { initProject } from '../src/init';
import { tryResolveProject } from '../src/outputs';
import { makeTree, tmpDir } from './helpers/tmp';

// b1113: fs.watch that keeps failing (EMFILE) must not spin. The failure is injected (WatchTuning.watch): a fake
// watcher that emits 'error' right after it is made, as fs.watch does at an fd limit. Polling takes over: one
// fallback call, no second watch, polls spaced out (doubling up to the cap), changes still reported.

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));
const emfile = (): NodeJS.ErrnoException => Object.assign(new Error('EMFILE: too many open files, watch'), { code: 'EMFILE' });

/** A watch stand-in: records each call; `fail` decides per call whether the watcher errors at once. */
function fakeWatch(fail: (dir: string) => boolean = () => true) {
  const calls: { dir: string; w: EventEmitter & { close: () => void } }[] = [];
  const watch: WatchFn = (dir) => {
    const w = Object.assign(new EventEmitter(), { close: () => undefined });
    calls.push({ dir, w });
    if (fail(dir)) setImmediate(() => w.emit('error', emfile()));
    return w as unknown as fs.FSWatcher;
  };
  return { watch, calls };
}

describe('watch fallback when fs.watch keeps failing (b1113)', () => {
  let repo: string;
  beforeEach(() => {
    repo = makeTree(tmpDir('c4mp-watchfb-'), { 'src/a.ts': 'export const a = 1;\n' });
  });

  it('calls onFallback once, never watches again, and polls with a doubling interval up to the cap (no busy loop)', async () => {
    const { watch, calls } = fakeWatch();
    const fallbacks: unknown[] = [];
    const polls: number[] = [];
    const cpu = process.cpuUsage();
    const stop = watchRepo(repo, {
      debounceMs: 10, ignore: [], extensions: ['.ts'], onChange: () => undefined,
      watch, poll: { minMs: 20, maxMs: 80 }, onFallback: (e) => fallbacks.push(e), onPoll: d => polls.push(d),
    });
    await sleep(600);
    stop();
    const used = process.cpuUsage(cpu);
    expect(calls.length).toBe(1);
    expect(fallbacks).toHaveLength(1);
    expect((fallbacks[0] as NodeJS.ErrnoException).code).toBe('EMFILE');
    // 20, 40, 80, 80, ... : spaced out, capped; the old re-watch loop made thousands of calls in this time
    expect(polls.slice(0, 4)).toEqual([20, 40, 80, 80]);
    expect(polls.length).toBeLessThan(12);
    expect((used.user + used.system) / 1000).toBeLessThan(400);   // ms of CPU in 600 ms (the spin took ~400)
    const n = polls.length;
    await sleep(150);
    expect(polls.length).toBe(n);   // stop() ends the polling
  });

  it('polling reports changed and new input files (not node_modules) and drops back to the shortest interval', async () => {
    const { watch } = fakeWatch();
    const changes: string[][] = [];
    const polls: number[] = [];
    const stop = watchRepo(repo, {
      debounceMs: 10, ignore: [], extensions: ['.ts'], onChange: f => changes.push(f),
      watch, poll: { minMs: 20, maxMs: 60 }, onPoll: d => polls.push(d),
    });
    await sleep(200);
    makeTree(repo, { 'src/b.ts': 'export const b = 2;\n', 'node_modules/x/i.ts': '', 'src/a.ts': 'export const a = 22;\n' });
    await sleep(200);
    stop();
    // a set: the setup write of src/a.ts may share the start's millisecond and then is reported when polling starts too
    expect([...new Set(changes.flat())].sort()).toEqual(['src/a.ts', 'src/b.ts']);
    const afterChange = polls.indexOf(60) >= 0 ? polls.slice(polls.indexOf(60)) : [];
    expect(afterChange).toContain(20);   // after a change the interval starts again at minMs
  });

  it('a watched folder that is removed still re-arms on its parent (no fallback)', async () => {
    const sub = path.join(repo, 'src');
    const { watch, calls } = fakeWatch(() => false);
    const fallbacks: unknown[] = [];
    const stop = watchRoots([{ dir: sub, extensions: ['.ts'], recursive: true }], {
      repoRoot: repo, debounceMs: 10, ignore: [], onChange: () => undefined, watch, onFallback: e => fallbacks.push(e),
    });
    expect(calls.map(c => c.dir)).toEqual([sub]);
    fs.rmSync(sub, { recursive: true, force: true });
    calls[0].w.emit('error', Object.assign(new Error('EPERM'), { code: 'EPERM' }));
    await sleep(20);
    stop();
    expect(calls.map(c => c.dir)).toEqual([sub, repo]);
    expect(fallbacks).toHaveLength(0);
  });

  it('a change made after the watch opened but before its error came is reported when polling starts (b1214)', async () => {
    const late: WatchFn = () => {
      const w = Object.assign(new EventEmitter(), { close: () => undefined });
      setTimeout(() => w.emit('error', emfile()), 80);   // as fs.watch: the EMFILE comes a moment after it opens
      return w as unknown as fs.FSWatcher;
    };
    const changes: string[][] = [];
    const stop = watchRepo(repo, {
      debounceMs: 10, ignore: [], extensions: ['.ts'], onChange: f => changes.push(f),
      watch: late, poll: { minMs: 1000, maxMs: 2000 }, onFallback: () => undefined,
    });
    await sleep(20);
    makeTree(repo, { 'src/a.ts': 'export const a = 3;\n' });
    await sleep(150);   // the error, then the debounce; the first poll is 1 s away
    stop();
    expect(changes).toEqual([['src/a.ts']]);
  });

  it('a watch that throws at the start still throws to the caller (unchanged)', () => {
    const watch: WatchFn = () => { throw emfile(); };
    expect(() => watchRepo(repo, { debounceMs: 10, ignore: [], extensions: ['.ts'], onChange: () => undefined, watch })).toThrow('EMFILE');
  });

  it('startWatch hands the fallback to onWatchFallback once (c4mp watch prints it on stderr)', async () => {
    const { watch } = fakeWatch();
    const fallbacks: { err: unknown; poll: { minMs: number; maxMs: number } }[] = [];
    const stop = startWatch(repo, { languages: ['typescript'] }, {
      debounceMs: 10, tuning: { watch, poll: { minMs: 30, maxMs: 60 } },
      onSnapshot: () => undefined, onError: () => undefined, onWatchFallback: (err, poll) => fallbacks.push({ err, poll }),
    });
    await sleep(200);
    stop();
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0].poll).toEqual({ minMs: 30, maxMs: 60 });
  });
});

// b1214: startProjectWatch (serve, the live view, lsp) had the data-folder fs.watch with no error handler: an EMFILE
// there was an uncaught 'error'. Now the roots and the data-folder check poll, with one warning for the whole watch.
describe('startProjectWatch fallback when fs.watch keeps failing (b1214)', () => {
  let repo: string;
  beforeEach(() => {
    repo = makeTree(tmpDir('c4mp-projwatchfb-'), { 'src/a.ts': 'export const a = 1;\n', 'package.json': '{"name":"x"}' });
    initProject(repo);
    makeTree(tryResolveProject(repo)!.planDir, { 'arch.c4': 'model {}\n' });
    // the setup files 10 s old: a change between the watch opening and its error is reported (b1214), and on a busy
    // machine a setup write can carry an mtime at or after the watch start
    const old = new Date(Date.now() - 10_000);
    const age = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) age(abs);
        else fs.utimesSync(abs, old, old);
      }
    };
    age(repo);
  });
  const start = (tuning: Parameters<typeof startProjectWatch>[2]['tuning'], changes: string[][]) =>
    startProjectWatch(repo, openProject(repo, { languages: ['typescript'] }).config, { debounceMs: 10, onChange: f => changes.push(f), tuning });

  it('does not throw, warns once through onFallback, and polling reports plan and code changes', async () => {
    const { watch, calls } = fakeWatch();
    const fallbacks: unknown[] = [];
    const changes: string[][] = [];
    const stop = start({ watch, poll: { minMs: 20, maxMs: 40 }, onFallback: e => fallbacks.push(e) }, changes);
    await sleep(100);
    const planDir = tryResolveProject(repo)!.planDir;
    makeTree(planDir, { 'arch.c4': 'model { x = system }\n' });
    makeTree(repo, { 'src/a.ts': 'export const a = 22;\n' });
    await sleep(200);
    stop();
    expect(calls.length).toBe(2);   // the roots' watcher and the data-folder watcher, each once
    expect(fallbacks).toHaveLength(1);
    expect((fallbacks[0] as NodeJS.ErrnoException).code).toBe('EMFILE');
    expect([...new Set(changes.flat())].sort()).toEqual(['.c4mp/projects/' + path.basename(path.dirname(planDir)) + '/plan/arch.c4', 'src/a.ts'].sort());
  });

  it('without onFallback prints the one warning line on stderr', async () => {
    const { watch } = fakeWatch();
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const stop = start({ watch, poll: { minMs: 20, maxMs: 40 } }, []);
      await sleep(100);
      stop();
      expect(errSpy.mock.calls).toEqual([[
        'warning: cannot watch the files (EMFILE: too many open files, watch); checking for changes every 0.02-0.04 s instead (slower while nothing changes)',
      ]]);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('a data folder move (.c4mp -> .c4pm) is seen by polling: reported, and the roots re-open at the new place', async () => {
    const { watch } = fakeWatch();
    const changes: string[][] = [];
    const stop = start({ watch, poll: { minMs: 20, maxMs: 40 }, onFallback: () => undefined }, changes);
    try {
      await sleep(100);
      fs.renameSync(path.join(repo, '.c4mp'), path.join(repo, '.c4pm'));
      await sleep(200);
      expect(changes.flat()).toContainEqual('.c4mp');
      expect(changes.flat()).toContainEqual('.c4pm');
      changes.length = 0;
      const planDir = tryResolveProject(repo)!.planDir;
      expect(planDir).toContain(`${path.sep}.c4pm${path.sep}`);
      makeTree(planDir, { 'arch.c4': 'model { y = system }\n' });
      await sleep(200);
      expect(changes.flat().some(f => f.startsWith('.c4pm/') && f.endsWith('/plan/arch.c4'))).toBe(true);
    } finally {
      stop();
    }
  });

  it('a data folder move made before the data-folder watcher failed is seen when polling starts', async () => {
    const changes: string[][] = [];
    const watchers: EventEmitter[] = [];
    const quiet: WatchFn = () => {
      const w = Object.assign(new EventEmitter(), { close: () => undefined });
      watchers.push(w);
      return w as unknown as fs.FSWatcher;
    };
    const stop = start({ watch: quiet, poll: { minMs: 1000, maxMs: 2000 }, onFallback: () => undefined }, changes);
    try {
      fs.renameSync(path.join(repo, '.c4mp'), path.join(repo, '.c4pm'));   // no event comes for it
      watchers[1].emit('error', emfile());   // the data-folder watcher (the second one) fails
      expect(changes).toEqual([['.c4mp', '.c4pm']]);
    } finally {
      stop();
    }
  });

  it('the data-folder watcher alone failing (the second watch call) still re-opens on a move, with one warning in all', async () => {
    const { watch, calls } = fakeWatch(() => calls.length > 1);
    const fallbacks: unknown[] = [];
    const changes: string[][] = [];
    const stop = start({ watch, poll: { minMs: 20, maxMs: 40 }, onFallback: e => fallbacks.push(e) }, changes);
    try {
      await sleep(50);
      expect(fallbacks).toHaveLength(1);
      fs.renameSync(path.join(repo, '.c4mp'), path.join(repo, '.c4pm'));
      await sleep(200);
      expect(changes).toContainEqual(['.c4mp', '.c4pm']);
      expect(calls.length).toBeGreaterThan(2);   // the roots were opened again (their watch fails too now)
      expect(fallbacks).toHaveLength(1);
    } finally {
      stop();
    }
  });
});
