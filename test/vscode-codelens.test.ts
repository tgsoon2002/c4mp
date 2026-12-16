// Phase 17 E10 S4: CodeLens model (lensesFor and helpers). No `vscode` import.
import { runCli, testOwnPlan } from './helpers/runCli';
import { callersText, inProgressItemFor, lensesFor, needsOwnerItem } from '../editors/vscode/src/codeLensModel';
import { parseOutline } from '../editors/vscode/src/side/fileSection';
import type { OutlineJson } from '../editors/vscode/src/side/fileSection';

const owner = { id: 'p.serve', title: 'Live server', kind: 'component' };
const outline = (elements: object[]): OutlineJson => parseOutline(JSON.stringify({ path: 'src/a.ts', elements }));
const fn = (name: string, startLine: number, extra: object = {}): object => ({ name, kind: 'function', startLine, endLine: startLine + 3, owner, ...extra });

describe('callersText', () => {
  test('singular, plural, zero, unresolved, none', () => {
    expect(callersText(1, undefined)).toBe('1 caller');
    expect(callersText(2, undefined)).toBe('2 callers');
    expect(callersText(0, undefined)).toBe('0 callers');
    expect(callersText(0, 3)).toBe('0 callers (3 possible)');
    expect(callersText(undefined, 3)).toBe('');
  });
});

describe('lensesFor', () => {
  test('title with item and callers, 0-based line, command opens the item', () => {
    const l = lensesFor(outline([fn('createServeServer', 100, { callers: 1, items: ['b7', 'b9'] })]), { max: 300 });
    expect(l).toEqual([{ line: 99, title: 'C4MP: Live server · b7 · 1 caller', commandId: 'c4mp.openItem', arg: 'b7' }]);
  });
  test('no b-item: text and plan for file; unresolved text', () => {
    const l = lensesFor(outline([fn('f', 5, { callers: 0, unresolved: 3, items: [] })]), { max: 300 });
    expect(l).toEqual([{ line: 4, title: 'C4MP: Live server · no b-item · 0 callers (3 possible)', commandId: 'c4mp.planForFile', arg: 'src/a.ts' }]);
  });
  test('owner fallback: in-progress item of the owner component', () => {
    const l = lensesFor(outline([fn('f', 5, { callers: 2, items: [] })]), { max: 300, ownerItem: (id) => (id === 'p.serve' ? 'b3' : null) });
    expect(l[0]).toMatchObject({ title: 'C4MP: Live server · b3 · 2 callers', commandId: 'c4mp.openItem', arg: 'b3' });
  });
  test('a linked item wins over the owner fallback', () => {
    const l = lensesFor(outline([fn('f', 5, { callers: 2, items: ['b1'] })]), { max: 300, ownerItem: () => 'b3' });
    expect(l[0].arg).toBe('b1');
  });
  test('types and values get no lens; methods do (nested)', () => {
    const l = lensesFor(
      outline([
        { name: 'T', kind: 'type', startLine: 1, endLine: 2, owner },
        { name: 'V', kind: 'value', startLine: 3, endLine: 3, owner },
        { name: 'K', kind: 'class', startLine: 5, endLine: 30, owner, children: [{ name: 'm', kind: 'method', startLine: 7, endLine: 9, owner, callers: 4 }] },
      ]),
      { max: 300 },
    );
    expect(l.map((x) => x.line)).toEqual([6]);
    expect(l[0].title).toBe('C4MP: Live server · no b-item · 4 callers');
  });
  test('no owner', () => {
    const l = lensesFor(outline([{ name: 'g', kind: 'function', startLine: 2, endLine: 4 }]), { max: 300 });
    expect(l).toEqual([{ line: 1, title: 'C4MP: no owner', commandId: 'c4mp.planForFile', arg: 'src/a.ts' }]);
  });
  test('max cuts the list', () => {
    const many = Array.from({ length: 10 }, (_, i) => fn(`f${i}`, i * 5 + 1));
    expect(lensesFor(outline(many), { max: 4 })).toHaveLength(4);
    expect(lensesFor(outline(many), { max: 0 })).toHaveLength(0);
  });
});

describe('owner fallback helpers', () => {
  test('b1279 bug 11: unowned code (kind unassigned or shared) says "no owner" and asks for no owner item', () => {
    for (const auto of [{ id: 'unassigned', title: 'Unassigned', kind: 'unassigned' }, { id: 'shared-auto', title: 'Shared', kind: 'shared' }]) {
      const o = outline([fn('f', 5, { callers: 2, items: [], owner: auto })]);
      expect(lensesFor(o, { max: 300, ownerItem: () => 'b3' })).toEqual([{ line: 4, title: 'C4MP: no owner', commandId: 'c4mp.planForFile', arg: 'src/a.ts' }]);
      expect(needsOwnerItem(o)).toBe(false);
    }
  });
  test('needsOwnerItem', () => {
    expect(needsOwnerItem(outline([fn('f', 1, { items: [] })]))).toBe(true);
    expect(needsOwnerItem(outline([fn('f', 1, { items: ['b1'] })]))).toBe(false);
    expect(needsOwnerItem(outline([{ name: 'g', kind: 'function', startLine: 1, endLine: 2 }]))).toBe(false);
  });
  test('inProgressItemFor picks the first in-progress item linking the uid; bad json gives null', () => {
    const board = JSON.stringify({
      boards: [
        {
          items: [
            { id: 'b1', status: 'done', links: ['u1'] },
            { id: 'b2', status: 'planned', links: ['u1'] },
            { id: 'b3', status: 'in-progress', links: ['u9'] },
            { id: 'b4', status: 'in-progress', links: ['u1', 'u2'] },
          ],
        },
      ],
    });
    expect(inProgressItemFor(board, 'u1')).toBe('b4');
    expect(inProgressItemFor(board, 'zz')).toBeNull();
    expect(inProgressItemFor('nope', 'u1')).toBeNull();
  });
});

describe('real outline of this repo (--with callers,items)', () => {
  testOwnPlan('a lens above createServeServer', () => {
    const r = runCli(['outline', 'Project/src/serve/server.ts', '--json', '--with', 'callers,items']);
    expect(r.status).toBe(0);
    const o = parseOutline(r.stdout);
    const l = lensesFor(o, { max: 300 });
    const el = o.elements.find((e) => e.name === 'createServeServer');
    expect(el).toBeDefined();
    const mine = l.find((x) => x.line === (el?.startLine ?? 0) - 1);
    expect(mine?.title.startsWith('C4MP: Live server')).toBe(true);
    expect(mine?.title).toMatch(/callers?/);
  });
});
