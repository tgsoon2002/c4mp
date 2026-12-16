import * as fs from 'fs';
import * as path from 'path';
import { runBoardCli, makeBoardRepo } from './helpers/boardHarness';
import type { BoardRepo } from './helpers/boardHarness';
import { boardItem } from './helpers/boardItems';
import { makeTree } from './helpers/tmp';
import { renameDocPaths, renamedDocPath, isOpError } from '../src/board/ops';
import type { OpError, OpOk } from '../src/board/ops';
import type { BoardFile, BoardItem } from '../src/types';

// b446: `c4mp board docs rename <old> <new>` (and op docs-rename of board apply), in-process on tmp repos.

const TODAY = '2026-12-08';
const item = (id: string, docs: BoardItem['docs']): BoardItem => boardItem(id, docs ? { docs } : {});

/** Docs on two boards (one archived): a file, a folder with files under it, a look-alike sibling (docs/ab.md), a url. */
const BOARD: BoardFile = {
  schemaVersion: 1,
  boards: [
    { id: 'main', name: 'Main', items: [
      item('b1', [{ path: 'docs/a.md' }, { label: 'Spec', path: 'docs/a/spec.md' }]),
      item('b2', [{ path: 'docs/ab.md' }, { url: 'https://example.com/docs/a' }]),
      item('b3', [{ path: 'docs/a/deep/x.md' }, { path: 'docs/b/spec.md' }, { path: 'docs/a/spec.md' }]),
      item('b4', undefined),
    ] },
    { id: 'old', name: 'Old', archived: true, items: [item('b5', [{ path: 'docs/a' }])] },
  ],
};
const docsOf = (f: BoardFile, id: string): unknown => f.boards.flatMap((b) => b.items).find((i) => i.id === id)?.docs;

describe('renamedDocPath / renameDocPaths (pure)', () => {
  it('is path-segment aware', () => {
    expect(renamedDocPath('docs/a', 'docs/a', 'docs/b')).toBe('docs/b');
    expect(renamedDocPath('docs/a/x.md', 'docs/a', 'docs/b')).toBe('docs/b/x.md');
    expect(renamedDocPath('docs/ab.md', 'docs/a', 'docs/b')).toBeUndefined();
    expect(renamedDocPath('docs/a.md', 'docs/a', 'docs/b')).toBeUndefined();
    expect(renamedDocPath('x/docs/a/y.md', 'docs/a', 'docs/b')).toBeUndefined();
  });

  it('a file rename touches only that path', () => {
    const r = renameDocPaths(BOARD, 'docs/a.md', 'docs/alpha.md', { today: TODAY }) as OpOk;
    expect(isOpError(r)).toBe(false);
    expect(docsOf(r.file, 'b1')).toEqual([{ path: 'docs/alpha.md' }, { label: 'Spec', path: 'docs/a/spec.md' }]);
    expect(docsOf(r.file, 'b2')).toEqual(docsOf(BOARD, 'b2'));
    expect(r.lines).toEqual([
      "rename docs path 'docs/a.md' -> 'docs/alpha.md': 1 path in 1 item:",
      '  b1  docs/a.md -> docs/alpha.md',
      `  updated: ${TODAY} on 1 item`,
    ]);
  });

  it('a folder rename rewrites every path under it (archived boards too), not docs/ab.md or urls; a duplicate is kept once', () => {
    const r = renameDocPaths(BOARD, './docs/a/', 'docs/b', { today: TODAY }) as OpOk;
    expect(docsOf(r.file, 'b1')).toEqual([{ path: 'docs/a.md' }, { label: 'Spec', path: 'docs/b/spec.md' }]);
    expect(docsOf(r.file, 'b2')).toEqual([{ path: 'docs/ab.md' }, { url: 'https://example.com/docs/a' }]);
    expect(docsOf(r.file, 'b3')).toEqual([{ path: 'docs/b/deep/x.md' }, { path: 'docs/b/spec.md' }]);
    expect(docsOf(r.file, 'b5')).toEqual([{ path: 'docs/b' }]);
    expect(r.lines[0]).toBe("rename docs path 'docs/a' -> 'docs/b': 4 paths in 3 items:");
    expect(r.lines).toContain('  b3  docs/b/spec.md was listed already: kept once');
    const updated = r.file.boards.flatMap((b) => b.items).filter((i) => i.updated === TODAY).map((i) => i.id);
    expect(updated).toEqual(['b1', 'b3', 'b5']);
    expect(BOARD.boards[0].items[0].docs![1].path).toBe('docs/a/spec.md');   // input untouched
  });

  it('nothing matching = the same file back (a re-run is a no-op); bad paths are refused', () => {
    const none = renameDocPaths(BOARD, 'docs/zzz', 'docs/y', { today: TODAY }) as OpOk;
    expect(none.file).toBe(BOARD);
    expect(none.lines).toEqual(["no docs entry is 'docs/zzz' or under 'docs/zzz/': nothing to rename"]);
    expect((renameDocPaths(BOARD, 'docs/a', '/abs/b', { today: TODAY }) as OpError).error).toContain('<new>: path');
    expect((renameDocPaths(BOARD, '../a', 'docs/b', { today: TODAY }) as OpError).error).toContain("must not contain '..'");
    expect((renameDocPaths(BOARD, 'docs/a/', 'docs/a', { today: TODAY }) as OpError).error).toBe("<old> and <new> are the same path 'docs/a'");
  });
});

describe('c4mp board docs rename', () => {
  let repo: BoardRepo;
  beforeEach(() => { repo = makeBoardRepo('c4mp-b446-', BOARD); });
  const run = (...args: string[]) => runBoardCli([...args, '--repo', repo.root]);

  it('dry run lists each item old -> new and writes nothing; --yes writes exactly what the dry run showed', async () => {
    const before = repo.text();
    const dry = await run('docs', 'rename', 'docs/a', 'docs/b');
    expect(dry.code).toBe(0);
    expect(dry.stdout).toContain('  b1  docs/a/spec.md -> docs/b/spec.md');
    expect(dry.stdout).toContain('  b5  docs/a -> docs/b');
    expect(dry.stdout).not.toContain('docs/ab.md');
    expect(dry.stdout).toContain("note: 'docs/b' does not exist in the repo yet");
    expect(dry.stdout).toMatch(/dry run: nothing written/);
    expect(repo.text()).toBe(before);

    const dryJson = JSON.parse((await run('docs', 'rename', 'docs/a', 'docs/b', '--json')).stdout);
    const wet = JSON.parse((await run('docs', 'rename', 'docs/a', 'docs/b', '--yes', '--json')).stdout);
    expect(wet.ok).toBe(true);
    expect(wet.written).toBe(true);
    expect(wet.changes).toEqual(dryJson.changes);
    expect(docsOf(repo.data(), 'b3')).toEqual([{ path: 'docs/b/deep/x.md' }, { path: 'docs/b/spec.md' }]);
    expect(docsOf(repo.data(), 'b2')).toEqual([{ path: 'docs/ab.md' }, { url: 'https://example.com/docs/a' }]);

    const again = await run('docs', 'rename', 'docs/a', 'docs/b', '--yes');
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("no docs entry is 'docs/a' or under 'docs/a/'");
    expect(again.stdout).toContain('nothing to change');
  });

  it('no note when <new> exists on disk; a bad path is refused with exit 1', async () => {
    makeTree(repo.root, { 'docs/alpha.md': '# a\n' });
    const ok = await run('docs', 'rename', 'docs/a.md', 'docs/alpha.md');
    expect(ok.stdout).not.toContain('note:');
    const bad = await run('docs', 'rename', 'docs/a.md', '/etc/x.md');
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain('must be relative to the repo');
  });

  it('board apply takes it as op docs-rename (skipped on a re-run)', async () => {
    const file = path.join(repo.root, 'ops.json');
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, ops: [{ op: 'docs-rename', old: 'docs/a.md', new: 'docs/alpha.md' }] }));
    const r = await run('apply', file, '--yes');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('ops[0] docs-rename docs/a.md docs/alpha.md:');
    expect(docsOf(repo.data(), 'b1')).toEqual([{ path: 'docs/alpha.md' }, { label: 'Spec', path: 'docs/a/spec.md' }]);
    const again = await run('apply', file);
    expect(again.stdout).toContain('1 op: 0 to apply, 1 already done');
    expect(again.stdout).toContain('already done, skipped (no docs entry is');
  });
});
