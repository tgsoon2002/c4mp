import * as fs from 'fs';
import * as path from 'path';
import { runBoardCli, makeBoardRepo } from './helpers/boardHarness';
import type { BoardRepo } from './helpers/boardHarness';
import { boardItem } from './helpers/boardItems';
import { itemIdByTitle, refsOfList, substituteRefs, resolveRef } from '../src/board/refs';
import type { BoardFile, BoardItem } from '../src/types';

// b1162: board add (single and --from-file) names items made in the same call (@x, @prev) or by title (title:<text>).

const item = (id: string, title: string, over: Partial<BoardItem> = {}): BoardItem => boardItem(id, { title, ...over });

/** "Login API" once, "Write tests" twice (two boards), "Login page" once. */
const BOARD: BoardFile = {
  schemaVersion: 1,
  boards: [
    { id: 'main', name: 'Main', items: [item('b1', 'Login API', { kind: 'feature' }), item('b2', 'Write tests'), item('b3', 'Login page')] },
    { id: 'other', name: 'Other', items: [item('b4', 'write tests ')] },
  ],
};

describe('board/refs.ts (the one resolver)', () => {
  it('reads and replaces @names in a comma list', () => {
    expect(refsOfList('@api, b3,@prev')).toEqual(['api', 'prev']);
    const refs = new Map([['api', 'b9']]);
    expect(substituteRefs('@api, b3,@prev', (n) => resolveRef(n, refs, 'b10')!)).toBe('b9,b3,b10');
    expect(resolveRef('prev', refs, undefined)).toBeUndefined();
  });
  it('title match: exactly one (trimmed, any case), else refused with the candidates', () => {
    expect(itemIdByTitle(BOARD, ' login api ')).toEqual({ id: 'b1' });
    expect(itemIdByTitle(BOARD, 'Write tests')).toEqual({
      error: "'title:Write tests' matches 2 items; use the id",
      candidates: ['b2  main  Write tests', 'b4  other  write tests '],
    });
    expect(itemIdByTitle(BOARD, 'Login')).toEqual({
      error: "'title:Login' matches no item; titles that contain it:",
      candidates: ['b1  main  Login API', 'b3  main  Login page'],
    });
  });
});

describe('board add with refs', () => {
  let repo: BoardRepo;
  beforeEach(() => { repo = makeBoardRepo('c4mp-b1162-', BOARD); });
  const run = (...args: string[]) => runBoardCli([...args, '--repo', repo.root]);
  const get = (id: string): BoardItem | undefined => repo.data().boards.flatMap((b) => b.items).find((i) => i.id === id);
  const itemsFile = (items: unknown[]): string => {
    const file = path.join(repo.root, 'items.json');
    fs.writeFileSync(file, JSON.stringify({ items }));
    return file;
  };

  it('--from-file: "@x" (also forward) and "@prev" in parent and dependsOn, title: for an existing item; dry run = --yes', async () => {
    const file = itemsFile([
      { ref: 'f', title: 'Export', kind: 'feature' },
      { title: 'Writer', kind: 'task', parent: '@prev', dependsOn: ['@fmt', 'title:Login API'] },
      { ref: 'fmt', title: 'Format', kind: 'task', parent: '@f' },
      { title: 'Tests', kind: 'task', parent: '@f', dependsOn: ['@prev', 'b3'] },
    ]);
    const dry = await run('add', '--from-file', file, '--board', 'main', '--json');
    const wet = await run('add', '--from-file', file, '--board', 'main', '--json', '--yes');
    expect(wet.code).toBe(0);
    expect(JSON.parse(wet.stdout).changes).toEqual(JSON.parse(dry.stdout).changes);
    expect(JSON.parse(wet.stdout).minted.map((m: { id: string }) => m.id)).toEqual(['b5', 'b6', 'b7', 'b8']);
    expect([get('b6')?.parent, get('b6')?.dependsOn]).toEqual(['b5', ['b7', 'b1']]);
    expect(get('b7')?.parent).toBe('b5');
    expect([get('b8')?.parent, get('b8')?.dependsOn]).toEqual(['b5', ['b7', 'b3']]);
  });

  it('--from-file refuses @prev on the first item, an unknown @name and an ambiguous title, nothing written', async () => {
    const before = repo.text();
    const file = itemsFile([
      { title: 'A', kind: 'task', dependsOn: ['@prev'] },
      { title: 'B', kind: 'task', parent: '@nope' },
      { title: 'C', kind: 'task', dependsOn: ['title:Write tests'] },
    ]);
    const r = await run('add', '--from-file', file, '--board', 'main', '--json', '--yes');
    expect(r.code).toBe(1);
    const reasons = JSON.parse(r.stdout).error.reasons.join('\n');
    expect(reasons).toContain("items[0]: dependsOn '@prev': no item comes before this one in the file");
    expect(reasons).toContain(`items[1]: parent '@nope' matches no "ref" in the file`);
    expect(reasons).toContain("items[2]: dependsOn 'title:Write tests' matches 2 items; use the id b2  main  Write tests; b4  other  write tests");
    expect(repo.text()).toBe(before);
  });

  it('single add: --depends @prev (or @x) is refused and points to --from-file / board apply', async () => {
    const before = repo.text();
    const r = await run('add', '--title', 'X', '--kind', 'task', '--board', 'main', '--depends', 'b1,@prev', '--yes');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("--depends '@prev': a single board add makes one item, so there is no item made before it in the same call");
    expect(r.stderr).toContain('board add --from-file items.json');
    expect(r.stderr).toContain('board apply ops.json');
    const p = await run('add', '--title', 'X', '--kind', 'task', '--board', 'main', '--parent', '@api', '--json');
    expect(JSON.parse(p.stdout).error.message).toContain(`--parent '@api': a single board add makes one item, so there is no item with "ref": "api"`);
    expect(repo.text()).toBe(before);
  });

  it('single add: title:<text> when exactly one item has that title; ambiguous or none is refused listing the candidates', async () => {
    const ok = await run('add', '--title', 'Page tests', '--kind', 'task', '--board', 'main', '--depends', 'title:login page, b2', '--parent', 'title:Login API', '--yes');
    expect(ok.code).toBe(0);
    expect([get('b5')?.parent, get('b5')?.dependsOn]).toEqual(['b1', ['b3', 'b2']]);

    const before = repo.text();
    const two = await run('add', '--title', 'Y', '--kind', 'task', '--board', 'main', '--depends', 'title:Write tests', '--yes');
    expect(two.code).toBe(1);
    expect(two.stderr).toContain("--depends 'title:Write tests' matches 2 items; use the id");
    expect(two.stderr).toContain('b2  main  Write tests');
    expect(two.stderr).toContain('b4  other  write tests');
    const none = await run('add', '--title', 'Y', '--kind', 'task', '--board', 'main', '--depends', 'title:Logout', '--yes');
    expect(none.code).toBe(1);
    expect(none.stderr).toContain("--depends 'title:Logout' matches no item");
    expect(repo.text()).toBe(before);
  });

  it('board apply: add takes title:<text> too (the same rule), next to @refs', async () => {
    const file = path.join(repo.root, 'ops.json');
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, ops: [
      { op: 'add', ref: 'api2', title: 'Login API v2', kind: 'task', board: 'main', depends: 'title:Login API' },
      { op: 'add', title: 'Use v2', kind: 'task', board: 'main', depends: '@prev,title:Login API v2' },
    ] }));
    const r = await run('apply', file, '--yes');
    expect(r.code).toBe(0);
    expect(get('b5')?.dependsOn).toEqual(['b1']);
    expect(get('b6')?.dependsOn).toEqual(['b5']);
  });
});
