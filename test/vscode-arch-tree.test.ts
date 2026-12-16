// Phase 17 E10 S3: Architecture tree (buildTree, visibleRows, systemId, renderArch). No `vscode` import.
import { runCli, testOwnPlan } from './helpers/runCli';
import { MAX_ROWS, buildTree, systemId, visibleRows } from '../editors/vscode/src/side/archSection';
import type { TreeRow } from '../editors/vscode/src/side/archSection';
import { renderArch } from '../editors/vscode/src/side/sideHtml';

describe('buildTree on a real plan tree', () => {
  testOwnPlan('order, depth, status', () => {
    const r = runCli(['plan', 'tree', 'c2', 'c4mp.vscode', '-r', '--format', 'json']);
    expect(r.status).toBe(0);
    const rows = buildTree(r.stdout);
    expect(rows[0]).toMatchObject({ id: 'c4mp.vscode', kind: 'container', depth: 0, hasChildren: true });
    const comp = rows.find((x) => x.id === 'c4mp.vscode.commands');
    expect(comp).toMatchObject({ kind: 'component', depth: 1, hasChildren: true });
    expect(comp?.status).toBe('planned');
    const fn = rows.find((x) => x.id === 'c4mp.vscode.commands.registerCommands');
    expect(fn).toMatchObject({ kind: 'function', depth: 2, hasChildren: false });
    // parents come before their children
    const at = (id: string): number => rows.findIndex((x) => x.id === id);
    expect(at('c4mp.vscode.commands')).toBeLessThan(at('c4mp.vscode.commands.registerCommands'));
    expect(at('c4mp.vscode.commands.registerCommands')).toBeLessThan(at('c4mp.vscode.extension'));
  });
});

describe('systemId', () => {
  test('first [system] line of plan show text', () => {
    expect(systemId('4 .c4 files\n  ai  [person] AI\n  c4mp  [system] C4PM\n  c4mp.c4mp  [container] x\n')).toBe('c4mp');
    expect(systemId('nothing')).toBeNull();
  });
  testOwnPlan('real plan show', () => {
    const s = runCli(['plan', 'show']);
    expect(systemId(s.stdout)).toBe('c4mp');
  });
});

describe('buildTree edge cases', () => {
  test('refuses a cycle', () => {
    const j = JSON.stringify({ nodes: [{ id: 'a', kind: 'component', parent: 'b' }, { id: 'b', kind: 'component', parent: 'a' }] });
    expect(() => buildTree(j)).toThrow('cycle');
  });
  test('refuses another shape', () => {
    expect(() => buildTree('{}')).toThrow('not a plan tree');
  });
  test('drops other kinds and what is below them', () => {
    const j = JSON.stringify({
      nodes: [
        { id: 's', kind: 'system' },
        { id: 's.c', kind: 'container', parent: 's' },
        { id: 's.c.cmd', kind: 'command', parent: 's.c' },
        { id: 's.c.cmd.flag', kind: 'function', parent: 's.c.cmd' },
      ],
    });
    expect(buildTree(j).map((r) => r.id)).toEqual(['s', 's.c']);
  });
});

const row = (id: string, depth: number, hasChildren: boolean): TreeRow => ({ id, label: id, kind: 'component', status: null, depth, hasChildren });

describe('visibleRows / renderArch', () => {
  const rows = [row('a', 0, true), row('a.b', 1, true), row('a.b.c', 2, false), row('a.d', 1, false), row('z', 0, false)];
  test('closed shows only the roots; open shows children', () => {
    expect(visibleRows(rows, new Set()).map((r) => r.id)).toEqual(['a', 'z']);
    expect(visibleRows(rows, new Set(['a'])).map((r) => r.id)).toEqual(['a', 'a.b', 'a.d', 'z']);
    expect(visibleRows(rows, new Set(['a', 'a.b'])).map((r) => r.id)).toEqual(['a', 'a.b', 'a.b.c', 'a.d', 'z']);
    expect(visibleRows(rows, new Set(['a.b'])).map((r) => r.id)).toEqual(['a', 'z']);
  });
  test('html: escaped label, toggle, no inline style, status dot', () => {
    const h = renderArch([{ ...row('x', 0, true), label: '<b>X</b>', status: 'planned' }], new Set());
    expect(h).toContain('&lt;b&gt;X&lt;/b&gt;');
    expect(h).toContain('data-c4mp="archToggle"');
    expect(h).toContain('data-c4mp="arch"');
    expect(h).toContain('dot planned');
    expect(h).not.toMatch(/\sstyle=/);
  });
  test('cut at 2000 rows with one more-row', () => {
    const many = Array.from({ length: MAX_ROWS + 5 }, (_, i) => row(`n${i}`, 0, false));
    const h = renderArch(many, new Set());
    expect(h.match(/data-c4mp="arch"/g)).toHaveLength(MAX_ROWS);
    expect(h).toContain('... 5 more (use the map)');
  });
  test('empty and message', () => {
    expect(renderArch([], new Set())).toContain('No plan yet.');
    expect(renderArch([], new Set(), 'broken')).toContain('broken');
  });
});
