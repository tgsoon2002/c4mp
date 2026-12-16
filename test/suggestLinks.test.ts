// b331 (SUG-1): the pure link scorer and its evaluation harness on a small hand-made plan and code. The C4MP-scale
// evaluation is scripts/suggest-eval.ts (it scans a real repo).
import * as fs from 'fs';
import * as path from 'path';
import {
  evaluateSuggestions, isTestPath, nameWords, rightLink, suggestionOps, suggestLinks,
} from '../src/c4/suggestLinks';
import type { SuggestCode } from '../src/c4/suggestLinks';
import { parseApplyOps } from '../src/services/planOps';
import type { CodeElement, FileOutline, Plan, PlanElement, PlanLink } from '../src/types';

const link = (target: string): PlanLink => {
  const [p, name] = target.split('#');
  return { raw: target, path: p, name: name ?? null, lines: null, title: null };
};

function el(id: string, kind: string, title: string, links: string[] = [], description: string | null = null): PlanElement {
  const parent = id.includes('.') ? id.slice(0, id.lastIndexOf('.')) : null;
  return { id, kind, title, description, technology: null, links: links.map(link), metadata: {}, parent, source: { file: 'plan.c4', line: 1 } };
}

const fn = (name: string, kind: CodeElement['kind'] = 'function'): CodeElement => ({ name, kind, startLine: 1, endLine: 2, lineCount: 2 });
const outline = (file: string, names: CodeElement[] = []): FileOutline => ({ file, lineCount: 10, parseError: false, elements: names });

// a small app: a board folder, a billing folder, a shared util folder, tests and fixtures
const OUTLINES: FileOutline[] = [
  outline('app/src/board/load.ts', [fn('loadBoard')]),
  outline('app/src/board/save.ts', [fn('saveBoard')]),
  outline('app/src/board/board.test.ts', [fn('loadBoard test', 'test')]),
  outline('app/src/billing/invoice.ts', [fn('makeInvoice'), fn('Invoice', 'class')]),
  outline('app/src/billing/tax.ts', [fn('taxOf')]),
  outline('app/src/util/text.ts', [fn('pad'), fn('taxOf')]),
  outline('app/src/server/routes.ts', [fn('registerRoutes')]),
  outline('app/test/fixtures/billing/invoice.ts', [fn('makeInvoice')]),
];
const CODE: SuggestCode = {
  files: OUTLINES.map((o) => o.file),
  outlines: OUTLINES,
  fileEdges: [
    { from: 'app/src/server/routes.ts', to: 'app/src/billing/invoice.ts' },
    { from: 'app/src/billing/invoice.ts', to: 'app/src/billing/tax.ts' },
  ],
};

function planOf(elements: PlanElement[], relations: Plan['relations'] = []): Plan {
  return { files: ['plan.c4'], elements: [...elements].sort((a, b) => a.id.localeCompare(b.id)), relations, issues: [] };
}

const PLAN = planOf([
  el('shop', 'system', 'Shop'),
  el('shop.app', 'container', 'App', ['app/']),
  el('shop.app.boards', 'component', 'Boards', ['app/src/board/']),
  el('shop.app.boards.loadBoard', 'function', 'loadBoard', ['app/src/board/load.ts#loadBoard']),
  el('shop.app.billing', 'component', 'Billing', ['app/src/billing/']),
  el('shop.app.billing.taxOf', 'function', 'taxOf', ['app/src/billing/tax.ts#taxOf']),
  el('shop.app.billing.makeInvoice', 'function', 'makeInvoice', ['app/src/billing/invoice.ts#makeInvoice']),
  el('shop.app.web', 'component', 'Web', ['app/src/server/routes.ts'], 'The routes (src/server/routes.ts).'),
  el('shop.app.helpers', 'component', 'Text utils', ['app/src/util/']),
], [{ from: 'shop.app.web', to: 'shop.app.billing', label: null, source: { file: 'plan.c4', line: 1 } }]);

const hide = (plan: Plan, ...ids: string[]): Plan => ({ ...plan, elements: plan.elements.map((e) => (ids.includes(e.id) ? { ...e, links: [] } : e)) });
const top = (plan: Plan, id: string) => suggestLinks(plan, CODE, { targets: [id] })[0];

describe('nameWords', () => {
  it('splits camelCase, snake_case, kebab-case and drops stop words', () => {
    expect(nameWords('planOps_editLink-file')).toEqual(['plan', 'ops', 'edit', 'link']);
    expect(nameWords('Boards file (.json)')).toEqual(['boards']);
    expect(nameWords('HTTPServer')).toEqual(['http', 'server']);
  });
});

describe('isTestPath', () => {
  it('knows test folders, fixtures and x.test.ts files', () => {
    expect(isTestPath('app/test/fixtures/a.ts')).toBe(true);
    expect(isTestPath('app/src/board/board.test.ts')).toBe(true);
    expect(isTestPath('app/src/board/load.ts')).toBe(false);
  });
});

describe('suggestLinks', () => {
  it('finds a component folder by name (plural ~ singular) and gives reasons', () => {
    const s = top(hide(PLAN, 'shop.app.boards', 'shop.app.boards.loadBoard'), 'shop.app.boards');
    expect(s.candidates[0].path).toBe('app/src/board/');
    expect(s.candidates[0].reasons.join(' | ')).toMatch(/name match: board/);
    expect(s.candidates[0].score).toBeGreaterThan(0);
    expect(s.candidates[0].score).toBeLessThanOrEqual(1);
  });

  it('uses the links of the children: the folder that holds their files', () => {
    const plan = planOf([...PLAN.elements.filter((e) => e.id !== 'shop.app.billing'), el('shop.app.billing', 'component', 'Money stuff')]);
    const s = top(plan, 'shop.app.billing');
    expect(s.candidates[0].path).toBe('app/src/billing/');
    expect(s.candidates[0].reasons.join(' | ')).toMatch(/holds 2\/2 files its children link/);
  });

  it('uses paths the description names', () => {
    const s = top(hide(PLAN, 'shop.app.web'), 'shop.app.web');
    expect(s.candidates[0].path).toBe('app/src/server/routes.ts');
    expect(s.candidates[0].reasons.join(' | ')).toMatch(/named in the description/);
  });

  it('ranks test code and fixtures low and marks code other elements link', () => {
    const s = suggestLinks(hide(PLAN, 'shop.app.billing'), CODE, { targets: ['shop.app.billing'], limit: 20 })[0];
    const paths = s.candidates.map((c) => c.path);
    expect(paths[0]).toBe('app/src/billing/');
    const fixture = s.candidates.find((c) => c.path === 'app/test/fixtures/billing/');
    expect(fixture?.reasons).toContain('test code or fixtures');
    expect(paths.indexOf('app/test/fixtures/billing/')).toBeGreaterThan(0);
  });

  it('code kinds: the symbol of that name inside the parent component links wins over the same name elsewhere', () => {
    const s = top(hide(PLAN, 'shop.app.billing.taxOf'), 'shop.app.billing.taxOf');
    expect(s.candidates.map((c) => c.path)).toEqual(['app/src/billing/tax.ts#taxOf', 'app/src/util/text.ts#taxOf']);
    expect(s.candidates[0].reasons).toContain('inside the links of shop.app.billing');
    expect(s.candidates[1].reasons).toContain('outside the links of shop.app.billing');
  });

  it('by default suggests for every unlinked element of the default kinds, nothing for linked ones', () => {
    const plan = hide(PLAN, 'shop.app.helpers', 'shop.app.boards.loadBoard');
    expect(suggestLinks(plan, CODE).map((s) => s.id)).toEqual(['shop.app.boards.loadBoard', 'shop.app.helpers']);
    expect(suggestLinks(plan, CODE, { kinds: ['function'] }).map((s) => s.id)).toEqual(['shop.app.boards.loadBoard']);
  });

  it('an element with no evidence gets no candidates', () => {
    const plan = planOf([...PLAN.elements, el('shop.app.zebra', 'component', 'Zebra')]);
    expect(top(plan, 'shop.app.zebra').candidates).toEqual([]);
  });

  it('is pure: imports only plan kinds and types (no I/O module), same output twice, the plan untouched', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/c4/suggestLinks.ts'), 'utf-8');
    const imports = [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
    expect(imports).toEqual(['../plan/plannedElements', '../names', '../types']);   // names: pure id helpers (b1210)
    const plan = hide(PLAN, 'shop.app.boards', 'shop.app.billing.taxOf');
    const before = JSON.stringify(plan);
    const a = suggestLinks(plan, CODE);
    expect(suggestLinks(plan, CODE)).toEqual(a);
    expect(JSON.stringify(plan)).toBe(before);
  });
});

describe('suggestionOps', () => {
  it('is a plan apply ops file of link ops (best candidate at or above minScore) that parseApplyOps reads', () => {
    const plan = hide(PLAN, 'shop.app.boards', 'shop.app.billing.taxOf', 'shop.app.helpers');
    const sug = suggestLinks(plan, CODE);
    const file = suggestionOps(sug);
    expect(file.schemaVersion).toBe(1);
    expect(file.ops).toEqual([
      { op: 'link', target: 'shop.app.billing.taxOf', path: 'app/src/billing/tax.ts#taxOf' },
      { op: 'link', target: 'shop.app.boards', path: 'app/src/board/' },
      { op: 'link', target: 'shop.app.helpers', path: sug.find((s) => s.id === 'shop.app.helpers')!.candidates[0].path },
    ]);
    const parsed = parseApplyOps(JSON.stringify(file));
    expect(Array.isArray(parsed)).toBe(true);
    expect(suggestionOps(sug, { minScore: 2 }).ops).toEqual([]);
  });
});

describe('rightLink', () => {
  const idx = { filesOf: (t: string) => CODE.files.filter((f) => (t.endsWith('/') ? f.startsWith(t) : f === t.split('#')[0])) };
  it('exact link, a folder whose files the element links one by one (tests aside), a symbol in a linked file', () => {
    expect(rightLink(idx, 'app/src/board/', ['app/src/board/'])).toEqual({ right: true, exact: true });
    expect(rightLink(idx, 'app/src/board/', ['app/src/board/load.ts', 'app/src/board/save.ts'])).toEqual({ right: true, exact: false });
    expect(rightLink(idx, 'app/src/board/', ['app/src/board/load.ts']).right).toBe(false);
    expect(rightLink(idx, 'app/src/board/load.ts#loadBoard', ['app/src/board/load.ts']).right).toBe(true);
    expect(rightLink(idx, 'app/src/board/load.ts#loadBoard', ['app/src/board/save.ts']).right).toBe(false);
  });
  it('a folder is right when the files it would add are taken by a more specific link of another element', () => {
    const elsewhere = new Map([['app/src/board/save.ts', ['app/src/board/save.ts']]]);
    expect(rightLink(idx, 'app/src/board/', ['app/src/board/load.ts'], elsewhere).right).toBe(true);
    const byFolder = new Map([['app/src/board/save.ts', ['app/src/']]]);
    expect(rightLink(idx, 'app/src/board/', ['app/src/board/load.ts'], byFolder).right).toBe(false);
  });
});

describe('evaluateSuggestions', () => {
  it('hides the links per kind and scores top-1 / top-3', () => {
    const r = evaluateSuggestions(PLAN, CODE, { kinds: ['component', 'function'], mode: 'kind' });
    expect(r.rows.map((x) => [x.kind, x.elements])).toEqual([['component', 4], ['function', 3]]);
    expect(r.total.elements).toBe(7);
    expect(r.misses).toEqual([]);
    expect(r.total.top1).toBe(7);
    expect(r.total.top3).toBe(7);
    expect(r.misses).toEqual([]);
  });
  it('one element at a time and deep (children hidden too) also run; deep has no child evidence', () => {
    const one = evaluateSuggestions(PLAN, CODE, { kinds: ['component'], mode: 'one' });
    expect(one.total.top1).toBe(4);
    const deepPlan = planOf([...PLAN.elements.filter((e) => e.id !== 'shop.app.billing'), el('shop.app.billing', 'component', 'Money stuff', ['app/src/billing/'])]);
    expect(evaluateSuggestions(deepPlan, CODE, { kinds: ['component'], mode: 'kind' }).misses).toEqual([]);
    const deep = evaluateSuggestions(deepPlan, CODE, { kinds: ['component'], mode: 'deep' });
    expect([deep.mode, deep.total.elements]).toEqual(['deep', 4]);
    // with the children's links hidden too, billing is found by its id and place only
    const noKids = { ...deepPlan, elements: deepPlan.elements.map((e) => (e.id.startsWith('shop.app.billing') ? { ...e, links: [] } : e)) };
    const best = suggestLinks(noKids, CODE, { targets: ['shop.app.billing'] })[0].candidates[0];
    expect(best.path).toBe('app/src/billing/');
    expect(best.reasons.join(' | ')).not.toMatch(/children/);
  });
});
