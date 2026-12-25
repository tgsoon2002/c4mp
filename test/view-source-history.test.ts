// Phase 29 T5 (b624): fewer git calls, same output. The page build reads each component source file's history once
// (componentHistoryReader), and the history run reads no repo meta from git (readRepoIdentity; scanCore skips git when
// the meta override sets it). Git calls are counted with spies on child_process.
import * as fs from 'fs';
import * as path from 'path';

// Wrap (not replace) the two sync spawners so gitCallsOf can record the git calls; behaviour stays the real one.
jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  return { ...actual, execFileSync: jest.fn(actual.execFileSync), spawnSync: jest.fn(actual.spawnSync) };
});

import * as childProcess from 'child_process';
import { componentHistoryReader, readComponentHistory } from '../src/view/source';
import { buildViewModel } from '../src/view/model';
import { runSnapshot } from '../src/pipeline';
import { runHistory } from '../src/scan/historyRun';
import { loadFromHistory, loadManifest } from '../src/history/store';
import { toId } from '../src/names';
import { gitBin } from '../src/util/gitBin';
import { Plan, PlanElement } from '../src/types';
import { makeTree, tmpDir } from './helpers/tmp';
import { git, gitCommit, gitInit } from './helpers/gitRepo';
import { allNodes } from './helpers/viewModelBuild';

const makeRepo = (prefix: string, files: Record<string, string>): string => gitInit(makeTree(tmpDir(prefix), files));

/** Drop git-lfs `-c filter.*` pairs so public CI matches a machine without LFS config. */
function withoutFilterC(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-c' && i + 1 < args.length && args[i + 1].startsWith('filter.')) {
      i += 1;
      continue;
    }
    out.push(args[i]);
  }
  return out;
}

/** The git argument lists (after `-C <repo>`) of every git call made by run(), execFileSync and spawnSync alike. */
function gitCallsOf(run: () => void): string[][] {
  const calls: string[][] = [];
  const bin = gitBin();   // resolved before the spies record, so its own xcrun call is not counted (b628)
  const record = (file: unknown, args: unknown) => {
    if (file === bin && Array.isArray(args)) calls.push(withoutFilterC((args[0] === '-C' ? args.slice(2) : args) as string[]));
  };
  const exec = childProcess.execFileSync as unknown as jest.Mock;
  const spawn = childProcess.spawnSync as unknown as jest.Mock;
  const real = { exec: exec.getMockImplementation()!, spawn: spawn.getMockImplementation()! };
  exec.mockImplementation((file: unknown, args: unknown, o: unknown) => { record(file, args); return real.exec(file, args, o); });
  spawn.mockImplementation((file: unknown, args: unknown, o: unknown) => { record(file, args); return real.spawn(file, args, o); });
  try {
    run();
  } finally {
    exec.mockImplementation(real.exec);
    spawn.mockImplementation(real.spawn);
  }
  return calls;
}

const isLogFollow = (args: string[]) => args[0] === 'log' && args.includes('--follow');

describe('componentHistoryReader', () => {
  let repo: string;
  beforeAll(() => {
    repo = makeRepo('c4pm-t5-reader-', { 'a.c4': 'v1', 'b.c4': 'v1' });
    gitCommit(repo, 'first', { date: '2026-01-01T10:00:00Z' });
    fs.writeFileSync(path.join(repo, 'a.c4'), 'v2');
    gitCommit(repo, 'second', { date: '2026-01-02T10:00:00Z' });
  });

  it('gives the same entries as readComponentHistory, with one git log --follow per distinct file', () => {
    const direct = { a: readComponentHistory(repo, 'a.c4'), b: readComponentHistory(repo, 'b.c4'), none: readComponentHistory(repo, 'none.c4') };
    expect(direct.a.map((e) => e.message)).toEqual(['second', 'first']);
    const got: Record<string, unknown[]> = {};
    const calls = gitCallsOf(() => {
      const historyOf = componentHistoryReader(repo);
      got.a1 = historyOf('a.c4');
      got.b = historyOf('b.c4');
      got.a2 = historyOf('a.c4');
      got.none1 = historyOf('none.c4');
      got.none2 = historyOf('none.c4');
    });
    expect(got.a1).toEqual(direct.a);
    expect(got.a2).toEqual(direct.a);
    expect(got.b).toEqual(direct.b);
    expect(got.none1).toEqual([]);
    expect(got.none2).toEqual(direct.none);
    expect(calls.filter(isLogFollow).map((a) => a[a.length - 1])).toEqual(['a.c4', 'b.c4', 'none.c4']);
  });

  it('returns fresh entry objects on every call (no shared arrays between nodes)', () => {
    const historyOf = componentHistoryReader(repo);
    const first = historyOf('a.c4');
    const second = historyOf('a.c4');
    expect(second).not.toBe(first);
    expect(second[0]).not.toBe(first[0]);
    first[0].message = 'changed';
    first.pop();
    expect(historyOf('a.c4')).toEqual(readComponentHistory(repo, 'a.c4'));
  });

  it('a new reader reads again (the memo lives for one build only)', () => {
    const calls = gitCallsOf(() => {
      componentHistoryReader(repo)('a.c4');
      componentHistoryReader(repo)('a.c4');
    });
    expect(calls.filter(isLogFollow)).toHaveLength(2);
  });
});

describe('buildViewModel component history', () => {
  // 3 components declared in arch.c4, 1 in other.c4: 4 component nodes with a source, 2 distinct files.
  let repo: string;
  const comps = [
    { id: 'app.one', dir: 'one', c4: 'arch.c4' },
    { id: 'app.two', dir: 'two', c4: 'arch.c4' },
    { id: 'app.three', dir: 'three', c4: 'arch.c4' },
    { id: 'app.four', dir: 'four', c4: 'other.c4' },
  ];
  const plan = (): Plan => {
    const elements: PlanElement[] = comps.map((c, i) => ({
      id: c.id,
      kind: 'component',
      title: c.dir,
      description: null,
      technology: null,
      links: [{ raw: `./src/${c.dir}/m.ts#f${i}`, path: `src/${c.dir}/m.ts`, name: `f${i}`, lines: null, title: null }],
      metadata: {},
      parent: null,
      source: { file: c.c4, line: i + 1 },
    }));
    return { files: ['arch.c4', 'other.c4'], elements, relations: [], issues: [] };
  };

  beforeAll(() => {
    repo = makeRepo('c4pm-t5-model-', {
      ...Object.fromEntries(comps.map((c, i) => [`src/${c.dir}/m.ts`, `export function f${i}(): number {\n  return ${i};\n}\n`])),
      'arch.c4': '// arch v1\n',
      'other.c4': '// other v1\n',
    });
    gitCommit(repo, 'declare components', { date: '2026-01-01T10:00:00Z' });
    fs.writeFileSync(path.join(repo, 'arch.c4'), '// arch v2\n');
    gitCommit(repo, 'edit arch', { date: '2026-01-02T10:00:00Z' });
  });

  it('runs 1 git log --follow per distinct source file; every node gets the entries readComponentHistory gives', () => {
    const p = plan();
    const snapshot = runSnapshot({ repo, plan: p, write: false, quiet: true });
    let model!: ReturnType<typeof buildViewModel>;
    const calls = gitCallsOf(() => { model = buildViewModel(snapshot, 'summary', p); });
    expect(calls.filter(isLogFollow).map((a) => a[a.length - 1]).sort()).toEqual(['arch.c4', 'other.c4']);

    const nodes = allNodes(model.root).filter((n) => n.kind === 'component' && n.source);
    expect(nodes.map((n) => n.id).sort()).toEqual(comps.map((c) => c.id).sort());
    for (const n of nodes) {
      expect(n.history).toEqual(readComponentHistory(repo, n.source!));
    }
    const one = nodes.find((n) => n.id === 'app.one')!;
    const two = nodes.find((n) => n.id === 'app.two')!;
    expect(one.history!.map((e) => e.message)).toEqual(['edit arch', 'declare components']);
    expect(two.history).not.toBe(one.history);
  });
});

describe('runHistory refs [HEAD]: no meta git calls', () => {
  let repo: string;
  let store: string;
  beforeAll(() => {
    repo = makeRepo('c4pm-t5-history-', {
      'package.json': JSON.stringify({ name: 't5-history' }),
      'a.ts': 'import { b } from "./b";\nexport const a = b;\n',
      'b.ts': 'export const b = 1;\n',
    });
    store = tmpDir('c4pm-t5-store-');
    gitCommit(repo, 'one', { date: '2026-01-01T10:00:00Z' });
  });

  it('spawns only currentBranch, commitInfo and exportCommit git calls, and stores the same meta as before', () => {
    const head = git(repo, ['rev-parse', 'HEAD']);
    const branch = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const calls = gitCallsOf(() => { runHistory({ repo, store, refs: ['HEAD'], quiet: true }); });
    expect(calls.map(withoutFilterC)).toEqual([
      ['rev-parse', '--abbrev-ref', 'HEAD'],                         // currentBranch
      ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],          // commitInfo
      ['log', '-1', '--format=%H%x1f%cI%x1f%s', head],                // commitInfo
      ['rev-list', '--count', head],                                  // commitInfo (depth)
      ['read-tree', head],                                            // exportCommit (b1124)
      ['config', '--name-only', '--get-regexp', '^filter\\..*\\.(smudge|process|clean|required)$'],   // exportCommit: filter drivers (b1184)
      ['checkout-index', '-a', '-f', expect.stringMatching(/^--prefix=.*c4pm-export-.*\/$/)],   // exportCommit
    ].map(withoutFilterC));

    const repoId = toId('t5-history');
    const [entry] = loadManifest(store, repoId).entries;
    const { meta } = loadFromHistory(store, repoId, entry);
    expect(meta).toEqual({
      tool: meta.tool,
      repoPath: path.resolve(repo),
      repoName: 't5-history',
      createdAt: meta.createdAt,
      git: { commit: head, branch, date: git(repo, ['log', '-1', '--format=%cI']), depth: 1 },
    });
  });
});
