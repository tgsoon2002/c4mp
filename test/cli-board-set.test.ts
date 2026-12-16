import * as fs from 'fs';
import type { BoardFile } from '../src/types';
import { todayIso } from '../src/board/dates';
import { runBoardCli as run, makeBoardRepo } from './helpers/boardHarness';
import { boardItem } from './helpers/boardItems';
import { readJson } from './helpers/tmp';

// P16-B15: `c4pm board set` (in-process; the real-CLI path is covered by cli-board-add and cli-board).

const START: unknown = {
  schemaVersion: 1,
  boards: [
    { id: 'main', name: 'Main', groups: [{ id: 'planned', name: 'Planned', status: 'planned' }, { id: 'triage', name: 'Needs triage' }],
      items: [boardItem('b1', { owner: 'K', due: '2026-12-01', tags: ['api'] }), boardItem('b2'), boardItem('b3', { status: 'done', closed: '2026-01-01' })] },
    { id: 'other', name: 'Other', items: [boardItem('b4')] },
  ],
};

const makeRepo = () => makeBoardRepo('c4pm-b15-', START);

const read = (file: string): BoardFile => readJson<BoardFile>(file);
const find = (f: BoardFile, id: string) => f.boards.flatMap((b) => b.items).find((i) => i.id === id)!;

describe('c4pm board set', () => {
  it('dry run shows before and after of the changed field plus updated, and writes nothing', async () => {
    const { root: repo, text } = makeRepo();
    const before = text();
    const r = await run(['set', 'b1', '--repo', repo, '--status', 'in-progress']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("set b1 (board 'main'):");
    expect(r.stdout).toContain('  status: planned -> in-progress');
    expect(r.stdout).toContain(`  updated: (none) -> ${todayIso()}`);
    expect(r.stdout).not.toContain('owner:');
    expect(r.stdout).toContain('dry run: nothing written');
    expect(text()).toBe(before);
  });

  it('prints no updated line when updated is already today', async () => {
    const { root: repo, file } = makeRepo();
    const f = read(file);
    find(f, 'b1').updated = todayIso();
    fs.writeFileSync(file, JSON.stringify(f));
    const r = await run(['set', 'b1', '--repo', repo, '--status', 'in-progress']);
    expect(r.stdout).toContain('  status: planned -> in-progress');
    expect(r.stdout).not.toContain('updated:');
  });

  it('--yes changes only that field plus updated (file diff)', async () => {
    const { root: repo, file } = makeRepo();
    const before = read(file);
    const r = await run(['set', 'b1', '--repo', repo, '--owner', 'J', '--yes']);
    expect(r.code).toBe(0);
    const after = read(file);
    expect(find(after, 'b1')).toEqual({ ...find(before, 'b1'), owner: 'J', updated: todayIso() });
    expect(find(after, 'b2')).toEqual(find(before, 'b2'));
    expect(after.boards[1]).toEqual(before.boards[1]);
  });

  it('--status done sets closed; leaving done clears it; staying done keeps it', async () => {
    const { root: repo, file } = makeRepo();
    await run(['set', 'b2', '--repo', repo, '--status', 'done', '--yes']);
    expect(find(read(file), 'b2')).toMatchObject({ status: 'done', closed: todayIso(), updated: todayIso() });
    await run(['set', 'b2', '--repo', repo, '--status', 'in-progress', '--yes']);
    expect(find(read(file), 'b2').closed).toBeUndefined();
    await run(['set', 'b3', '--repo', repo, '--title', 'Renamed', '--yes']);
    expect(find(read(file), 'b3')).toMatchObject({ title: 'Renamed', closed: '2026-01-01' });
  });

  it('none clears optional fields and lists; lists and tags are set from comma text', async () => {
    const { root: repo, file } = makeRepo();
    const r = await run(['set', 'b1', '--repo', repo, '--due', 'none', '--owner', 'none', '--tag', 'none', '--yes']);
    expect(r.code).toBe(0);
    const b1 = find(read(file), 'b1');
    expect(b1.due).toBeUndefined();
    expect(b1.owner).toBeUndefined();
    expect(b1.tags).toEqual([]);
    await run(['set', 'b1', '--repo', repo, '--tag', 'Billing, api', '--depends', 'b2,b4', '--parent', 'b2', '--group', 'triage', '--start', '2026-11-01', '--yes']);
    expect(find(read(file), 'b1')).toMatchObject({ tags: ['billing', 'api'], dependsOn: ['b2', 'b4'], parent: 'b2', group: 'triage', start: '2026-11-01' });
  });

  it('a no-op prints "nothing to change" and leaves the file byte-identical', async () => {
    const { root: repo, text } = makeRepo();
    const before = text();
    const r = await run(['set', 'b1', '--repo', repo, '--owner', 'K', '--status', 'planned', '--yes']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('nothing to change');
    expect(text()).toBe(before);
    expect((await run(['set', 'b1', '--repo', repo, '--yes'])).stdout).toBe('nothing to change');
    expect(text()).toBe(before);
  });

  describe('refusals exit 1 and write nothing', () => {
    it.each<[string, string[], RegExp]>([
      ['unknown id', ['nope', '--status', 'done'], /no item 'nope'/],
      ['unknown status', ['b1', '--status', 'todo'], /--status 'todo' should be one of/],
      ['unknown kind', ['b1', '--kind', 'epic'], /--kind 'epic'/],
      ['empty title', ['b1', '--title', ' '], /--title must not be empty/],
      ['parent in another board', ['b1', '--parent', 'b4'], /is in board 'other', not in board 'main'/],
      ['unknown parent', ['b1', '--parent', 'zzz'], /--parent 'zzz' is not an item/],
      ['unknown dependency', ['b1', '--depends', 'zzz'], /--depends 'zzz' is not an item/],
      ['bad date', ['b1', '--due', 'Oct 5'], /--due 'Oct 5' is not a date/],
      ['due before start', ['b1', '--start', '2027-01-01'], /due 2026-12-01 is earlier than start 2027-01-01/],
      ['unknown group', ['b1', '--group', 'nope'], /--group 'nope' is not a group/],
      ['bad tag', ['b1', '--tag', 'no_good'], /tag 'no_good'/],
      ['self parent (cycle)', ['b1', '--parent', 'b1'], /cycle/],
      ['self dependency (cycle)', ['b1', '--depends', 'b1'], /cycle/],
    ])('%s', async (_n, args, message) => {
      const { root: repo, text } = makeRepo();
      const before = text();
      const r = await run(['set', args[0], '--repo', repo, ...args.slice(1), '--yes']);
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(message);
      expect(text()).toBe(before);
    });

    it('a two-step nesting cycle and a dependsOn cycle are refused', async () => {
      const { root: repo, text } = makeRepo();
      await run(['set', 'b2', '--repo', repo, '--parent', 'b1', '--depends', 'b1', '--yes']);
      const before = text();
      const nest = await run(['set', 'b1', '--repo', repo, '--parent', 'b2', '--yes']);
      expect(nest.code).toBe(1);
      expect(nest.stderr).toContain('nesting');
      const dep = await run(['set', 'b1', '--repo', repo, '--depends', 'b2', '--yes']);
      expect(dep.code).toBe(1);
      expect(dep.stderr).toContain('dependsOn');
      expect(text()).toBe(before);
    });
  });

  it('a file with a parse issue is not edited', async () => {
    const { root: repo, file } = makeRepo();
    const bad = JSON.stringify({ schemaVersion: 1, boards: [{ id: 'main', name: 'M', oops: 1, items: [boardItem('b1')] }] });
    fs.writeFileSync(file, bad);
    const r = await run(['set', 'b1', '--repo', repo, '--status', 'done', '--yes']);
    expect(r.code).toBe(1);
    expect(fs.readFileSync(file, 'utf8')).toBe(bad);
  });
});
