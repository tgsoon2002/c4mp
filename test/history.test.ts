import * as fs from 'fs';
import * as path from 'path';
import { runHistory } from '../src/scan/historyRun';
import { runSnapshot } from '../src/pipeline';
import { loadManifest, loadFromHistory } from '../src/history/store';
import * as store from '../src/history/store';
import { LockBusyError } from '../src/util/fileLock';
import { compareSnapshots } from '../src/compare/index';
import { toId } from '../src/names';
import { tmpDir, makeTree } from './helpers/tmp';
import { git, gitInit, gitCommit } from './helpers/gitRepo';
import { copyFixtureInto } from './helpers/fixtures';

describe('history', () => {
  it('runHistory: creates temp git repo with sample and sample-v2, returns 2 entries', () => {
    const tempRepo = gitInit(tmpDir('c4pm-history-'));
    const tempStore = tmpDir('c4pm-store-');

    copyFixtureInto('sample', tempRepo);
    gitCommit(tempRepo, 'initial: sample', { date: '2026-01-01T10:00:00Z' });
    copyFixtureInto('sample-v2', tempRepo, { clear: true });   // everything but .git replaced
    gitCommit(tempRepo, 'update: sample-v2', { date: '2026-01-02T10:00:00Z' });

    // Run history
    const entries = runHistory({
      repo: tempRepo,
      store: tempStore,
      max: 20
    });

    // Verify 2 entries created
    expect(entries).toHaveLength(2);
    expect(entries[0].stats.codeElements).toBeGreaterThan(0);
    expect(entries[1].stats.codeElements).toBeGreaterThan(0);

    // Verify manifest (sample fixture has package.json with name "sample-shop")
    const repoId = toId('sample-shop');
    const manifest = loadManifest(tempStore, repoId);
    expect(manifest.entries).toHaveLength(2);

    // Load and compare snapshots
    const v1 = loadFromHistory(tempStore, repoId, manifest.entries[0]);
    const v2 = loadFromHistory(tempStore, repoId, manifest.entries[1]);

    const diff = compareSnapshots(v1, v2);

    // Verify summary matches expected structure (components, files, elements, edges, cycles, lines)
    expect(diff.summary).toBeDefined();
    expect(diff.summary.componentsAdded).toBeGreaterThanOrEqual(0);
    expect(diff.summary.filesAdded).toBeGreaterThanOrEqual(0);
    expect(diff.summary.elementsAdded).toBeGreaterThanOrEqual(0);

    // Run history again - should return 0 new entries
    const entries2 = runHistory({
      repo: tempRepo,
      store: tempStore,
      max: 20
    });
    expect(entries2).toHaveLength(0);
  });

  it('runHistory: quiet:true prints nothing and still stores the entries', () => {
    const tempRepo = gitInit(makeTree(tmpDir('c4pm-history-quiet-'), {
      'package.json': JSON.stringify({ name: 'test-quiet' }), 'index.ts': 'export const a = 1;\n',
    }));
    const tempStore = tmpDir('c4pm-store-quiet-');
    gitCommit(tempRepo, 'first');

    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    let entries;
    try {
      entries = runHistory({ repo: tempRepo, store: tempStore, quiet: true });
    } finally {
      logSpy.mockRestore();
    }
    expect(logSpy).not.toHaveBeenCalled();
    expect(entries).toHaveLength(1);
  });

  it('runHistory refs: records exactly those commits once, in the given order, skipping refs that name no commit; without refs the newest max', () => {
    const storeRefs = tmpDir('c4pm-store-refs-');
    const storeMax = tmpDir('c4pm-store-max-');
    const tempRepo = commitsRepo('refs', 3);
    const shas = git(tempRepo, ['rev-list', '--reverse', 'HEAD']).split('\n');

    const entries = runHistory({ repo: tempRepo, store: storeRefs, refs: [shas[0], 'HEAD', 'ORIG_HEAD', shas[2]], collectCalls: 'tests', quiet: true });
    expect(entries.map(e => e.commit)).toEqual([shas[0], shas[2]]);
    expect(loadManifest(storeRefs, toId('test-refs')).entries.map(e => e.commit)).toEqual([shas[0], shas[2]]);
    // stored commits are skipped
    expect(runHistory({ repo: tempRepo, store: storeRefs, refs: ['HEAD'], quiet: true })).toHaveLength(0);

    // without refs: unchanged, the newest `max` first-parent commits, oldest first
    expect(runHistory({ repo: tempRepo, store: storeMax, max: 2, quiet: true }).map(e => e.commit)).toEqual([shas[1], shas[2]]);
  });

  it('runHistory: removes c4pm-export-* dirs older than 24 h, keeps a fresh one and other names', () => {
    const tempRepo = gitInit(makeTree(tmpDir('c4pm-history-sweep-'), { 'package.json': JSON.stringify({ name: 'test-sweep' }) }));
    const tempStore = tmpDir('c4pm-store-sweep-');
    const [stale, fresh, other] = [tmpDir('c4pm-export-'), tmpDir('c4pm-export-'), tmpDir('c4pm-xyz-')];
    gitCommit(tempRepo, 'first');
    fs.writeFileSync(path.join(stale, 'left.ts'), 'export const x = 1;\n');
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    for (const d of [stale, other]) fs.utimesSync(d, twoDaysAgo, twoDaysAgo);
    expect(runHistory({ repo: tempRepo, store: tempStore, quiet: true })).toHaveLength(1);
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.existsSync(other)).toBe(true);
  });

  it('runHistory: throws for non-git repo', () => {
    expect(() => runHistory({ repo: tmpDir('c4pm-nogit-'), store: tmpDir('c4pm-store-') })).toThrow('Not a git repository');
  });
  it('b1125: a repo with no commits yet (unborn HEAD) says so, not "Not a git repository"', () => {
    const tempRepo = gitInit(tmpDir('c4pm-history-unborn-'));
    expect(() => runHistory({ repo: tempRepo, store: tmpDir('c4pm-store-'), quiet: true })).toThrow(`No commits yet in ${tempRepo}`);
    git(tempRepo, ['commit', '-q', '--allow-empty', '-m', 'first']);
    git(tempRepo, ['checkout', '-q', '--orphan', 'fresh']);
    expect(() => runHistory({ repo: tempRepo, store: tmpDir('c4pm-store-'), quiet: true })).toThrow(`No commits yet in ${tempRepo}`);
  });

  it('runHistory: honors config.ignore to exclude files from snapshots', () => {
    const tempRepo = gitInit(makeTree(tmpDir('c4pm-history-ignore-'), {
      'package.json': JSON.stringify({ name: 'test-ignore' }, null, 2),   // required for repo name
      'app/a.ts': `export function hello() { return 'hello'; }`,
      'fixtures/x/package.json': JSON.stringify({ name: 'fixture' }, null, 2),
      'fixtures/x/b.ts': `export function fixture() { return 'fixture'; }`,
    }));
    const tempStoreWithIgnore = tmpDir('c4pm-store-ignore-');
    const tempStoreWithoutIgnore = tmpDir('c4pm-store-noignore-');

    gitCommit(tempRepo, 'initial', { date: '2026-01-01T10:00:00Z' });

    // Run history WITH ignore config
    const entriesWithIgnore = runHistory({
      repo: tempRepo,
      store: tempStoreWithIgnore,
      max: 1,
      config: { ignore: ['fixtures'] }
    });

    // Run history WITHOUT ignore config
    const entriesWithoutIgnore = runHistory({
      repo: tempRepo,
      store: tempStoreWithoutIgnore,
      max: 1
    });

    // Verify both returned entries
    expect(entriesWithIgnore).toHaveLength(1);
    expect(entriesWithoutIgnore).toHaveLength(1);

    // Load snapshots
    const repoId = toId('test-ignore');
    const manifestWithIgnore = loadManifest(tempStoreWithIgnore, repoId);
    const manifestWithoutIgnore = loadManifest(tempStoreWithoutIgnore, repoId);

    const snapshotWithIgnore = loadFromHistory(tempStoreWithIgnore, repoId, manifestWithIgnore.entries[0]);
    const snapshotWithoutIgnore = loadFromHistory(tempStoreWithoutIgnore, repoId, manifestWithoutIgnore.entries[0]);

    // With ignore: should NOT have fixtures files
    const filesWithIgnore = snapshotWithIgnore.files.map(f => f.file);
    const hasFixturesWithIgnore = filesWithIgnore.some(f => f.startsWith('fixtures/'));
    expect(hasFixturesWithIgnore).toBe(false);

    // Without ignore: should have fixtures files
    const filesWithoutIgnore = snapshotWithoutIgnore.files.map(f => f.file);
    const hasFixturesWithoutIgnore = filesWithoutIgnore.some(f => f.startsWith('fixtures/'));
    expect(hasFixturesWithoutIgnore).toBe(true);

    // With ignore: should still have app/a.ts
    expect(filesWithIgnore).toContain('app/a.ts');

    // Verify file counts differ
    expect(snapshotWithIgnore.stats.files).toBeLessThan(snapshotWithoutIgnore.stats.files);
  });

  /** A git repo `test-<name>` with `n` commits, each adding one file. */
  const commitsRepo = (name: string, n: number): string => {
    const repo = gitInit(makeTree(tmpDir(`c4pm-history-${name}-`), { 'package.json': JSON.stringify({ name: `test-${name}` }) }));
    for (let i = 1; i <= n; i++) {
      makeTree(repo, { [`f${i}.ts`]: `export function f${i}() { return ${i}; }\n` });
      gitCommit(repo, `c${i}`);
    }
    return repo;
  };

  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  (asRoot ? it.skip : it)('b722: runHistory returns the failed count with the entries (read-only store: every commit fails)', () => {
    const tempRepo = commitsRepo('readonly', 2);
    const tempStore = tmpDir('c4pm-store-readonly-');
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      fs.chmodSync(tempStore, 0o555);
      const entries = runHistory({ repo: tempRepo, store: tempStore });
      expect(entries).toHaveLength(0);
      expect(entries.failed).toBe(2);
      // the summary line keeps its text
      expect(logSpy).toHaveBeenCalledWith(`History: 0 new, 0 already stored, 2 failed → ${path.join(tempStore, 'test-readonly', 'history')}`);
    } finally {
      logSpy.mockRestore();
      fs.chmodSync(tempStore, 0o755);
    }
  });

  it('b722: a run with no failure returns failed 0', () => {
    const tempRepo = commitsRepo('nofail', 1);
    const tempStore = tmpDir('c4pm-store-nofail-');
    const entries = runHistory({ repo: tempRepo, store: tempStore, quiet: true });
    expect(entries).toHaveLength(1);
    expect(entries.failed).toBe(0);
  });

  it('b733: an empty manifest.lock older than 5 s (a taker killed before its write) is taken over at once: every commit records, failed 0', () => {
    const tempRepo = commitsRepo('emptylock', 2);
    const tempStore = tmpDir('c4pm-store-emptylock-');
    const histDir = path.join(tempStore, 'test-emptylock', 'history');
    fs.mkdirSync(histDir, { recursive: true });
    const lock = path.join(histDir, 'manifest.lock');
    fs.writeFileSync(lock, '');
    const old = (Date.now() - 10_000) / 1000;
    fs.utimesSync(lock, old, old);

    const start = Date.now();
    const entries = runHistory({ repo: tempRepo, store: tempStore, quiet: true });
    expect(entries).toHaveLength(2);
    expect(entries.failed).toBe(0);
    expect(Date.now() - start).toBeLessThan(30_000);   // before: each commit waited 60 s, then failed
    expect(fs.existsSync(lock)).toBe(false);
    expect(loadManifest(tempStore, 'test-emptylock').entries).toHaveLength(2);
  });
  it('b1112: a busy history lock stops the run after the first commit: one wait, not one per commit; the rest count as failed', () => {
    const tempRepo = commitsRepo('busylock', 3);
    const tempStore = tmpDir('c4pm-store-busylock-');
    const busy = new LockBusyError('/x/manifest.lock', null, 60_000, 'not a lock');
    const save = jest.spyOn(store, 'saveToHistory').mockImplementation(() => { throw busy; });
    const lines: string[] = [];
    const out = jest.spyOn(console, 'log').mockImplementation((l: string) => { lines.push(l); });
    try {
      const entries = runHistory({ repo: tempRepo, store: tempStore });
      expect(save).toHaveBeenCalledTimes(1);
      expect(entries).toHaveLength(0);
      expect(entries.failed).toBe(3);
      expect(lines.join('\n')).toContain("lock file is not in the '<pid> <time>' form");
      expect(lines.join('\n')).toContain('2 more commit(s) not tried');
      expect(lines.join('\n')).toContain('3 failed');
    } finally {
      save.mockRestore();
      out.mockRestore();
    }
  });

  it('b1123: without a package.json name, history snapshots get the live snapshot ids (repo folder, not the temp export dir); diff oldest..live shows only the real changes', () => {
    const tempRepo = gitInit(makeTree(tmpDir('c4pm-history-ids-'), { 'src/a.ts': 'export function a() { return 1; }\n' }));
    const tempStore = tmpDir('c4pm-store-ids-');
    gitCommit(tempRepo, 'one', { date: '2026-01-01T10:00:00Z' });
    makeTree(tempRepo, { 'src/b.ts': 'export function b() { return 2; }\n' });
    gitCommit(tempRepo, 'two', { date: '2026-01-02T10:00:00Z' });
    makeTree(tempRepo, { 'src/a.ts': 'export function a() { return 1; }\nexport function a2() { return 3; }\n' });
    gitCommit(tempRepo, 'three', { date: '2026-01-03T10:00:00Z' });

    const entries = runHistory({ repo: tempRepo, store: tempStore, quiet: true });
    expect(entries).toHaveLength(3);
    const live = runSnapshot({ repo: tempRepo, write: false, quiet: true });
    const repoId = toId(live.meta.repoName);
    const manifest = loadManifest(tempStore, repoId);
    const history = manifest.entries.map((e) => loadFromHistory(tempStore, repoId, e));
    const folderId = toId(path.basename(tempRepo));
    expect(live.containers.map((c) => c.id)).toEqual([folderId]);
    for (const snap of history) {
      expect(snap.containers.map((c) => [c.id, c.name])).toEqual(live.containers.map((c) => [c.id, c.name]));
      expect(snap.components.map((c) => c.id)).toEqual(live.components.map((c) => c.id));
    }

    const diff = compareSnapshots(history[0], live);
    expect(diff.changes.filter((c) => c.type === 'container')).toEqual([]);
    expect(diff.summary).toMatchObject({ componentsAdded: 0, componentsRemoved: 0, filesAdded: 1, filesRemoved: 0, elementsAdded: 2, elementsRemoved: 0 });
    // the newest history snapshot is the live tree: no change at all
    expect(compareSnapshots(history[2], live).changes).toEqual([]);
  });

  it('b482: the "(loose files)" root container of the same commit stored twice (two temp export folders) is identical and named after the repo folder', () => {
    const tempRepo = gitInit(makeTree(tmpDir('c4pm-history-loose-'), {
      'stray.ts': 'export const s = 1;\n',
      'svc/package.json': '{"name":"svc"}\n',
      'svc/src/a.ts': 'export function a() { return 1; }\n'
    }));
    gitCommit(tempRepo, 'one', { date: '2026-01-01T10:00:00Z' });

    const loose = (store: string) => {
      const entries = runHistory({ repo: tempRepo, store, quiet: true });
      expect(entries).toHaveLength(1);
      const repoId = toId(runSnapshot({ repo: tempRepo, write: false, quiet: true }).meta.repoName);
      const snap = loadFromHistory(store, repoId, loadManifest(store, repoId).entries[0]);
      return snap.containers.filter((c) => c.id === '_root');
    };
    const first = loose(tmpDir('c4pm-store-loose-a-'));
    const second = loose(tmpDir('c4pm-store-loose-b-'));
    expect(first).toHaveLength(1);
    expect(second).toEqual(first);
    expect(first[0].name).toContain('(loose files)');
    expect(first[0].name).not.toMatch(/c4pm-export/i);
  });
});
