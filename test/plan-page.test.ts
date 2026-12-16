import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildPageModel } from '../src/page/html';
import { buildPlanPage } from '../src/page/planPage';
import { readPlanSource } from '../src/page/planSource';
import { forEachNode, viewRoots } from '../src/view/tree';
import type { ViewModel, ViewNode } from '../src/types';

// Web tier 1 (A1, b1262): the page data from plan texts alone (src/page/planSource.ts, planPage.ts), compared with the
// scanned page of the same repo, and the folder rules.

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { parsePlanPageArgs, readPlanTexts } = require('../scripts/plan-page.js') as {
  parsePlanPageArgs: (argv: string[]) => Record<string, string>;
  readPlanTexts: (repo: string) => { texts: Map<string, string>; skipped: string[] };
};

const FIXTURES = path.join(__dirname, 'fixtures');
const TOP = path.join(__dirname, '..', '..');
const META = { repoName: 'Any name', commit: 'c0ffee0123456789', date: '2026-12-16T10:00:00Z' };

const build = (texts: Map<string, string>, project?: string): { model: ViewModel; warnings: string[] } => {
  const { data, warnings } = buildPlanPage(readPlanSource(texts, project), META);
  return { model: data as ViewModel, warnings };
};
const nodes = (model: ViewModel): ViewNode[] => {
  const out: ViewNode[] = [];
  for (const [, root] of viewRoots(model)) forEachNode(root, (n) => out.push(n));
  return out;
};

/** The fixture's data folder texts; a plan kept in `<fixture>/c4/` goes to the project's plan folder. */
function textsOf(fixture: string, id: string): Map<string, string> {
  const repo = path.join(FIXTURES, fixture);
  const { texts } = readPlanTexts(repo);
  const c4 = path.join(repo, 'c4');
  if (fs.existsSync(c4)) {
    for (const f of fs.readdirSync(c4)) if (f.endsWith('.c4')) texts.set(`.c4mp/projects/${id}/plan/${f}`, fs.readFileSync(path.join(c4, f), 'utf8'));
  }
  return texts;
}

/** A fixture copy with its own `.git`, so the scan finds this repo's project and not the C4MP repo above it. */
function copyOf(fixture: string): string {
  const root = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-plan-page-'))), fixture);
  fs.cpSync(path.join(FIXTURES, fixture), root, { recursive: true });
  fs.mkdirSync(path.join(root, '.git'));
  return root;
}

describe('buildPlanPage against the scanned page of the same repo', () => {
  // [fixture, project id, what it stands for, relations, boxes only the scan adds]
  test.each([
    ['layers-claim', 'layers-claim', 'function links', 2, []],
    ['layers-folder', 'layers-folder', 'no function links', 1, []],
    ['sim-shop', 'sim-shop', 'simulations with broken refs', 0, ['arch container Sim Shop']],
    ['sim-demo-shop', 'shop', 'storage and simulations', 14, []],
  ])('%s (%s): the same containers, components, relations, trees and simulations (%s)', (fixture, id, _what, relations, scanOnly) => {
    const { model: full } = buildPageModel({ repo: copyOf(fixture) });
    const { model } = build(textsOf(fixture, id));

    // By name: a scanned box a plan element stands in for keeps its folder as id and takes the plan's title.
    const KINDS = ['system', 'container', 'component', 'person', 'external', 'screen', 'region', 'control', 'store', 'record', 'field'];
    const boxes = (m: ViewModel): string[] => {
      const out: string[] = [];
      for (const [view, root] of viewRoots(m)) forEachNode(root, (n) => { if (KINDS.includes(n.kind)) out.push(`${view} ${n.kind} ${n.name}`); });
      return out.sort();
    };
    expect([...boxes(model), ...scanOnly].sort()).toEqual(boxes(full));
    const rels = (m: ViewModel): string[] => {
      const name = new Map(nodes(m).map((n) => [n.id, n.name]));
      return (m.relations ?? []).map((r) => `${name.get(r.from)} -> ${name.get(r.to)} ${r.label}`);
    };
    expect(rels(model)).toEqual(rels(full));
    expect(rels(model)).toHaveLength(relations);
    const sims = (m: ViewModel): unknown => (m.sims ?? []).map((s) => [s.id, s.file, s.steps.length, s.stages?.length]);
    expect(sims(model)).toEqual(sims(full));
    expect(model.title).toBe(full.title);
  });

  test("this repo's plan: every container and component of the plan is drawn, with board, storage, IO and simulations; the plan files parse without a warning", () => {
    const { texts } = readPlanTexts(TOP);
    if (texts.size === 0) return;   // the public tree has no .c4mp folder
    const { model, warnings } = build(texts);
    const drawn = new Set(nodes(model).map((n) => n.id));
    const declared = [...texts].filter(([p]) => p.endsWith('.c4')).map(([, t]) => t).join('\n').match(/^\s*\w+ = component '/gm) ?? [];
    expect([...drawn].length).toBeGreaterThan(declared.length);
    expect(nodes(model).filter((n) => n.kind === 'component')).toHaveLength(declared.length);
    expect(model.board?.boards.length).toBeGreaterThan(0);
    expect(model.navView && model.storageView && model.sims?.length).toBeTruthy();
    expect(warnings.filter((w) => w.includes('/plan/'))).toEqual([]);   // board and simulation texts change daily; `c4mp check` watches them
  });
});

const PLAN = `specification { element system element container element component element function }
model {
  shop = system 'Shop' {
    api = container 'Api' {
      cart = component 'Cart' {
        link ../../../../src/cart.ts#add
        add = function 'add' {
          link ../../../../src/cart.ts#add
          metadata { status 'done' signature 'add(id: string): void' }
        }
        later = function 'later' {
          metadata { status 'planned' signature 'later(): void' }
        }
        drop = function 'drop' {
          metadata { status 'in-progress' }
        }
      }
    }
  }
}
`;
const board = (links: string[]): string => JSON.stringify({ schemaVersion: 1, boards: [{ id: 'main', name: 'Main', items: [{ id: 'b1', title: 'T', kind: 'task', status: 'planned', links }] }] });
const repo = (files: Record<string, string>, dir = '.c4mp/projects/shop'): Map<string, string> =>
  new Map(Object.entries(files).map(([k, v]) => [`${dir}/${k}`, v]));

describe('buildPlanPage', () => {
  test('marks the page as made without code; the plan status decides what is drawn as planned', () => {
    const { model, warnings } = build(repo({ 'plan/a.c4': PLAN }));
    expect(warnings).toEqual([]);
    expect(model).toMatchObject({ noCode: true, repoPath: '', title: 'Shop', subtitle: 'c0ffee0 · 2026-12-16', files: [{ path: '.c4mp/projects/shop/plan/a.c4' }] });
    expect(model.notices).toBeUndefined();
    expect(model.summary).toBe('Any name — 1 container, 1 component in the plan; the code was not read');
    const fns = nodes(model).filter((n) => n.kind === 'function').map((n) => [n.name, n.builtState, n.detail]).sort();
    expect(fns).toEqual([
      ['add', 'built', 'add(id: string): void'],
      ['drop', undefined, 'function'],   // in-progress: no mark (b1265)
      ['later', 'planned', 'planned · later(): void'],
    ]);
  });

  test('no commit: the header says no git', () => {
    const { data } = buildPlanPage(readPlanSource(repo({ 'plan/a.c4': PLAN })), { ...META, commit: null });
    expect((data as ViewModel).subtitle).toBe('no git · 2026-12-16');
  });

  test('every text or link that cannot be used is a warning, also on the page; the rest is drawn', () => {
    const bad = PLAN.replace("cart = component 'Cart' {", "cart = component 'Cart' {\n        -> shop.api.gone 'calls'\n        stray\n");
    const { model, warnings } = build(repo({
      'plan/a.c4': bad,
      'plan/b.c4': "model {\n  extend shop.nowhere {\n  }\n}\n",
      'plan/io/shop.web.home.html': '<p>x</p>',
      'plan/notes.md': '# notes',
      'board/board.json': board(['no-such-uid']),
      'sim/s-1.json': '{ nope',
      'sim/s-2.json': JSON.stringify({ schemaVersion: 1, id: 's-2', kind: 'flow', title: 'T', steps: [{ target: 'src/x.ts#f', view: 'arch' }, { target: 'shop.api.cart', view: 'arch' }] }),
      'sim/draft.json': '{}',
    }));
    const dir = '.c4mp/projects/shop/';
    for (const want of [
      `${dir}plan/notes.md: not a plan, board, simulation or wireframe file (skipped)`,
      "no plan element 'shop.api.gone'",
      `${dir}plan/a.c4:7: stray word 'stray'`,
      "extend shop.nowhere: no plan element 'shop.nowhere'",
      `wireframe ${dir}plan/io/shop.web.home.html: names no screen of the plan, not drawn`,
      "board: b1 links 'no-such-uid'",
      `${dir}sim/s-1.json: not valid JSON`,
      `${dir}sim/draft.json: file name must be s-<N>.json`,
      "simulation s-2 step 1: target 'src/x.ts#f' resolves to nothing (no plan element has this uid or fqn, the code was not read)",
    ]) expect(warnings).toEqual(expect.arrayContaining([expect.stringContaining(want)]));
    expect(warnings).toHaveLength(9);
    expect(model.notices).toEqual(warnings);
    expect(model.sims?.map((s) => [s.id, s.file])).toEqual([['s-2', `${dir}sim/s-2.json`]]);
    expect(model.board?.boards).toHaveLength(1);
    expect(nodes(model).some((n) => n.id === 'shop.api.cart')).toBe(true);
  });

  test('a broken board leaves a page without a board and says why', () => {
    const { model, warnings } = build(repo({ 'plan/a.c4': PLAN, 'board/board.json': '{ nope' }));
    expect(model.board).toBeUndefined();
    expect(warnings).toEqual([expect.stringMatching(/^board: board file is not valid JSON/)]);
  });

  test('no plan: a board alone still opens', () => {
    const { model, warnings } = build(repo({ 'board/board.json': board([]) }));
    expect(model.board?.boards).toHaveLength(1);
    expect(warnings).toEqual(["project 'shop' has no plan files (.c4)"]);
  });

  test('wireframes: the screens draw the same files as the scanned page; one that cannot be used is one warning line', () => {
    const texts = textsOf('sim-demo-shop', 'shop');
    const { model: full } = buildPageModel({ repo: copyOf('sim-demo-shop') });
    const { model, warnings } = build(texts);
    expect(JSON.stringify(model.nav)).toContain('"wireframe"');
    expect(JSON.stringify(model.nav)).toBe(JSON.stringify(full.nav));
    expect(warnings.filter((w) => w.startsWith('wireframe '))).toEqual([]);
    const home = [...texts.keys()].find((p) => p.endsWith('plan/io/shop.web.home.html')) as string;
    const broken = new Map(texts).set(home, 'x'.repeat(600 * 1024));
    const out = build(broken);
    expect(out.warnings.filter((w) => w.startsWith('wireframe '))).toEqual([expect.stringContaining(`wireframe ${home}: is 600 KB, over the 512 KB cap`)]);
    expect(out.model.notices).toEqual(out.warnings);
  });

  test('works with fs and child_process throwing, with the same result', () => {
    const texts = textsOf('sim-demo-shop', 'shop');
    const want = JSON.stringify(build(texts));
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const modules = [require('fs'), require('child_process')] as Record<string, unknown>[];
    const spies = modules.flatMap((m) => Object.keys(m).filter((k) => typeof m[k] === 'function' && !/^[A-Z_]/.test(k))
      .map((k) => jest.spyOn(m as Record<string, () => unknown>, k).mockImplementation(() => { throw new Error(`${k} called`); })));
    let got: string;
    let reached = false;
    try {
      try { fs.readFileSync(__filename); } catch { reached = true; }
      got = JSON.stringify(build(texts));
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    expect(reached).toBe(true);   // the guard is on for code that imports fs as the sources do
    expect(got).toBe(want);
  });
});

describe('readPlanSource', () => {
  const files = { 'plan/a.c4': PLAN, 'plan/sub/b.c4': 'model {}', 'plan/io/x.html': '<p>', 'plan/io/site.css': 'p{}', 'board/board.json': '{}', 'sim/s-1.json': '{}', 'data/x.json': '{}', 'history/y.json': '{}', 'acknowledged.json': '[]', '.DS_Store': '' };

  test.each(['.c4mp', '.c4pm'])('%s: one project, its texts sorted, machine files left out quietly', (dataDir) => {
    const p = `${dataDir}/projects/shop/`;
    const s = readPlanSource(repo(files, `${dataDir}/projects/shop`));
    expect(s).toMatchObject({ dataDir, projectIds: ['shop'], projectId: 'shop', boardText: '{}', problems: [] });
    expect([...s.planTexts.keys()]).toEqual([`${p}plan/a.c4`, `${p}plan/sub/b.c4`]);
    expect([...s.ioTexts.keys()]).toEqual([`${p}plan/io/site.css`, `${p}plan/io/x.html`]);
    expect([...s.simTexts.keys()]).toEqual([`${p}sim/s-1.json`]);
  });

  test('both folders: .c4mp wins and the problem names both', () => {
    const s = readPlanSource(new Map([...repo({ 'plan/old.c4': '' }, '.c4pm/projects/old'), ...repo({ 'plan/a.c4': PLAN })]));
    expect(s).toMatchObject({ dataDir: '.c4mp', projectIds: ['shop'], projectId: 'shop' });
    expect(s.problems).toEqual(['the repo holds both .c4mp and .c4pm; using .c4mp and ignoring .c4pm']);
  });

  test('two projects: none is chosen until one is asked for; an unknown id is a problem', () => {
    const texts = new Map([...repo({ 'plan/a.c4': PLAN }), ...repo({ 'plan/b.c4': '' }, '.c4mp/projects/api')]);
    expect(readPlanSource(texts)).toMatchObject({ projectIds: ['api', 'shop'], projectId: null, problems: ['.c4mp holds several projects, choose one: api, shop'] });
    const s = readPlanSource(texts, 'api');
    expect(s).toMatchObject({ projectId: 'api', problems: [] });
    expect([...s.planTexts.keys()]).toEqual(['.c4mp/projects/api/plan/b.c4']);
    expect(readPlanSource(texts, 'web')).toMatchObject({ projectId: null, problems: ["no project 'web' in .c4mp; it holds: api, shop"] });
  });

  test.each([
    ['no data folder', new Map([['src/a.ts', '']]), null, 'no .c4mp folder: this repo has no plan to show'],
    ['no project', new Map([['.c4mp/config.json', '{}']]), '.c4mp', '.c4mp holds no project'],
  ])('%s: said plainly, and the page still builds', (_name, texts, dataDir, problem) => {
    const s = readPlanSource(texts);
    expect(s).toMatchObject({ dataDir, projectId: null, problems: [problem] });
    expect(buildPlanPage(s, META).warnings).toEqual([problem]);
  });

  test.each([
    ['{ "architectureDir": "docs/c4" }', [/^the config keeps the plan in 'docs\/c4' \(architectureDir\)/]],
    ['{ nope', [/^\.c4mp\/config\.json is not valid JSON/]],
    ['{ "architectureDir": null }', []],
  ])('config.json %s', (config, want) => {
    const texts = repo({ 'plan/a.c4': PLAN }).set('.c4mp/config.json', config);
    expect(readPlanSource(texts).problems).toEqual(want.map((re) => expect.stringMatching(re)));
  });
});

describe('scripts/plan-page.js', () => {
  test('arguments: both folders are needed, an unknown flag or a missing value is refused', () => {
    expect(parsePlanPageArgs(['--repo', 'a', '--out', 'b', '--project', 'c'])).toEqual({ repo: 'a', out: 'b', project: 'c' });
    for (const argv of [[], ['--repo', 'a'], ['--nope', 'x'], ['--repo']]) expect(() => parsePlanPageArgs(argv)).toThrow(/usage:/);
  });

  test('reads the data folder only, without data/ and history/', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-plan-texts-'));
    for (const f of ['src/a.ts', '.c4mp/config.json', '.c4mp/projects/p/plan/a.c4', '.c4mp/projects/p/data/x.json', '.c4mp/projects/p/history/y.json']) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), f);
    }
    const { texts, skipped } = readPlanTexts(root);
    expect([...texts.keys()].sort()).toEqual(['.c4mp/config.json', '.c4mp/projects/p/plan/a.c4']);
    expect(skipped).toEqual([]);
  });
});
