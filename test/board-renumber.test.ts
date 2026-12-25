import { isOpError, itemIdMentions, renumberDuplicateInRaw, renumberItem } from '../src/board/ops';
import type { OpOk } from '../src/board/ops';
import { boardItem, oneBoardFile } from './helpers/boardItems';
import type { BoardFile } from '../src/types';

// b1321: renumberItem / itemIdMentions (pure).

const TODAY = '2026-12-18';
const ids = (f: BoardFile, board: string): string[] => f.boards.find((b) => b.id === board)!.items.map((i) => i.id);
const get = (f: BoardFile, id: string) => f.boards.flatMap((b) => b.items).find((i) => i.id === id)!;

/** b1 with children b2 (dependsOn b3, b4) and b3; b4 on board `other` depends on b1; b30 and b5 only look similar. */
const FILE: BoardFile = {
  schemaVersion: 1,
  boards: [
    { id: 'main', name: 'Main', items: [
      boardItem('b1', { title: 'Parent' }),
      boardItem('b2', { parent: 'b1', dependsOn: ['b3', 'b4'], updated: '2026-01-01' }),
      boardItem('b3', { parent: 'b1' }),
      boardItem('b30', { title: 'Thirty', description: 'see b1 and sub-b1 and b10' }),
      boardItem('b5', { title: 'Fix b1 now', outcome: 'done in b1.' }),
    ] },
    { id: 'other', name: 'Other', items: [boardItem('b4', { dependsOn: ['b1', 'b5'], links: ['uid-1'] })] },
  ],
};

describe('renumberItem', () => {
  it('an explicit new id: the item, children (parent) and dependents on any board follow; order kept; links untouched', () => {
    const r = renumberItem(FILE, 'b1', 'b9', { today: TODAY }) as OpOk;
    expect(isOpError(r)).toBe(false);
    expect(ids(r.file, 'main')).toEqual(['b9', 'b2', 'b3', 'b30', 'b5']);
    expect(get(r.file, 'b2').parent).toBe('b9');
    expect(get(r.file, 'b3').parent).toBe('b9');
    expect(get(r.file, 'b4').dependsOn).toEqual(['b9', 'b5']);
    expect(get(r.file, 'b4').links).toEqual(['uid-1']);
    expect(r.lines[0]).toBe("renumber b1 -> b9  Parent  (board 'main')");
    expect(r.lines).toContain('  b2 parent: b1 -> b9');
    expect(r.lines).toContain('  b4 dependsOn: b1 -> b9');
    expect(r.lines[r.lines.length - 1]).toBe(`  updated: ${TODAY} on 4 items`);
  });

  it('dependsOn keeps its order when the id sits in the middle', () => {
    const r = renumberItem(FILE, 'b3', 'b9', { today: TODAY }) as OpOk;
    expect(get(r.file, 'b2').dependsOn).toEqual(['b9', 'b4']);
  });

  it('no new id: the next free number of the whole file', () => {
    const r = renumberItem(FILE, 'b1', undefined, { today: TODAY }) as OpOk;
    expect(r.lines[0]).toMatch(/^renumber b1 -> b31 /);
    expect(get(r.file, 'b31').title).toBe('Parent');
  });

  it('updated is set only on the renumbered item and the items that changed', () => {
    const r = renumberItem(FILE, 'b3', 'b9', { today: TODAY }) as OpOk;
    const updated = r.file.boards.flatMap((b) => b.items).filter((i) => i.updated === TODAY).map((i) => i.id).sort();
    expect(updated).toEqual(['b2', 'b9']);
    expect(get(r.file, 'b5').updated).toBeUndefined();
  });

  it('mentions of the old id are listed and NOT rewritten (b10, sub-b1 are not mentions)', () => {
    const r = renumberItem(FILE, 'b1', 'b9', { today: TODAY }) as OpOk;
    expect(r.lines).toContain('  b30 description mentions b1: not changed (check it by hand)');
    expect(r.lines).toContain('  b5 title mentions b1: not changed (check it by hand)');
    expect(r.lines).toContain('  b5 outcome mentions b1: not changed (check it by hand)');
    expect(get(r.file, 'b5').title).toBe('Fix b1 now');
    expect(get(r.file, 'b30').description).toBe('see b1 and sub-b1 and b10');
  });

  it.each([
    ['unknown id', 'b99', 'b100', "no item 'b99'"],
    ['new id taken', 'b1', 'b4', "'b4' is already an item"],
    ['bad shape', 'b1', 'B 3', "'B 3' must match"],
    ['same id', 'b1', 'b1', 'b1 and b1 are the same id'],
  ])('refuses %s', (_n, id, to, msg) => {
    const r = renumberItem(FILE, id, to, { today: TODAY });
    expect(isOpError(r)).toBe(true);
    expect((r as { error: string }).error).toContain(msg);
  });

  it('does not change its input', () => {
    const before = JSON.stringify(FILE);
    renumberItem(FILE, 'b1', 'b9', { today: TODAY });
    expect(JSON.stringify(FILE)).toBe(before);
  });
});

const item = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `T ${id}`, kind: 'task', status: 'planned', ...over });
/** The text a clean git merge leaves: b3 on two boards (raw JSON: the parser would drop the second). */
const clash = (boards?: unknown[]): string => JSON.stringify({
  schemaVersion: 1,
  boards: boards ?? [
    { id: 'main', name: 'Main', items: [item('b1'), item('b3', { title: 'A item' })] },
    { id: 'other', name: 'Other', items: [item('b3', { title: 'B item', description: 'about b3' }), item('b4', { parent: 'b3' }), item('b5', { dependsOn: ['b3', 'b1'] })] },
  ],
});
const opts = { today: TODAY };
const ok = (r: ReturnType<typeof renumberDuplicateInRaw>) => { expect(isOpError(r)).toBe(false); return r as { file: BoardFile; lines: string[] }; };

describe('renumberDuplicateInRaw', () => {
  it('default: the later copy gets the next free id; its children and dependents in its board follow; the kept copy is untouched', () => {
    const r = ok(renumberDuplicateInRaw(clash(), 'b3', undefined, opts));
    expect(ids(r.file, 'main')).toEqual(['b1', 'b3']);
    expect(get(r.file, 'b3').title).toBe('A item');
    expect(ids(r.file, 'other')).toEqual(['b6', 'b4', 'b5']);   // file order; serializeBoard sorts on write
    expect(get(r.file, 'b6').title).toBe('B item');
    expect(get(r.file, 'b4').parent).toBe('b6');
    expect(get(r.file, 'b5').dependsOn).toEqual(['b6', 'b1']);
    expect(r.lines[0]).toMatch(/^renumber b3 -> b6  B item  \(board 'other'/);
    expect(r.lines).toContain('  b6 description mentions b3: not changed (check it by hand)');
  });

  it('--board main renumbers the copy in main (the first one)', () => {
    const r = ok(renumberDuplicateInRaw(clash(), 'b3', 'b9', { ...opts, board: 'main' }));
    expect(ids(r.file, 'main')).toEqual(['b1', 'b9']);
    expect(get(r.file, 'b9').title).toBe('A item');
    expect(get(r.file, 'b4').parent).toBe('b3');   // the other board's references are not touched
    expect(r.lines).toContain("  b5 (board 'other') dependsOn b3: ambiguous after the clash, not changed");  });

  it('a reference from the other board is listed as ambiguous and unchanged', () => {
    const r = ok(renumberDuplicateInRaw(clash(), 'b3', 'b9', { ...opts, board: 'other' }));
    expect(r.lines.some((l) => l.includes('ambiguous'))).toBe(false);   // the dependents live in the target board
    const f = clash([
      { id: 'main', name: 'Main', items: [item('b3'), item('b7', { dependsOn: ['b3'] })] },
      { id: 'other', name: 'Other', items: [item('b3', { title: 'B item' })] },
    ]);
    const r2 = ok(renumberDuplicateInRaw(f, 'b3', 'b9', opts));
    expect(get(r2.file, 'b7').dependsOn).toEqual(['b3']);
    expect(r2.lines).toContain("  b7 (board 'main') dependsOn b3: ambiguous after the clash, not changed");
  });

  it('both copies in the SAME board: the later is renamed, nothing else is rewritten, a line says so', () => {
    const f = clash([{ id: 'main', name: 'Main', items: [item('b3', { title: 'A' }), item('b3', { title: 'B' }), item('b4', { parent: 'b3' })] }]);
    const r = ok(renumberDuplicateInRaw(f, 'b3', undefined, opts));
    expect(r.lines.some((l) => l.includes('holds both copies of b3'))).toBe(true);
    expect(get(r.file, 'b4').parent).toBe('b3');
    expect(get(r.file, 'b5').title).toBe('B');
  });

  it.each([
    ['only one copy', clash([{ id: 'main', name: 'Main', items: [item('b3')] }]), 'b9', undefined, 'is not used twice'],
    ['board without the id', clash(), 'b9', 'nope', "board 'nope' has no item 'b3'"],
    ['new id taken', clash(), 'b4', undefined, "'b4' is already an item"],
    ['not JSON', '{ nope', 'b9', undefined, 'not valid JSON'],
  ])('refuses: %s', (_n, text, to, board, msg) => {
    const r = renumberDuplicateInRaw(text, 'b3', to, { today: TODAY, board });
    expect(isOpError(r)).toBe(true);
    expect((r as { error: string }).error).toContain(msg);
  });

  it('another issue in the file refuses with that issue', () => {
    const f = clash([
      { id: 'main', name: 'Main', items: [item('b3'), item('1bad')] },
      { id: 'other', name: 'Other', items: [item('b3')] },
    ]);
    const r = renumberDuplicateInRaw(f, 'b3', 'b9', opts);
    expect(isOpError(r)).toBe(true);
    expect((r as { reasons: string[] }).reasons.join('\n')).toMatch(/'id' must match/);
  });
});

describe('itemIdMentions', () => {
  it('whole word only in title, description and outcome; the own item is excluded', () => {
    expect(itemIdMentions(FILE, 'b1')).toEqual([
      { itemId: 'b30', field: 'description' },
      { itemId: 'b5', field: 'title' },
      { itemId: 'b5', field: 'outcome' },
    ]);
  });

  it('b3 does not match b30, and an item never mentions itself', () => {
    const f = oneBoardFile([boardItem('b3', { title: 'b3 itself' }), boardItem('b30', { title: 'about b3, not b300' })]);
    expect(itemIdMentions(f, 'b3')).toEqual([{ itemId: 'b30', field: 'title' }]);
  });
});
