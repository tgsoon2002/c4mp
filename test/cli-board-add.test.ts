import * as fs from 'fs';
import * as path from 'path';
import type { BoardFile } from '../src/types';
import { nextItemId } from '../src/services/boardEdit';
import { todayIso } from '../src/board/dates';
import { runCli } from './helpers/runCli';
import { runBoardCli as run, makeBoardRepo } from './helpers/boardHarness';
import { boardItem } from './helpers/boardItems';
import { readJson } from './helpers/tmp';

// P16-B14: `c4mp board add`. Most cases run the command in-process (fast); one case spawns the real CLI.

const UID = 'u-api';   // a plan uid of the makeBoardRepo plan

const NO_PLAN = { plan: false } as const;   // the makeBoardRepo repos below have no board file; most have no plan either
const read = (file: string): BoardFile => readJson<BoardFile>(file);
const itemsOf = (f: BoardFile) => f.boards.flatMap((b) => b.items.map((i) => ({ board: b.id, ...i })));

describe('nextItemId', () => {
  it('is b<max+1> over every board; hand ids and b-prefixed words are ignored', () => {
    expect(nextItemId({ schemaVersion: 1, boards: [] })).toBe('b1');
    const f: BoardFile = { schemaVersion: 1, boards: [
      { id: 'x', name: 'X', items: [boardItem('b2'), boardItem('epic-1'), boardItem('b9x')] },
      { id: 'y', name: 'Y', items: [boardItem('b10'), boardItem('b3')] },
    ] };
    expect(nextItemId(f)).toBe('b11');
  });
});

describe('c4mp board add', () => {
  it('dry run prints the item and writes nothing; --yes creates board main with b1, then b2', async () => {
    const { root: repo, file } = makeBoardRepo('c4mp-b14-', null, NO_PLAN);
    const dry = await run(['add', '--repo', repo, '--title', 'Fix header', '--kind', 'bug']);
    expect(dry.code).toBe(0);
    expect(dry.stdout).toContain("create board 'main' (main) and add:");
    expect(dry.stdout).toContain('  id: b1');
    expect(dry.stdout).toContain('  title: Fix header');
    expect(dry.stdout).toContain(`  created: ${todayIso()}`);
    expect(dry.stdout).toContain('dry run: nothing written. Add --yes to apply.');
    expect(fs.existsSync(file)).toBe(false);

    const one = await run(['add', '--repo', repo, '--title', 'Fix header', '--kind', 'bug', '--tag', 'API, Billing', '--yes']);
    expect(one.code).toBe(0);
    expect(one.stdout).toContain("added b1 to board 'main'");
    const two = await run(['add', '--repo', repo, '--title', 'Second', '--kind', 'task', '--owner', 'K', '--due', '2026-12-01', '--yes']);
    expect(two.stdout).toContain("added b2 to board 'main'");
    const items = itemsOf(read(file));
    expect(items.map((i) => [i.board, i.id])).toEqual([['main', 'b1'], ['main', 'b2']]);
    expect(items[0]).toMatchObject({ kind: 'bug', status: 'planned', tags: ['api', 'billing'], created: todayIso() });
    expect(items[1]).toMatchObject({ owner: 'K', due: '2026-12-01' });
    expect(fs.existsSync(path.join(repo, '.c4mp', '.gitignore'))).toBe(true);
  });

  it('--board x creates board x with --board-name; ids are minted across all boards; nesting and depends work', async () => {
    const { root: repo, file } = makeBoardRepo('c4mp-b14-', null, NO_PLAN);
    await run(['add', '--repo', repo, '--title', 'A', '--kind', 'task', '--yes']);
    // one board exists: no --board needed. A new --board id creates a second board:
    const x = await run(['add', '--repo', repo, '--title', 'B', '--kind', 'feature', '--board', 'x', '--board-name', 'Board X', '--depends', 'b1', '--yes']);
    expect(x.code).toBe(0);
    const child = await run(['add', '--repo', repo, '--title', 'C', '--kind', 'task', '--board', 'x', '--parent', 'b2', '--status', 'done', '--yes']);
    expect(child.code).toBe(0);
    const f = read(file);
    expect(f.boards.map((b) => [b.id, b.name])).toEqual([['main', 'main'], ['x', 'Board X']]);
    const items = itemsOf(f);
    expect(items.find((i) => i.id === 'b2')).toMatchObject({ board: 'x', dependsOn: ['b1'] });
    expect(items.find((i) => i.id === 'b3')).toMatchObject({ board: 'x', parent: 'b2', status: 'done', closed: todayIso() });
  });

  it('two boards and no --board is refused', async () => {
    const { root: repo, file } = makeBoardRepo('c4mp-b14-', null, NO_PLAN);
    await run(['add', '--repo', repo, '--title', 'A', '--kind', 'task', '--yes']);
    await run(['add', '--repo', repo, '--title', 'B', '--kind', 'task', '--board', 'x', '--yes']);
    const text = fs.readFileSync(file, 'utf8');
    const r = await run(['add', '--repo', repo, '--title', 'C', '--kind', 'task', '--yes']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('say which with --board');
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
  });

  describe('refusals exit 1 and write nothing', () => {
    let repo: string;
    let file: string;
    let text: string;
    beforeAll(async () => {
      ({ root: repo, file } = makeBoardRepo('c4mp-b14-', null));
      await run(['add', '--repo', repo, '--title', 'A', '--kind', 'task', '--yes']);
      await run(['add', '--repo', repo, '--title', 'Other', '--kind', 'task', '--board', 'other', '--yes']);
      // now b1 in main, b2 in other; two boards, so every case below names --board
      text = fs.readFileSync(file, 'utf8');
    });

    it.each<[string, string[], RegExp]>([
      ['unknown kind', ['--kind', 'epic'], /--kind 'epic' should be one of/],
      ['unknown status', ['--kind', 'task', '--status', 'todo'], /--status 'todo' should be one of/],
      ['empty title', ['--kind', 'task', '--title', '  '], /--title must not be empty/],
      ['parent in another board', ['--kind', 'task', '--parent', 'b2'], /is in board 'other', not in board 'main'/],
      ['parent that does not exist', ['--kind', 'task', '--parent', 'b99'], /--parent 'b99' is not an item/],
      ['depends on a missing item', ['--kind', 'task', '--depends', 'b1,b99'], /--depends 'b99' is not an item/],
      ['link that is not a plan uid', ['--kind', 'task', '--link', 'nope'], /--link 'nope' matches no plan element/],
      ['group that is not on the board', ['--kind', 'task', '--group', 'triage'], /--group 'triage' is not a group of board 'main'/],
      ['bad date', ['--kind', 'task', '--due', '2026-02-30'], /--due '2026-02-30' is not a date/],
      ['due before start', ['--kind', 'task', '--start', '2026-10-10', '--due', '2026-10-01'], /earlier than --start/],
      ['bad tag', ['--kind', 'task', '--tag', 'ok,bad_tag'], /tag 'bad_tag' should be/],
      ['--board-name for an existing board', ['--kind', 'task', '--board-name', 'Nope'], /only names a NEW board/],
      ['bad new board id', ['--kind', 'task', '--board', '1bad'], /board id '1bad' must match/],
    ])('%s', async (_name, args, message) => {
      const hasTitle = args.includes('--title');
      const full = ['add', '--repo', repo, ...(hasTitle ? [] : ['--title', 'T']), ...args, ...(args.includes('--board') ? [] : ['--board', 'main']), '--yes'];
      const r = await run(full);
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(message);
      expect(r.stdout).toBe('');
      expect(fs.readFileSync(file, 'utf8')).toBe(text);
    });

    it('a missing --title or --kind is a usage error', async () => {
      expect((await run(['add', '--repo', repo, '--kind', 'task'])).code).toBe(1);
      expect((await run(['add', '--repo', repo, '--title', 'T'])).code).toBe(1);
    });

    it('--link with a plan uid works, and without any plan it says "no plan found"', async () => {
      const ok = await run(['add', '--repo', repo, '--title', 'L', '--kind', 'task', '--board', 'main', '--link', UID, '--yes']);
      expect(ok.code).toBe(0);
      expect(itemsOf(read(file)).find((i) => i.title === 'L')!.links).toEqual([UID]);

      const bare = makeBoardRepo('c4mp-b14-', null, NO_PLAN);
      const no = await run(['add', '--repo', bare.root, '--title', 'L', '--kind', 'task', '--link', UID, '--yes']);
      expect(no.code).toBe(1);
      expect(no.stderr).toContain('no plan found');
      expect(fs.existsSync(bare.file)).toBe(false);
    });
  });

  it('refuses to edit a board file that has parse issues, and leaves it untouched', async () => {
    const text = JSON.stringify({ schemaVersion: 1, boards: [{ id: 'main', name: 'M', mystery: 1, items: [] }] });
    const { root: repo, file } = makeBoardRepo('c4mp-b14-', text, NO_PLAN);
    const r = await run(['add', '--repo', repo, '--title', 'T', '--kind', 'task', '--yes']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("unknown key 'mystery'");
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
  });

  it('a new item cannot close a cycle (nothing points at it yet): parent plus depends on the same item is accepted', async () => {
    const { root: repo } = makeBoardRepo('c4mp-b14-', null, NO_PLAN);
    await run(['add', '--repo', repo, '--title', 'A', '--kind', 'task', '--yes']);
    const r = await run(['add', '--repo', repo, '--title', 'B', '--kind', 'task', '--parent', 'b1', '--depends', 'b1', '--yes']);
    expect(r.code).toBe(0);
  });

  it('ids that look like object keys are safe: a hand-written __proto__ item does not break the next id', async () => {
    const { root: repo, file } = makeBoardRepo('c4mp-b14-', { schemaVersion: 1, boards: [{ id: 'main', name: 'M', items: [{ id: '__proto__', title: 'P', kind: 'task', status: 'planned' }] }] }, NO_PLAN);
    const r = await run(['add', '--repo', repo, '--title', 'T', '--kind', 'task', '--parent', '__proto__', '--yes']);
    expect(r.code).toBe(0);
    expect(itemsOf(read(file)).map((i) => i.id).sort()).toEqual(['__proto__', 'b1']);
  });

  it('real CLI: dry run, then --yes, exit codes and stdout', () => {
    const { root: repo, file } = makeBoardRepo('c4mp-b14-', null, NO_PLAN);
    const dry = runCli(['board', 'add', '--repo', repo, '--title', 'Spawned', '--kind', 'bug']);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain('dry run: nothing written');
    expect(fs.existsSync(file)).toBe(false);
    const bad = runCli(['board', 'add', '--repo', repo, '--title', 'Spawned', '--kind', 'nope', '--yes']);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("--kind 'nope'");
    const yes = runCli(['board', 'add', '--repo', repo, '--title', 'Spawned', '--kind', 'bug', '--yes']);
    expect(yes.status).toBe(0);
    expect(itemsOf(read(file))[0]).toMatchObject({ id: 'b1', title: 'Spawned' });
  });
});
