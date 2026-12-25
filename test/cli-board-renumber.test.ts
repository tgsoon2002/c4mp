import { runBoardCli, makeBoardRepo } from './helpers/boardHarness';
import type { BoardRepo } from './helpers/boardHarness';

// b1321: `c4mp board renumber <id> [new-id]` in-process on tmp repos (START_BOARD: b1..b5 on main, b6 on other; b2 and b3 nest under b1, b2 depends on b3, b6 on b5).

describe('c4mp board renumber', () => {
  let repo: BoardRepo;
  beforeEach(() => { repo = makeBoardRepo('c4mp-b1321-'); });
  const run = (...args: string[]) => runBoardCli([...args, '--repo', repo.root]);

  it('dry run prints the lines and changes nothing; --yes writes and board show finds the new id', async () => {
    const before = repo.text();
    const dry = await run('renumber', 'b3', 'b9');
    expect(dry.code).toBe(0);
    expect(dry.stdout).toContain("renumber b3 -> b9  ");
    expect(dry.stdout).toContain('  b2 dependsOn: b3 -> b9');
    expect(dry.stdout).toMatch(/dry run: nothing written/);
    expect(repo.text()).toBe(before);

    const wet = await run('renumber', 'b3', 'b9', '--yes');
    expect(wet.code).toBe(0);
    expect(repo.text()).not.toBe(before);
    expect((await run('show', 'b9')).code).toBe(0);
    expect((await run('show', 'b3')).code).toBe(1);
  });

  it('no new id: the next free one', async () => {
    const r = await run('renumber', 'b5', '--yes');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('renumber b5 -> b7');
    expect(repo.data().boards[1].items[0].dependsOn).toEqual(['b7']);
  });

  it('--json prints one object', async () => {
    const r = await run('renumber', 'b3', 'b9', '--json');
    const o = JSON.parse(r.stdout);
    expect(o).toMatchObject({ ok: true, command: 'board renumber', dryRun: true, written: false });
  });

  it('--commit without --yes is refused', async () => {
    const r = await run('renumber', 'b3', 'b9', '--commit');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('--yes');
  });

  it('an unknown id exits 1 with error: on stderr', async () => {
    const r = await run('renumber', 'b99', 'b100');
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/^error:/);
    expect(r.stderr).toContain("no item 'b99'");
  });

  describe('a board.json that uses b3 twice (the silent merge result)', () => {
    const it3 = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `T ${id}`, kind: 'task', status: 'planned', ...over });
    const CLASH = {
      schemaVersion: 1,
      boards: [
        { id: 'main', name: 'Main', items: [it3('b1'), it3('b3', { title: 'A item' })] },
        { id: 'other', name: 'Other', items: [it3('b3', { title: 'B item' }), it3('b4', { parent: 'b3' }), it3('b5', { dependsOn: ['b3'] })] },
      ],
    };
    beforeEach(() => { repo = makeBoardRepo('c4mp-b1321-dup-', CLASH); });

    it('every other board write is refused, renumber dry-runs and writes, then the board works again', async () => {
      expect((await run('add', '--title', 'x', '--kind', 'task', '--board', 'main', '--yes')).code).toBe(1);
      const before = repo.text();
      const dry = await run('renumber', 'b3', '--board', 'other');
      expect(dry.code).toBe(0);
      expect(dry.stdout).toContain("renumber b3 -> b6  B item  (board 'other'");
      expect(dry.stdout).toContain('  b4 parent: b3 -> b6');
      expect(repo.text()).toBe(before);

      const wet = await run('renumber', 'b3', '--board', 'other', '--yes');
      expect(wet.code).toBe(0);
      const text = repo.text();
      expect(text).toBe(JSON.stringify(repo.data(), null, 2) + '\n');
      expect(JSON.parse(text).boards[1].items.map((i: { id: string }) => i.id)).toEqual(['b4', 'b5', 'b6']);
      const list = await run('list', '--all');
      expect(list.stdout).toContain('A item');
      expect(list.stdout).toContain('B item');
      expect((await run('add', '--title', 'x', '--kind', 'task', '--board', 'main', '--yes')).code).toBe(0);
    });

    it('without --board the later copy changes; a second run with --board says the file no longer uses the id twice', async () => {
      expect((await run('renumber', 'b3', 'b9', '--yes')).code).toBe(0);
      expect(repo.data().boards[1].items.map((i) => i.id)).toContain('b9');
      const again = await run('renumber', 'b3', 'b10', '--board', 'other');
      expect(again.code).toBe(1);
      expect(again.stderr).toContain('--board is only for a board.json that uses the id twice');
    });

    it('check reports one critical board-duplicate-id before the repair and none after', async () => {
      const { boardForView } = require('../src/board/run') as typeof import('../src/board/run');
      const { tryResolveProject } = require('../src/outputs') as typeof import('../src/outputs');
      const crit = () => boardForView(repo.root, tryResolveProject(repo.root), null, '2026-12-18').findings.filter((f) => f.severity === 'critical');
      expect(crit().map((f) => f.rule)).toEqual(['board-duplicate-id']);
      await run('renumber', 'b3', '--board', 'other', '--yes');
      expect(crit()).toEqual([]);
    });
  });

  it('--board on a clean file is refused', async () => {
    const r = await run('renumber', 'b3', 'b9', '--board', 'main');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('--board is only for a board.json that uses the id twice');
  });
});
