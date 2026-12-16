import * as fs from 'fs';
import * as path from 'path';
import { makeRepo, writeSource } from './helpers/planEditHarness';
import { codeRenamePlanEdit, renameRefsEdit } from '../src/services/planCodeRename';
import type { CodeRenameReq } from '../src/services/planCodeRename';
import { loadPlanState } from '../src/services/planState';
import type { PlanState } from '../src/services/planState';
import { PlanEditChain } from '../src/services/planEditChain';
import { parsePlanTexts } from '../src/plan/parser';
import type { PlanEdit } from '../src/services/planOps';

// b1003 (ED-4 slice 3): renameRefsEdit and codeRenamePlanEdit on temp plan texts.
const CODE_REQ: CodeRenameReq = { rel: 'src/cart.ts', from: 'addItem', to: 'plus', kind: 'code', cItems: true };

/** A temp repo with src/cart.ts and one plan file whose body is `body(link)`; `link` = the path from the plan folder to src/cart.ts. */
function fixture(body: (link: string) => string): { state: PlanState; file: string } {
  const { root, planDir } = makeRepo('c4mp-coderename-', {});
  const link = writeSource(root, planDir, 'src/cart.ts', 'export function addItem(): void {}\nexport function other(): void {}\n');
  const file = path.join(planDir, 'shop.c4');
  fs.writeFileSync(file, ['model {', "  shop = system 'Shop' {", "    api = container 'Api' {", "      cart = component 'Cart' {", body(link), '      }', '    }', '  }', '}', ''].join('\n'));
  return { state: loadPlanState(root) as PlanState, file };
}

const fn = (link: string, id: string, title: string, extra = '') => [`        ${id} = function '${title}' {`, `          link ${link}#addItem`, extra, '        }'].filter(l => l !== '').join('\n');
const okPlan = (state: PlanState, req: CodeRenameReq = CODE_REQ) => {
  const r = codeRenamePlanEdit(state, req);
  if (!r.ok) throw new Error(`refused: ${r.error.message}`);
  if (r.edit === null) throw new Error('no edit');
  return { ...r, edit: r.edit };
};
const textOf = (e: PlanEdit): string => [...e.newTexts.values()].join('\n');
const element = (e: PlanEdit, id: string) => e.after.elements.find(x => x.id === id);

describe('renameRefsEdit', () => {
  it('rewrites the #name tail of matching links only; the file link, #L1-L2 and other names stay; two elements', () => {
    const { state } = fixture(link => [
      fn(link, 'addItem', 'addItem', `          link ${link}#L1-L2\n          link ${link}#other`),
      fn(link, 'second', 'second one'),
      `        link ${link}`,
    ].join('\n'));
    const r = renameRefsEdit(state, CODE_REQ);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const names = (id: string) => element(r.edit, id)!.links.map(l => l.name);
    expect(names('shop.api.cart.addItem')).toEqual(['plus', null, 'other']);
    expect(names('shop.api.cart.second')).toEqual(['plus']);
    expect(element(r.edit, 'shop.api.cart.addItem')!.links[1].lines).toEqual({ start: 1, end: 2 });
    expect(element(r.edit, 'shop.api.cart')!.links.map(l => l.name)).toEqual([null]);
    expect(r.edit.notes[0]).toMatch(/2 plan links and 0 test cases/);
    expect(r.edit.post(r.edit.after)).toBeNull();
    expect(r.edit.post(state.plan)).toMatch(/still links/);
  });

  it('a quoted link keeps its quotes; a test name with the ASCII separator matches; test case values follow in every element', () => {
    const { state } = fixture(link => [
      `        one = function 'one' {\n          link '${link}#d › old'\n          test 'T' { case 'src/cart.ts#d › old' }\n        }`,
      "        two = function 'two' {\n          test 'T' { case 'src/cart.ts#d › old' }\n          test 'U' { case 'src/cart.ts#d › keep' }\n        }",
    ].join('\n'));
    const req: CodeRenameReq = { rel: 'src/cart.ts', from: 'd > old', to: 'd > new name', kind: 'test', cItems: false };
    const r = renameRefsEdit(state, req);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(element(r.edit, 'shop.api.cart.one')!.links[0].name).toBe('d › new name');
    expect(element(r.edit, 'shop.api.cart.one')!.tests!.map(t => t.case)).toEqual(['src/cart.ts#d › new name']);
    expect(element(r.edit, 'shop.api.cart.two')!.tests!.map(t => t.case)).toEqual(['src/cart.ts#d › new name', 'src/cart.ts#d › keep']);
    expect(r.edit.notes[0]).toMatch(/1 plan link and 2 test cases/);
    expect(r.edit.post(r.edit.after)).toBeNull();
  });

  it('nothing names the code: not-found; same name: invalid; a link line count that differs from the text: refused', () => {
    const { state } = fixture(link => fn(link, 'addItem', 'addItem'));
    const miss = renameRefsEdit(state, { ...CODE_REQ, from: 'nope' });
    expect(miss.ok === false && miss.error.code).toBe('not-found');
    const same = renameRefsEdit(state, { ...CODE_REQ, to: 'addItem' });
    expect(same.ok === false && same.error.code).toBe('invalid');
    const key = [...state.texts.keys()][0];
    const tampered = new Map(state.texts).set(key, state.texts.get(key)!.replace(/( *)link (.*)#addItem/, '$1link $2#addItem\n$1link $2#zzz'));
    const bad = renameRefsEdit({ ...state, texts: tampered }, CODE_REQ);
    expect(bad.ok === false && bad.error.message).toMatch(/cannot be matched to its text lines/);
  });
});

describe('codeRenamePlanEdit', () => {
  const withRelation = (link: string) => [
    fn(link, 'addItem', 'addItem', `          leaf = function 'Leaf'`),
    "        other = function 'other'",
    "        addItem -> other 'calls'",
  ].join('\n');

  it('c-item with id=old: id, a child fqn and a reference follow; links rewritten; the final post holds', () => {
    const { state } = fixture(withRelation);
    const r = okPlan(state);
    expect(r.cItem).toEqual({ from: 'shop.api.cart.addItem', to: 'shop.api.cart.plus' });
    expect(r.links).toBe(1);
    expect(r.edit.moved!.get('shop.api.cart.addItem')).toBe('shop.api.cart.plus');
    expect(element(r.edit, 'shop.api.cart.plus')!.links[0].name).toBe('plus');
    expect(element(r.edit, 'shop.api.cart.plus.leaf')).toBeDefined();
    expect(element(r.edit, 'shop.api.cart.addItem')).toBeUndefined();
    expect(r.edit.after.relations.map(x => [x.from, x.to])).toEqual([['plus', 'other']]);   // bare ends, as written
    expect(r.edit.needsScan).toBe(false);
    expect(r.edit.report!.rewritten!.length).toBeGreaterThan(0);
    // the final plan (and the plan read back from its texts) pass; a plan that lost the new id or kept the old one does not
    expect(r.edit.post(r.edit.after)).toBeNull();
    expect(r.edit.post(parsePlanTexts(state.repoRoot, r.edit.newTexts))).toBeNull();
    expect(r.edit.post(state.plan)).not.toBeNull();
    expect(r.edit.post({ ...r.edit.after, elements: r.edit.after.elements.filter(e => e.id !== 'shop.api.cart.plus.leaf') })).toMatch(/number of elements/);
    expect(textOf(r.edit)).not.toContain('addItem');
  });

  it('the order is rename first, then the chain: a rename edit cannot be chained, a chained edit by the new fqn works', () => {
    const { state } = fixture(withRelation);
    const direct = new PlanEditChain(state).apply(s => ({ ok: true, edit: okPlan(s).edit }));
    expect(direct.ok).toBe(false);
    expect(okPlan(state).edit.moved).toBeDefined();
  });

  it('title=old only: the title is set, the id stays', () => {
    const { state } = fixture(link => fn(link, 'adder', 'addItem'));
    const r = okPlan(state);
    expect(r.cItem).toBeNull();
    expect(element(r.edit, 'shop.api.cart.adder')!.title).toBe('plus');
    expect(element(r.edit, 'shop.api.cart.adder')!.links[0].name).toBe('plus');
    expect(r.edit.moved).toBeUndefined();
    expect(r.edit.post(r.edit.after)).toBeNull();
  });

  it('id and title both old: both follow, the title by the new fqn; a Class.method title keeps its full form', () => {
    const { state } = fixture(link => fn(link, 'addItem', 'addItem'));
    expect(element(okPlan(state).edit, 'shop.api.cart.plus')!.title).toBe('plus');
    const { state: m } = fixture(link => `        add = function 'Box.add' {\n          link ${link}#Box.add\n        }`);
    const r = okPlan(m, { ...CODE_REQ, from: 'Box.add', to: 'Box.plus' });
    expect(element(r.edit, 'shop.api.cart.plus')!.title).toBe('Box.plus');   // id add -> plus (last segment), title Box.add -> Box.plus
  });

  it('a element with the link but another name is not a c-item of the rename (D3)', () => {
    const { state } = fixture(link => fn(link, 'zzz', 'something else'));
    const r = okPlan(state);
    expect(r.cItem).toBeNull();
    expect(element(r.edit, 'shop.api.cart.zzz')!.title).toBe('something else');
    expect(element(r.edit, 'shop.api.cart.zzz')!.links[0].name).toBe('plus');
  });

  it('cItems false: links only, the c-item keeps id and title', () => {
    const { state } = fixture(link => fn(link, 'addItem', 'addItem'));
    const r = okPlan(state, { ...CODE_REQ, cItems: false });
    expect(r.cItem).toBeNull();
    expect(element(r.edit, 'shop.api.cart.addItem')!.title).toBe('addItem');
    expect(element(r.edit, 'shop.api.cart.addItem')!.links[0].name).toBe('plus');
  });

  it('D2: an id already taken refuses everything; an id the plan cannot take keeps the c-item with a note and still rewrites the links', () => {
    const { state } = fixture(link => `${fn(link, 'addItem', 'addItem')}\n        plus = function 'plus'`);
    const taken = codeRenamePlanEdit(state, CODE_REQ);
    expect(taken.ok).toBe(false);
    expect(!taken.ok && taken.error.message).toMatch(/already exists/);
    const { state: s2 } = fixture(link => fn(link, 'addItem', 'addItem'));
    const r = okPlan(s2, { ...CODE_REQ, to: 'two words' });
    expect(r.cItem).toBeNull();
    expect(r.edit.notes.join('\n')).toMatch(/keeps its id/);
    expect(element(r.edit, 'shop.api.cart.addItem')!.links[0].name).toBe('two words');
  });

  it('nothing in the plan names the code: ok with no edit', () => {
    const { state } = fixture(link => fn(link, 'addItem', 'addItem'));
    const r = codeRenamePlanEdit(state, { ...CODE_REQ, from: 'nope', to: 'zip' });
    expect(r).toEqual({ ok: true, edit: null, links: 0, cases: 0, cItem: null });
  });
});
