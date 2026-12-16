import * as fs from 'fs';
import * as path from 'path';

jest.mock('../src/util/fsAtomic', () => {
  const actual = jest.requireActual('../src/util/fsAtomic');
  return { ...actual, writeAtomic: jest.fn(actual.writeAtomic) };
});

import { writeAtomic } from '../src/util/fsAtomic';
import { runBoardCli, makeBoardRepo } from './helpers/boardHarness';
import type { BoardRepo } from './helpers/boardHarness';
import { readJson } from './helpers/tmp';
import { applyBoardOps, parseBoardApplyOps } from '../src/services/boardBatch';
import type { BoardApplyOp } from '../src/services/boardBatch';
import { todayIso } from '../src/board/dates';
import { serializeBoard } from '../src/board/serialize';
import type { BoardFile, BoardItem } from '../src/types';

// b442: `c4mp board apply <file>` (alias board batch), in-process on tmp repos.

let repo: BoardRepo;
beforeEach(() => { repo = makeBoardRepo('c4mp-b442-'); (writeAtomic as jest.Mock).mockClear(); });

const run = (...args: string[]) => runBoardCli([...args, '--repo', repo.root]);
const item = (f: BoardFile, id: string): BoardItem | undefined => f.boards.flatMap((b) => b.items).find((i) => i.id === id);
const boardOf = (f: BoardFile, id: string): string | undefined => f.boards.find((b) => b.items.some((i) => i.id === id))?.id;
const boardWrites = (): number => (writeAtomic as jest.Mock).mock.calls.filter(([p]) => p === repo.file).length;

function opsFile(ops: unknown[], name = 'ops.json'): string {
  const file = path.join(repo.root, name);
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, ops }, null, 2));
  return file;
}
function parsed(ops: unknown[]): BoardApplyOp[] {
  const r = parseBoardApplyOps(JSON.stringify({ schemaVersion: 1, ops }));
  if (typeof r === 'string') throw new Error(r);
  return r;
}

/** add with ref, add depending on @ref, set, link to @ref, move, remove, groups, create: every kind of the issue in one file. */
const MIXED = [
  { op: 'add', ref: 'api', title: 'Login API', kind: 'task', board: 'main', tags: 'auth' },
  { op: 'add', ref: 'page', title: 'Login page', kind: 'feature', board: 'main', depends: '@api', parent: 'b1' },
  { op: 'set', id: '@api', status: 'in-progress', 'add-tag': ['backend'], owner: 'K' },
  { op: 'set', id: 'b5', addDepends: '@page' },
  { op: 'link', id: '@api', target: 'app.api' },
  { op: 'unlink', id: 'b2', target: 'u-api' },
  { op: 'move', id: 'b5', board: 'other' },
  { op: 'remove', id: 'b4' },
  { op: 'create', board: 'phase-9', name: 'Phase 9' },
  { op: 'group-add', name: 'QA', board: 'main' },
];

describe('parseBoardApplyOps', () => {
  it.each([
    [{ schemaVersion: 2, ops: [] }, 'schemaVersion must be 1'],
    [{ schemaVersion: 1, ops: [{ op: 'ad', title: 'x', kind: 'task' }] }, "ops[0]: unknown op 'ad', did you mean 'add'?"],
    [{ schemaVersion: 1, ops: [{ op: 'set', id: 'b1', stauts: 'done' }] }, "ops[0]: unknown key 'stauts' for set, did you mean 'status'?"],
    [{ schemaVersion: 1, ops: [{ op: 'add', title: 'x' }] }, "ops[0]: 'kind' is required for add"],
    [{ schemaVersion: 1, ops: [{ op: 'remove', id: 'b1', yes: true }] }, "ops[0]: 'yes' is an option of board apply itself"],
    [{ schemaVersion: 1, ops: [{ op: 'set', id: 'b1', status: 'done' }, { op: 'set', id: '@x', status: 'done' }] }, `ops[1]: '@x' names no earlier add with "ref": "x"`],
    [{ schemaVersion: 1, ops: [{ op: 'set', id: '@prev', status: 'done' }] }, "ops[0]: '@prev' names the item of the add before it"],
    [{ schemaVersion: 1, ops: [{ op: 'add', ref: 'a', title: 'x', kind: 'task' }, { op: 'add', ref: 'a', title: 'y', kind: 'task' }] }, "ops[1]: ref 'a' is used by an earlier add"],
    [{ schemaVersion: 1, ops: [{ op: 'set', id: 'b1' }] }, 'ops[0]: set needs at least one field'],
    [{ schemaVersion: 1, extra: 1, ops: [] }, "unknown key 'extra'"],
  ])('%j is refused: %s', (file, message) => {
    const r = parseBoardApplyOps(JSON.stringify(file));
    expect(typeof r).toBe('string');
    expect(r).toContain(message);
  });

  it('kebab-case keys become the camelCase option keys; a list key takes one string; a description may have several lines', () => {
    const [op] = parsed([{ op: 'set', id: 'b1', 'append-description': 'line 1\nline 2', 'add-tag': 'x' }]);
    expect(op.fields).toEqual({ id: 'b1', appendDescription: 'line 1\nline 2', addTag: ['x'] });
    expect(op.label).toBe('set b1');
  });
});

describe('board apply: one dry run, then --yes', () => {
  it('a mixed batch: the dry run builds exactly the file --yes writes; @ref names the minted ids', async () => {
    const dry = applyBoardOps(repo.root, parsed(MIXED), false);
    if ('error' in dry) throw new Error(dry.error + dry.reasons.join('\n'));
    expect(dry).toMatchObject({ changed: true, written: false });
    expect(boardWrites()).toBe(0);

    const r = await run('apply', opsFile(MIXED), '--yes');
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('10 ops: 10 to apply, 0 already done');
    expect(r.stdout).toContain('ops[0] add task "Login API" (ref api):');
    expect(r.stdout).toContain('written: ');
    expect(repo.text()).toBe(serializeBoard((dry.result as { file: BoardFile }).file));
    const after = repo.data();

    expect(item(after, 'b7')).toMatchObject({ title: 'Login API', status: 'in-progress', owner: 'K', tags: ['auth', 'backend'], links: ['u-api'] });
    expect(item(after, 'b8')).toMatchObject({ title: 'Login page', parent: 'b1', dependsOn: ['b7'] });
    expect(item(after, 'b5')!.dependsOn).toEqual(['b8']);
    expect(item(after, 'b2')!.links).toEqual([]);
    expect(boardOf(after, 'b5')).toBe('other');
    expect(item(after, 'b4')).toBeUndefined();
    expect(after.boards.find((b) => b.id === 'phase-9')).toMatchObject({ name: 'Phase 9', items: [] });
    expect(after.boards[0].groups!.map((g) => g.name)).toContain('QA');
    expect(item(after, 'b7')!.updated).toBe(todayIso());
  });

  it('the text dry run lists every op and writes nothing; --json lists the minted ids with their ref', async () => {
    const bytes = repo.text();
    const r = await run('apply', opsFile(MIXED));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('ops[7] remove b4:');
    expect(r.stdout).toContain('dry run: nothing written. Add --yes to apply.');
    const j = JSON.parse((await run('batch', opsFile(MIXED), '--json')).stdout);   // the alias
    expect(j).toMatchObject({ ok: true, command: 'board apply', dryRun: true, written: false, minted: [{ index: 0, id: 'b7', ref: 'api' }, { index: 1, id: 'b8', ref: 'page' }] });
    expect(repo.text()).toBe(bytes);
    expect(boardWrites()).toBe(0);
  });

  it('--yes writes board.json ONCE for the whole batch (the guarded atomic writer)', async () => {
    expect((await run('apply', opsFile(MIXED), '--yes')).code).toBe(0);
    expect(boardWrites()).toBe(1);
  });

  it('@prev is the item of the add just before', async () => {
    const r = await run('apply', opsFile([
      { op: 'add', title: 'One', kind: 'task', board: 'main' },
      { op: 'add', title: 'Two', kind: 'task', board: 'main', depends: '@prev' },
    ]), '--yes');
    expect(r.code).toBe(0);
    expect(item(repo.data(), 'b8')!.dependsOn).toEqual(['b7']);
  });
});

describe('all or nothing', () => {
  it.each([
    [{ op: 'set', id: 'b99', status: 'done' }, "ops[3]: no item 'b99'"],
    [{ op: 'set', id: 'b1', status: 'bogus' }, "ops[3]: --status 'bogus'"],
    [{ op: 'link', id: 'b1', target: 'nothing-like-this' }, "ops[3]: no element matches 'nothing-like-this'"],
    [{ op: 'remove', id: 'b1' }, "ops[3]: cannot remove 'b1'"],
    [{ op: 'move', id: 'b1', board: 'nope' }, "ops[3]: no board 'nope'"],
    [{ op: 'set', id: '@api', depends: '@api' }, 'ops[3]: this would create a cycle'],
  ])('a bad op %j refuses the batch as ops[i] and writes nothing', async (bad, message) => {
    const bytes = repo.text();
    const ops = [MIXED[0], MIXED[2], MIXED[6], bad, MIXED[8]];
    for (const extra of [[], ['--yes']]) {
      const r = await run('apply', opsFile(ops), ...extra);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain(message);
      expect(r.stdout).toBe('');
    }
    expect(repo.text()).toBe(bytes);
    expect(boardWrites()).toBe(0);
  });

  it('a bad file is refused before the board is read', async () => {
    const file = path.join(repo.root, 'bad.json');
    fs.writeFileSync(file, '{ not json');
    const r = await run('apply', file, '--yes');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('is not valid JSON');
    const missing = await run('apply', path.join(repo.root, 'none.json'));
    expect(missing.stderr).toContain('cannot read the ops file');
  });
});

describe('idempotent re-run', () => {
  it('a second --yes of the same file skips every op and writes nothing', async () => {
    const file = opsFile([...MIXED, { op: 'archive', board: 'phase-9' }, { op: 'rename', board: 'main', name: 'Main board' }]);
    expect((await run('apply', file, '--yes')).code).toBe(0);
    const bytes = repo.text();
    (writeAtomic as jest.Mock).mockClear();
    const again = await run('apply', file, '--yes');
    expect(again.stderr).toBe('');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('12 ops: 0 to apply, 12 already done');
    expect(again.stdout).toContain(`ops[0] add task "Login API" (ref api): already done, skipped (board 'main' already has b7 "Login API" (task))`);
    expect(again.stdout).toContain('ops[7] remove b4: already done, skipped');
    expect(again.stdout).toContain('nothing to change');
    expect(repo.text()).toBe(bytes);
    expect(boardWrites()).toBe(0);
  });

  it('a file half applied by hand: the done ops are skipped, the rest applied, and @ref finds the item added before', async () => {
    expect((await run('add', '--title', 'Login API', '--kind', 'task', '--board', 'main', '--tags', 'auth', '--yes')).code).toBe(0);
    const r = await run('apply', opsFile(MIXED.slice(0, 3)), '--yes');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('3 ops: 2 to apply, 1 already done');
    expect(item(repo.data(), 'b8')!.dependsOn).toEqual(['b7']);
    expect(item(repo.data(), 'b7')!.status).toBe('in-progress');
  });
});

describe('a big board (a copy of C4MP\'s own board.json)', () => {
  const REAL = path.join(__dirname, '..', '..', '.c4mp', 'projects', 'c4mp', 'board', 'board.json');
  const haveReal = fs.existsSync(REAL);
  (haveReal ? it : it.skip)('the batch gives the same file as the same changes as single commands, in less time', async () => {
    const big = readJson<BoardFile>(REAL);
    const board = big.boards.find((b) => !b.archived)!.id;
    const N = 8;
    const ops: unknown[] = [];
    const singles: string[][] = [];
    const first = Math.max(...big.boards.flatMap((b) => b.items).map((i) => Number(/^b(\d+)$/.exec(i.id)?.[1] ?? 0))) + 1;
    for (let k = 0; k < N; k++) {
      ops.push({ op: 'add', ref: `n${k}`, title: `Batch item ${k}`, kind: 'task', board, ...(k > 0 ? { depends: `@n${k - 1}` } : {}) });
      singles.push(['add', '--title', `Batch item ${k}`, '--kind', 'task', '--board', board, ...(k > 0 ? ['--depends', `b${first + k - 1}`] : [])]);
    }
    for (let k = 0; k < N; k++) {
      ops.push({ op: 'set', id: `@n${k}`, status: 'in-progress', addTag: ['batch'] });
      singles.push(['set', `b${first + k}`, '--status', 'in-progress', '--add-tag', 'batch']);
    }
    ops.push({ op: 'link', id: '@n0', target: 'u-api' });
    singles.push(['link', `b${first}`, 'u-api']);

    const batchRepo = makeBoardRepo('c4mp-b442-big-a-', big);
    const singleRepo = makeBoardRepo('c4mp-b442-big-b-', big);
    const file = path.join(batchRepo.root, 'ops.json');
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, ops }));
    let t = Date.now();
    const r = await runBoardCli(['apply', file, '--repo', batchRepo.root, '--yes']);
    const batchMs = Date.now() - t;
    expect(r.stderr).toBe('');
    t = Date.now();
    for (const args of singles) {
      const s = await runBoardCli([...args, '--repo', singleRepo.root, '--yes']);
      expect(s.stderr).toBe('');
    }
    const singleMs = Date.now() - t;
    expect(batchRepo.text()).toBe(singleRepo.text());
    // b442 timing (printed for the report): one read, one write vs one per command
    console.info(`b442 big board (${big.boards.flatMap((b) => b.items).length} items, ${ops.length} ops): board apply ${batchMs} ms, single commands ${singleMs} ms`);
    expect(batchMs).toBeLessThan(singleMs);
  }, 120000);
});
