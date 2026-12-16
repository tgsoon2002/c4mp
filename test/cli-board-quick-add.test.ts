import * as fs from 'fs';
import * as path from 'path';

jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return { ...actual, readFileSync: jest.fn(actual.readFileSync) };   // the stdin test answers fd 0
});
jest.mock('../src/util/fsAtomic', () => {
  const actual = jest.requireActual('../src/util/fsAtomic');
  return { ...actual, writeAtomic: jest.fn(actual.writeAtomic) };
});

import { writeAtomic } from '../src/util/fsAtomic';
import { runBoardCli, makeBoardRepo } from './helpers/boardHarness';
import type { BoardRepo } from './helpers/boardHarness';
import { parseQuickAdd, quickAddItems } from '../src/services/boardQuickAdd';
import { serializeBoard } from '../src/board/serialize';
import type { BoardFile, BoardItem } from '../src/types';

// b1163: `c4mp board quick-add <file|->`, in-process on tmp repos (START_BOARD: b1..b5 on main, b6 on other).

let repo: BoardRepo;
beforeEach(() => { repo = makeBoardRepo('c4mp-b1163-'); (writeAtomic as jest.Mock).mockClear(); });

const run = (...args: string[]) => runBoardCli([...args, '--repo', repo.root]);
const item = (f: BoardFile, id: string): BoardItem | undefined => f.boards.flatMap((b) => b.items).find((i) => i.id === id);
const boardWrites = (): number => (writeAtomic as jest.Mock).mock.calls.filter(([p]) => p === repo.file).length;

function linesFile(lines: string[], name = 'items.txt'): string {
  const file = path.join(repo.root, name);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

/** Every feature of the grammar in one file (line numbers in the comments). */
const CHECKLIST = [
  '# sprint checklist',                              // 1
  'Login API | K | high',                            // 2 -> b7
  '  Token refresh | | low',                         // 3 -> b8, child of b7
  '',                                                // 4
  '[bug] Login page 500 | | | @2, title:T b5',       // 5 -> b9
  '- [x] Write the plan | K',                        // 6 -> b10, done
  '- [ ] Review | | medium | @prev, b3',             // 7 -> b11
];

describe('board quick-add', () => {
  it('basic: one item per line, the --kind default, the dry run lists them and writes nothing', async () => {
    const bytes = repo.text();
    const r = await run('quick-add', linesFile(['One', 'Two']), '--board', 'main');
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('2 items: 2 to add, 0 already there');
    expect(r.stdout).toContain('line 1 add task "One":');
    expect(r.stdout).toContain('line 2 add task "Two":');
    expect(r.stdout).toContain('dry run: nothing written. Add --yes to apply.');
    expect(repo.text()).toBe(bytes);
    expect(boardWrites()).toBe(0);

    expect((await run('quick-add', linesFile(['One', 'Two']), '--board', 'main', '--kind', 'feature', '--yes')).code).toBe(0);
    expect(item(repo.data(), 'b7')).toMatchObject({ title: 'One', kind: 'feature', status: 'planned' });
    expect(item(repo.data(), 'b8')).toMatchObject({ title: 'Two', kind: 'feature' });
    expect(boardWrites()).toBe(1);
  });

  it('optional fields, [kind], markdown boxes, depends @prev / @n / title: / ids, indent = parent', async () => {
    const r = await run('quick-add', linesFile(CHECKLIST), '--board', 'main', '--yes');
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    const after = repo.data();
    expect(item(after, 'b7')).toMatchObject({ title: 'Login API', kind: 'task', owner: 'K', priority: 'high', dependsOn: [] });
    expect(item(after, 'b7')!.parent).toBeUndefined();
    expect(item(after, 'b8')).toMatchObject({ title: 'Token refresh', parent: 'b7', priority: 'low' });
    expect(item(after, 'b8')!.owner).toBeUndefined();
    expect(item(after, 'b9')).toMatchObject({ title: 'Login page 500', kind: 'bug', dependsOn: ['b7', 'b5'] });
    expect(item(after, 'b10')).toMatchObject({ title: 'Write the plan', status: 'done', owner: 'K' });
    expect(item(after, 'b11')).toMatchObject({ title: 'Review', status: 'planned', priority: 'medium', dependsOn: ['b10', 'b3'] });
  });

  it('deeper indents: a child of a child, and back out to the right parent', () => {
    const p = parseQuickAdd(['A', '  B', '    C', '  D', 'E', '  F'].join('\n'), { board: 'main' });
    if ('error' in p) throw new Error(p.error);
    expect(p.ops.map((o) => [o.fields.title, o.fields.parent])).toEqual([
      ['A', undefined], ['B', '@L1'], ['C', '@L2'], ['D', '@L1'], ['E', undefined], ['F', '@L5'],
    ]);
    expect(p.lineOf).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('dry run and --yes build the same file; a re-run adds nothing', async () => {
    const dry = quickAddItems(repo.root, CHECKLIST.join('\n'), { board: 'main' }, false);
    if ('error' in dry) throw new Error(dry.error);
    expect(dry).toMatchObject({ changed: true, written: false });
    expect((await run('quick-add', linesFile(CHECKLIST), '--board', 'main', '--yes')).code).toBe(0);
    expect(repo.text()).toBe(serializeBoard((dry.result as { file: BoardFile }).file));

    const bytes = repo.text();
    const again = await run('quick-add', linesFile(CHECKLIST), '--board', 'main', '--yes');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('5 items: 0 to add, 5 already there');
    expect(again.stdout).toContain('line 3 add task "Token refresh": already done, skipped');
    expect(again.stdout).toContain('nothing to change');
    expect(repo.text()).toBe(bytes);
    expect(boardWrites()).toBe(1);
  });

  it('--json: one object, minted ids with their line', async () => {
    const j = JSON.parse((await run('quick-add', linesFile(['# x', 'One', '', 'Two']), '--board', 'main', '--json')).stdout);
    expect(j).toMatchObject({ ok: true, command: 'board quick-add', dryRun: true, written: false, minted: [{ index: 0, id: 'b7', line: 2 }, { index: 1, id: 'b8', line: 4 }] });
  });

  it('- reads the lines from stdin', async () => {
    (fs.readFileSync as jest.Mock).mockImplementationOnce((p: unknown) => {
      if (p !== 0) throw new Error(`expected stdin, got ${String(p)}`);
      return 'From stdin | K\nSecond | | | @prev\n';
    });
    const r = await run('quick-add', '-', '--board', 'main', '--yes');
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(item(repo.data(), 'b7')).toMatchObject({ title: 'From stdin', owner: 'K' });
    expect(item(repo.data(), 'b8')!.dependsOn).toEqual(['b7']);
  });
});

describe('a bad line refuses all, nothing written', () => {
  it.each([
    [['Good', 'a | b | c | d | e'], 'line 2: 5 fields, at most 4'],
    [['Good', '| K'], 'line 2: no title'],
    [['Good', 'Bad | | urgent'], "line 2: priority 'urgent' should be one of high, medium, low"],
    [['[chore] Bad'], "line 1: kind 'chore' should be one of"],
    [['  Bad'], 'line 1: indented, but no item line above it'],
    [['A', '     B'], 'line 2: indent of 5 spaces'],
    [['A', '\tB'], 'line 2: indent with spaces'],
    [['A', '    B'], 'line 2: indented 2 levels deeper'],
    [['Bad | | | @prev'], "line 1: '@prev' names the item line before, and there is none"],
    [['A', 'B | | | @3', 'C'], "line 2: '@3' names line 3; only an earlier line"],
    [['# c', 'B | | | @1'], "line 2: '@1': line 1 is not an item"],
    [['A', 'B | | | @api'], "line 2: '@api': use @prev, @<line number>"],
    [['A', 'B | | | b99'], "line 2: --depends 'b99' is not an item"],
    [['A', 'B | | | title:No such title'], "line 2: --depends 'title:No such title' matches no item"],
    [['# only a comment', ''], 'no items'],
  ])('%j: %s', async (lines, message) => {
    const bytes = repo.text();
    const r = await run('quick-add', linesFile(lines), '--board', 'main', '--yes');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(message);
    expect(repo.text()).toBe(bytes);
    expect(boardWrites()).toBe(0);
  });

  it('a bad --kind is refused before any line', async () => {
    const r = await run('quick-add', linesFile(['A']), '--board', 'main', '--kind', 'epic');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("--kind 'epic' should be one of");
  });

  it('a missing file is refused', async () => {
    const r = await run('quick-add', path.join(repo.root, 'nope.txt'), '--board', 'main');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('cannot read the lines file');
  });
});
