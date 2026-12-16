import type { BoardItem } from '../src/types';
import { nestedOrder } from '../src/query/board';
import { formatBoardItemLine } from '../src/cli/common';
import { runBoardCli, makeBoardRepo } from './helpers/boardHarness';
import { boardItem as it1 } from './helpers/boardItems';
import { listing } from './helpers/tmp';

// P16-B13: `c4mp board list`, in process (TR-1 b359: was a spawned CLI per call).

const BOARD = {
  schemaVersion: 1,
  boards: [
    { id: 'main', name: 'Main', items: [
      it1('b1', { kind: 'feature', status: 'in-progress', owner: 'K', title: 'Quiz', tags: ['api', 'billing'], links: ['u1', 'u2'], due: '2000-01-01' }),
      it1('b2', { parent: 'b1', title: 'Child', status: 'done', owner: 'J', due: '2000-01-01' }),
      it1('b3', { kind: 'bug', title: 'Fix header', due: '2999-01-01', tags: ['api'] }),
      it1('b10', { title: 'Tenth', links: ['u1'] }),
    ] },
    { id: 'old', name: 'Old', archived: true, items: [it1('b4', { title: 'Archived item' })] },
    { id: 'later', name: 'Later', items: [it1('b5', { title: 'Other board', kind: 'issue', owner: 'K' })] },
  ],
};

describe('c4mp board list', () => {
  let repo: string;
  let before: string[];
  beforeAll(() => { repo = makeBoardRepo('c4mp-b13-', BOARD).root; before = listing(repo); });

  it('prints boards, nested items indented, natural id order, archived board hidden', async () => {
    const r = await runBoardCli(['list', '--repo', repo]);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')).toEqual([
      'board main  Main  (4 items)',
      '  b1  feature  in-progress  K  Quiz  due 2000-01-01  [api, billing]  -> 2 links',
      '    b2  task  done  J  Child  due 2000-01-01',
      '  b3  bug  planned  Fix header  due 2999-01-01  [api]',
      '  b10  task  planned  Tenth  -> 1 link',
      'board later  Later  (1 item)',
      '  b5  issue  planned  K  Other board',
    ]);
  });

  it.each<[string, string[], string[]]>([
    ['--status', ['--status', 'done'], ['b2']],
    ['--kind', ['--kind', 'bug'], ['b3']],
    ['--tag (case-insensitive)', ['--tag', 'API'], ['b1', 'b3']],
    ['--tags (case-insensitive)', ['--tags', 'API'], ['b1', 'b3']],   // b219
    ['--tags a,b needs both', ['--tags', 'api,billing'], ['b1']],
    ['--owner', ['--owner', 'K'], ['b1', 'b5']],
    ['--overdue (done is not overdue)', ['--overdue'], ['b1']],
    ['--due-before', ['--due-before', '2500-01-01'], ['b1', 'b2']],
    ['--board shows an archived board', ['--board', 'old'], ['b4']],
    ['--board main', ['--board', 'main'], ['b1', 'b2', 'b3', 'b10']],
  ])('filter %s', async (_n, args, ids) => {
    const r = await runBoardCli(['list', '--repo', repo, '--json', ...args]);
    expect(r.code).toBe(0);
    const got = JSON.parse(r.stdout).boards.flatMap((b: { items: BoardItem[] }) => b.items.map((i) => i.id));
    expect(got).toEqual(ids);
  });

  it('--all lists the archived board, marked (b443)', async () => {
    const r = await runBoardCli(['list', '--repo', repo, '--all']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('board old  Old  (archived)  (1 item)');
    expect(r.stdout).toContain('board main  Main  (4 items)');
    const j = JSON.parse((await runBoardCli(['list', '--repo', repo, '--all', '--json'])).stdout);
    expect(j.boards.map((b: { id: string; name: string; archived?: boolean }) => ({ id: b.id, name: b.name, archived: b.archived }))).toEqual([
      { id: 'main', name: 'Main', archived: undefined },
      { id: 'old', name: 'Old', archived: true },
      { id: 'later', name: 'Later', archived: undefined },
    ]);
    expect(j.boards[0]).not.toHaveProperty('archived');
  });

  it('a filtered child whose parent is filtered out is shown at the top level, boards without a match are left out', async () => {
    const r = await runBoardCli(['list', '--repo', repo, '--status', 'done']);
    expect(r.stdout.split('\n')).toEqual(['board main  Main  (1 item)', '  b2  task  done  J  Child  due 2000-01-01']);
  });

  it('--json prints exactly one object on stdout', async () => {
    const r = await runBoardCli(['list', '--repo', repo, '--json']);
    expect(r.code).toBe(0);
    const parsed = JSON.parse(r.stdout);
    expect(parsed.boards.map((b: { id: string }) => b.id)).toEqual(['main', 'later']);
    expect(parsed.boards[0].items[0]).toMatchObject({ id: 'b1', links: ['u1', 'u2'], tags: ['api', 'billing'] });
  });

  it('bad filter values and unknown boards exit 1 with a message on stderr', async () => {
    for (const args of [['--board', 'nope'], ['--due-before', 'Oct 5']]) {
      const r = await runBoardCli(['list', '--repo', repo, ...args]);
      expect(r.code).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(/^error: /);
    }
  });

  it.each([
    ['--status bogus', ['--status', 'bogus'], "error: --status 'bogus' should be one of planned, in-progress, done, abandoned"],
    ['--kind bogus', ['--kind', 'bogus', '--json'], "error: --kind 'bogus' should be one of task, feature, issue, bug, decision, question"],
  ])('b709: %s exits 1 with the allowed values (as board add and set), not an empty list', async (_n, args, message) => {
    const r = await runBoardCli(['list', '--repo', repo, ...args]);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr.trim()).toBe(message);
  });

  it('no board file: friendly line (text) or an empty object (json), exit 0, nothing created', async () => {
    const empty = makeBoardRepo('c4mp-b13-', null).root;
    const snap = listing(empty);
    const t = await runBoardCli(['list', '--repo', empty]);
    expect(t.code).toBe(0);
    expect(t.stdout).toContain('no board file (c4mp board create <id> --name "<name>" --repo R --yes starts one');   // b1165
    const j = await runBoardCli(['list', '--repo', empty, '--json']);
    expect(JSON.parse(j.stdout)).toEqual({ boards: [] });
    expect(listing(empty)).toEqual(snap);
  });

  it('a broken file prints its issues on stderr and exits 1', async () => {
    const bad = makeBoardRepo('c4mp-b13-', '{ nope').root;
    const r = await runBoardCli(['list', '--repo', bad]);
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('not valid JSON');
  });

  it('a file with a parse issue (unknown key) also exits 1 instead of showing partial data', async () => {
    const bad = makeBoardRepo('c4mp-b13-', { schemaVersion: 1, boards: [{ id: 'main', name: 'M', surprise: 1, items: [] }] }).root;
    const r = await runBoardCli(['list', '--repo', bad]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("unknown key 'surprise'");
  });

  it('list is read-only: the repo listing is unchanged after all the calls above', () => {
    expect(listing(repo)).toEqual(before);
  });
});

describe('nestedOrder / formatBoardItemLine', () => {
  it('a 20000-deep nesting chain is ordered without a stack error', () => {
    const items = Array.from({ length: 20000 }, (_, i) => it1(`b${i}`, i > 0 ? { parent: `b${i - 1}` } : {}));
    const out = nestedOrder(items);
    expect(out).toHaveLength(20000);
    expect(out[19999]).toMatchObject({ depth: 19999 });
  });

  it('items in a parent cycle or with an unknown parent are still listed', () => {
    const out = nestedOrder([it1('b1', { parent: 'b2' }), it1('b2', { parent: 'b1' }), it1('b3', { parent: 'zzz' }), it1('b4', { parent: 'b4' })]);
    expect(out.map((x) => x.item.id).sort()).toEqual(['b1', 'b2', 'b3', 'b4']);
  });

  it('a missing kind or status prints a dash; singular link', () => {
    expect(formatBoardItemLine(it1('b1', { title: 'Title b1', kind: '', status: '', links: ['x'] }))).toBe('b1  -  -  Title b1  -> 1 link');
  });
});
