import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EventEmitter } from 'events';
import { watchRepo, watchRoots } from '../src/watch';
import type { InputRoot, WatchFn } from '../src/watch';
import { writeAtomic } from '../src/util/fsAtomic';
import { startProjectWatch, startWatch } from '../src/scan/watchSession';
import { openProject } from '../src/scan/project';
import { tryResolveProject } from '../src/outputs';
import type { SnapshotDiff } from '../src/types';
import { simulatedWatch } from './helpers/simulatedWatch';

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

// b1214: the filter, debounce and re-scan tests below get their events from simulatedWatch (WatchTuning.watch), not
// from fs.watch: in a sandbox that refuses fs.watch (it opens, then emits EMFILE, never an event) they used to wait for
// events that never came (since b1113 the 2-s polling fallback came after their waits). One test at the end runs the
// real fs.watch: it passes on real events or, where fs.watch is refused, on the polling fallback.

describe('startWatch', () => {
  let repo: string;
  beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-startwatch-')));
    fs.mkdirSync(path.join(repo, '.c4pm'));
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src/a.ts'), 'export function a() { return 1; }\n');
  });
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('takes the initial snapshot, then re-scans a changed file and hands back the diff', async () => {
    const starts: (string[] | undefined)[] = [];
    const diffs: SnapshotDiff[] = [];
    const errors: unknown[] = [];
    const stop = startWatch(repo, { languages: ['typescript'] }, {
      debounceMs: 100,
      tuning: { watch: simulatedWatch() },
      onScanStart: (files) => starts.push(files),
      onSnapshot: (d) => diffs.push(d),
      onError: (e) => errors.push(e),
    });
    try {
      expect(starts).toEqual([undefined]);   // the initial scan ran before startWatch returned
      await sleep(200);
      fs.writeFileSync(path.join(repo, 'src/a.ts'), 'export function a() { return 1; }\nexport function b() { return 2; }\n');
      await sleep(1000);
    } finally {
      stop();
    }
    expect(errors).toEqual([]);
    expect(starts).toEqual([undefined, ['src/a.ts']]);
    expect(diffs).toHaveLength(1);
    expect(diffs[0].summary.elementsAdded).toBe(1);
  }, 10000);

  it.each([
    ['an unreadable project config file', '.c4pm/config.json', '{ not json'],
    ['an unreadable legacy config file', '.c4pmrc.json', '{ not json'],
  ])('throws for %s before any scan', (_label, file, text) => {
    fs.mkdirSync(path.join(repo, '.git'));   // a real project shape, so the config file is not skipped as a stray folder
    fs.writeFileSync(path.join(repo, file), text);
    const onScanStart = jest.fn();
    expect(() => startWatch(repo, {}, { debounceMs: 100, onScanStart, onSnapshot: jest.fn(), onError: jest.fn() }))
      .toThrow(path.join(repo, file));
    expect(onScanStart).not.toHaveBeenCalled();
  });
});

describe('watch', () => {
  it('debounces file changes and filters by extension', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-watch-'));

    try {
      // Create src/ subdirectory
      fs.mkdirSync(path.join(tempDir, 'src'));
      fs.mkdirSync(path.join(tempDir, 'node_modules'), { recursive: true });

      // Track callbacks
      const callbacks: string[][] = [];

      // Start watching with debounce 300ms
      const stop = watchRepo(tempDir, {
        debounceMs: 300,
        ignore: [],
        extensions: ['.ts'],
        onChange: (files) => {
          callbacks.push([...files]);
        },
        watch: simulatedWatch(),
      });

      try {
        // Wait for watcher to warm up (~200ms)
        await new Promise(resolve => setTimeout(resolve, 200));

        // Write files quickly (within debounce window):
        // - src/a.ts (should be accepted)
        // - README.md (wrong extension, should be dropped)
        // - node_modules/x/index.ts (in IGNORE_DIRS, should be dropped)
        fs.writeFileSync(path.join(tempDir, 'src/a.ts'), 'const x = 1;');
        fs.writeFileSync(path.join(tempDir, 'README.md'), '# Test');
        fs.mkdirSync(path.join(tempDir, 'node_modules/x'), { recursive: true });
        fs.writeFileSync(path.join(tempDir, 'node_modules/x/index.ts'), 'export {};');

        // Wait for debounce to fire (1500ms should be plenty; 300ms debounce + margin)
        await new Promise(resolve => setTimeout(resolve, 1500));

        // Should have exactly one callback with only src/a.ts
        expect(callbacks).toHaveLength(1);
        expect(callbacks[0]).toEqual(['src/a.ts']);

        // Now stop watching
        stop();

        // Write another file
        fs.writeFileSync(path.join(tempDir, 'src/b.ts'), 'const y = 2;');

        // Wait 800ms to ensure no additional callbacks
        await new Promise(resolve => setTimeout(resolve, 800));

        // Should still have only 1 callback (from before stop)
        expect(callbacks).toHaveLength(1);
      } finally {
        stop();
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }, 10000);

  it('drops the selected languages default build folders (C# bin/ and obj/) but keeps them for other languages (b161)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-watch-'));
    try {
      for (const d of ['src', 'bin', 'obj']) fs.mkdirSync(path.join(tmp, d), { recursive: true });
      const run = async (languages: string[]): Promise<string[]> => {
        const callbacks: string[][] = [];
        const stop = watchRepo(tmp, { debounceMs: 100, ignore: [], languages, extensions: ['.cs'], onChange: f => callbacks.push([...f]), watch: simulatedWatch() });
        try {
          await new Promise(r => setTimeout(r, 200));
          for (const f of ['src/A.cs', 'bin/B.cs', 'obj/C.cs']) fs.writeFileSync(path.join(tmp, f), 'class X {}' + callbacks.length);
          await new Promise(r => setTimeout(r, 1000));
        } finally {
          stop();
        }
        return callbacks.flat().sort();
      };
      expect(await run(['csharp'])).toEqual(['src/A.cs']);
      expect(await run(['rust'])).toEqual(['bin/B.cs', 'obj/C.cs', 'src/A.cs']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 15000);

  it('drops events under the C4PM export folder at an anchor but keeps a nested C4PM folder', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-watch-'));
    try {
      fs.mkdirSync(path.join(tmp, '.c4pm'));
      for (const d of ['src', 'C4PM', 'src/C4PM']) fs.mkdirSync(path.join(tmp, d), { recursive: true });
      const callbacks: string[][] = [];
      const stop = watchRepo(tmp, { debounceMs: 100, ignore: [], extensions: ['.ts'], onChange: f => callbacks.push([...f]), watch: simulatedWatch() });
      try {
        await new Promise(r => setTimeout(r, 200));
        fs.writeFileSync(path.join(tmp, 'src/a.ts'), 'export {};');
        fs.writeFileSync(path.join(tmp, 'C4PM/x.ts'), 'export {};');
        fs.writeFileSync(path.join(tmp, 'src/C4PM/y.ts'), 'export {};');
        await new Promise(r => setTimeout(r, 1000));
        expect(callbacks.flat().sort()).toEqual(['src/C4PM/y.ts', 'src/a.ts']);
      } finally {
        stop();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 10000);
});

// b679 (SV3): one list of input folders (projectInputRoots) feeds the watcher: plan, wireframes, board and s-items
// inside `.c4pm/` are seen; data/ and .git/ are not. Events from simulatedWatch (b1214), as fs.watch reports them.
describe('startProjectWatch (b679)', () => {
  const write = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const run = async (repo: string, change: () => void): Promise<string[]> => {
    const callbacks: string[][] = [];
    const { config } = openProject(repo, { languages: ['typescript'] });
    const stop = startProjectWatch(repo, config, { debounceMs: 100, onChange: f => callbacks.push([...f]), tuning: { watch: simulatedWatch() } });
    try {
      // warm-up; macOS can deliver the setup writes (made before the watch started) late: drop what came in so far
      await sleep(500);
      callbacks.length = 0;
      change();
      await sleep(1500);
    } finally {
      stop();
    }
    return [...new Set(callbacks.flat())].sort();
  };
  let tmp: string;
  beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-projwatch-'))); });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('reports plan, wireframe, board and s-item changes under .c4pm/, drops data/ and .git/', async () => {
    fs.mkdirSync(path.join(tmp, '.c4pm'));
    fs.mkdirSync(path.join(tmp, '.git'));
    const projectDir = tryResolveProject(tmp)!.projectDir;
    const rel = (f: string): string => path.relative(tmp, path.join(projectDir, f)).split(path.sep).join('/');
    for (const f of ['plan/arch.c4', 'plan/io/x.html', 'board/board.json', 'sim/s-1.json', 'data/x.json']) write(path.join(projectDir, f), 'x');
    write(path.join(tmp, '.git', 'HEAD'), 'ref: x');
    write(path.join(tmp, 'src', 'a.ts'), 'export {};');
    const seen = await run(tmp, () => {
      for (const f of ['board/board.json', 'sim/s-1.json', 'plan/io/x.html', 'plan/arch.c4', 'data/x.json']) write(path.join(projectDir, f), 'y');
      write(path.join(tmp, '.git', 'HEAD'), 'ref: y');
      write(path.join(tmp, 'src', 'a.ts'), 'export const a = 1;');
    });
    expect(seen).toEqual([rel('board/board.json'), rel('plan/arch.c4'), rel('plan/io/x.html'), rel('sim/s-1.json'), 'src/a.ts']);
  }, 10000);

  it('anchor above the repo (plan outside the repo root, like C4PM): plan changes are absolute; a sim folder made later is seen', async () => {
    fs.mkdirSync(path.join(tmp, '.c4pm'));
    const repo = path.join(tmp, 'Project');
    write(path.join(repo, 'src', 'a.ts'), 'export {};');
    const projectDir = tryResolveProject(repo)!.projectDir;
    write(path.join(projectDir, 'plan', 'arch.c4'), 'x');
    write(path.join(projectDir, 'board', 'board.json'), 'x');
    const seen = await run(repo, () => {
      write(path.join(projectDir, 'plan', 'arch.c4'), 'y');
      write(path.join(projectDir, 'sim', 's-1.json'), '{}');   // sim/ did not exist when the watch started
      write(path.join(projectDir, 'history', 'h.json'), '{}');
    });
    expect(seen).toEqual([path.join(projectDir, 'plan', 'arch.c4'), path.join(projectDir, 'sim', 's-1.json')]);
  }, 10000);
});

// b1214: the one test on the real fs.watch. Where it works the change comes as an event; where the system refuses it
// (EMFILE: some sandboxes, an fd or inotify limit) the fallback polls (short intervals here). Either way it is seen.
describe('watch on the real fs.watch (b1214)', () => {
  it('reports a changed source file through fs.watch events or, when fs.watch is refused, the polling fallback', async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-realwatch-')));
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src/a.ts'), 'export {};');
    const callbacks: string[][] = [];
    const fallbacks: unknown[] = [];
    const stop = watchRepo(tmp, {
      debounceMs: 50, ignore: [], extensions: ['.ts'], onChange: f => callbacks.push([...f]),
      poll: { minMs: 50, maxMs: 100 }, onFallback: e => fallbacks.push(e),
    });
    try {
      await sleep(300);
      callbacks.length = 0;   // late events of the setup write
      fs.writeFileSync(path.join(tmp, 'src/a.ts'), 'export const a = 1;');
      fs.writeFileSync(path.join(tmp, 'README.md'), '# x');
      for (let t = 0; t < 40 && callbacks.length === 0; t++) await sleep(50);
      await sleep(200);
    } finally {
      stop();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    expect([...new Set(callbacks.flat())]).toEqual(['src/a.ts']);
    expect(fallbacks.length).toBeLessThanOrEqual(1);
  }, 10000);
});

// CI 0.15.0 (ubuntu): Node's recursive fs.watch is native on macOS and Windows only. On Linux it watches each file's
// inode, so a file replaced by rename (writeAtomic: board, plan, release marks) was seen once and never again: serve
// stopped rebuilding. Where it is not native, a recursive root is watched folder by folder (WatchTuning.nativeRecursive).
describe('a recursive root watched folder by folder (nativeRecursive false)', () => {
  let tmp: string;
  beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-folderwatch-'))); });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const write = (rel: string, text = 'x'): string => {
    const file = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const MARKS = '.c4mp/projects/p/plan/release-marks.txt';
  const roots = (): InputRoot[] => [
    { dir: tmp, extensions: ['.ts'], recursive: true },
    { dir: path.dirname(path.join(tmp, MARKS)), extensions: ['.txt'], recursive: false, files: ['release-marks.txt'] },
  ];

  it('one watcher per folder, none recursive; a folder made later gets one and its files are reported; a gone one is closed', async () => {
    for (const f of ['src/a.ts', 'src/deep/b.ts', 'node_modules/m/i.ts', '.git/HEAD', MARKS]) write(f);
    const open = new Map<string, (event: string, name: string | null) => void>();
    const calls: { dir: string; recursive: boolean }[] = [];
    const watch: WatchFn = (dir, o, listener) => {
      calls.push({ dir, recursive: o.recursive });
      open.set(dir, listener);
      return Object.assign(new EventEmitter(), { close: () => { open.delete(dir); } }) as unknown as fs.FSWatcher;
    };
    const seen: string[][] = [];
    const stop = watchRoots(roots(), { repoRoot: tmp, debounceMs: 20, ignore: [], onChange: f => seen.push(f), watch, nativeRecursive: false });
    try {
      const rel = (d: string): string => path.relative(tmp, d).split(path.sep).join('/');
      expect(calls.every(c => !c.recursive)).toBe(true);
      expect([...open.keys()].map(rel).sort()).toEqual(['', '.c4mp/projects/p/plan', 'src', 'src/deep']);

      write('src/new/c.ts');
      open.get(path.join(tmp, 'src'))!('rename', 'new');
      fs.rmSync(path.join(tmp, 'src/deep'), { recursive: true });
      open.get(path.join(tmp, 'src'))!('rename', 'deep');
      open.get(path.dirname(path.join(tmp, MARKS)))!('rename', 'release-marks.txt');
      await sleep(100);
      expect([...open.keys()].map(rel).sort()).toEqual(['', '.c4mp/projects/p/plan', 'src', 'src/new']);
      expect(seen).toEqual([[MARKS, 'src/new/c.ts']]);
    } finally {
      stop();
    }
    expect(open.size).toBe(0);
  });

  // The real fs.watch, folder by folder (on Linux the default): every replacement by rename is seen, in a sub-folder of
  // the recursive root and in a listed-file root inside a dot folder. Where fs.watch is refused the polling fallback sees them.
  it('real fs.watch: a file replaced by rename three times is reported three times', async () => {
    const files = [write('src/deep/b.ts'), write(MARKS)];
    const seen: string[][] = [];
    const stop = watchRoots(roots(), {
      repoRoot: tmp, debounceMs: 30, ignore: [], onChange: f => seen.push(f), nativeRecursive: false, poll: { minMs: 50, maxMs: 100 },
    });
    try {
      await sleep(300);
      seen.length = 0;   // late events of the setup writes
      const since = (from: number): string[] => [...new Set(seen.slice(from).flat())].sort();
      for (let round = 1; round <= 3; round++) {
        const from = seen.length;
        for (const f of files) writeAtomic(f, `round ${round}`);
        for (let t = 0; t < 60 && since(from).length < 2; t++) await sleep(50);
        expect([round, since(from)]).toEqual([round, [MARKS, 'src/deep/b.ts']]);
        await sleep(100);   // late events of this round stay in this round
      }
    } finally {
      stop();
    }
  }, 15000);
});
