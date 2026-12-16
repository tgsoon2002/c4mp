// Phase 17 E10 S3: This file section (repoRelative, outline parsing, renderFile). No `vscode` import.
import { runCli, testOwnPlan } from './helpers/runCli';
import { fileModel, outlineKey, parseOutline, repoRelative } from '../editors/vscode/src/side/fileSection';
import { renderFile } from '../editors/vscode/src/side/sideHtml';
import type { BoardItem } from '../editors/vscode/src/side/boardData';

describe('repoRelative', () => {
  test('inside the repo', () => {
    expect(repoRelative('/r/proj', '/r/proj/src/a.ts')).toBe('src/a.ts');
    expect(repoRelative('/r/proj/', '/r/proj/a.ts')).toBe('a.ts');
  });
  test('outside, the repo itself, a sibling with the same prefix', () => {
    expect(repoRelative('/r/proj', '/x/a.ts')).toBeNull();
    expect(repoRelative('/r/proj', '/r/proj')).toBeNull();
    expect(repoRelative('/r/proj', '/r/proj2/a.ts')).toBeNull();
  });
  test('.. segments are refused', () => {
    expect(repoRelative('/r/proj', '/r/proj/../x.ts')).toBeNull();
    expect(repoRelative('/r/proj', '/r/proj/a/../../x.ts')).toBeNull();
  });
  test('a Windows drive path (case-insensitive drive, backslashes)', () => {
    expect(repoRelative('C:\\work\\proj', 'c:\\work\\proj\\src\\a.ts')).toBe('src/a.ts');
    expect(repoRelative('C:\\work\\proj', 'D:\\work\\proj\\a.ts')).toBeNull();
  });
  test('empty input', () => {
    expect(repoRelative('', '/a.ts')).toBeNull();
    expect(repoRelative('/r', '')).toBeNull();
  });
});

describe('parseOutline', () => {
  test('refuses another shape', () => {
    expect(() => parseOutline('{"x":1}')).toThrow('not an outline');
  });
  testOwnPlan('a real outline of this repo (--with callers,items)', () => {
    const r = runCli(['outline', 'Project/editors/vscode/src/side/boardData.ts', '--json', '--with', 'callers,items']);
    expect(r.status).toBe(0);
    const o = parseOutline(r.stdout);
    expect(o.path).toBe('Project/editors/vscode/src/side/boardData.ts');
    expect(fileModel(o, []).functions.map((f) => f.name)).toContain('filterBoard');
  });
});

const outline = parseOutline(
  JSON.stringify({
    path: 'src/a.ts',
    elements: [
      { name: 'T', kind: 'type', startLine: 1, endLine: 2, owner: { id: 'p.c', title: 'Comp <A>', kind: 'component' } },
      { name: 'f', kind: 'function', startLine: 5, endLine: 9, owner: { id: 'p.c', title: 'Comp <A>', kind: 'component' }, items: ['b1', 'b9'] },
      { name: 'K', kind: 'class', startLine: 10, endLine: 30, owner: { id: 'p.c', title: 'Comp <A>', kind: 'component' }, children: [{ name: 'm', kind: 'method', startLine: 12, endLine: 14, items: [] }] },
    ],
  }),
);
const items: BoardItem[] = [{ id: 'b1', title: 'Do <it>', status: 'in-progress', owner: 'K', board: 'main' }];

describe('renderFile', () => {
  test('owner, two functions (method flattened), linked item; unknown item ids are skipped', () => {
    const h = renderFile(outline, items);
    expect(h).toContain('src/a.ts');
    expect(h).toContain('Comp &lt;A&gt;');
    expect(h).toContain('data-c4mp="reveal"');
    expect(h).toContain('line 5');
    expect(h).toContain('line 12');
    expect(h).toContain('Do &lt;it&gt;');
    expect(h).not.toContain('b9');
    expect(h).toContain('Show plan for this file');
    expect(h).not.toContain('<it>');
    expect(h).not.toMatch(/\sstyle=/);
  });
  test('no owner', () => {
    const h = renderFile({ path: 'x.ts', elements: [{ name: 'g', kind: 'function', startLine: 1, endLine: 2 }] }, []);
    expect(h).toContain('No c-item owns this file. Run Check Project to see unowned code.');
  });
  // the kinds of src/query/owner.ts OwnerRef: c4mp gives unowned code one of these two in place of no owner
  test.each([
    [{ id: 'unassigned', title: 'Unassigned', kind: 'unassigned' }],
    [{ id: 'shared-auto', title: 'Shared', kind: 'shared' }],
  ])('b1279 bug 11: an owner of kind %j is no owner; a real owner further down still counts', (auto) => {
    const g = { name: 'g', kind: 'function', startLine: 1, endLine: 2, owner: auto };
    const h = renderFile({ path: 'x.ts', elements: [g] }, []);
    expect(h).toContain('No c-item owns this file.');
    expect(h).not.toContain('data-c4mp="reveal"');
    const real = { id: 'p.c', title: 'Comp', kind: 'component' };
    expect(fileModel({ path: 'x.ts', elements: [g, { ...g, name: 'h', owner: real }] }, []).owner).toEqual(real);
  });
  test('no file or a message', () => {
    expect(renderFile(null, [])).toContain('Open a file of this project.');
    expect(renderFile(outline, [], 'c4mp is busy')).toContain('c4mp is busy');
  });
});

test('outlineKey changes with mtime and generation', () => {
  expect(outlineKey('a', 1, 1)).not.toBe(outlineKey('a', 2, 1));
  expect(outlineKey('a', 1, 1)).not.toBe(outlineKey('a', 1, 2));
});
