import * as fs from 'fs';
import * as path from 'path';
import { runBoardCli, makeBoardRepo } from './helpers/boardHarness';
import { tmpDir, makeTree, readJson } from './helpers/tmp';
import { git, gitCommit, gitInit } from './helpers/gitRepo';
import { boardFileFor } from '../src/board/load';
import { requireProject } from '../src/outputs';
import type { BoardFile } from '../src/types';

// b1166: --commit [message] on the board write commands: after the --yes write, only the board file is committed
// (other changes stay as they were), with the given or a generated message; refused without --yes; a failed commit
// keeps the write, warns and exits 1.

/** A real git repo with one commit (README, other.txt) and an empty board `main` written but not committed. */
async function repoWithBoard(): Promise<{ root: string; rel: string; file: string }> {
  const root = gitInit(tmpDir('c4mp-b1166-'));
  makeTree(root, { 'README.md': '# r\n', 'other.txt': 'one\n' });
  gitCommit(root, 'init');
  expect((await runBoardCli(['create', 'main', '--repo', root, '--yes'])).code).toBe(0);
  const file = boardFileFor(requireProject(root));
  return { root, file, rel: path.relative(root, file) };
}

const subject = (root: string): string => git(root, ['log', '-1', '--format=%s']);
const filesOfHead = (root: string): string[] => git(root, ['show', '--name-only', '--format=', 'HEAD']).split('\n').filter(Boolean);
const commitCount = (root: string): number => Number(git(root, ['rev-list', '--count', 'HEAD']));

describe('board write --commit', () => {
  it('commits only the board file; an unrelated modified, staged and untracked file stay as they were', async () => {
    const { root, rel } = await repoWithBoard();
    fs.writeFileSync(path.join(root, 'other.txt'), 'two\n');         // modified, not staged
    makeTree(root, { 'staged.txt': 'staged\n', 'new.txt': 'new\n' });
    git(root, ['add', 'staged.txt']);                                  // staged by the user
    const r = await runBoardCli(['add', '--title', 'Fix header', '--kind', 'bug', '--board', 'main', '--repo', root, '--yes', '--commit']);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toMatch(/committed: [0-9a-f]{7} c4mp board add "Fix header" \(new b1\)/);
    expect(filesOfHead(root)).toEqual([rel]);
    expect(subject(root)).toBe('c4mp board add "Fix header" (new b1)');
    expect(git(root, ['diff', '--cached', '--name-only'])).toBe('staged.txt');
    expect(git(root, ['diff', '--name-only'])).toBe('other.txt');
    expect(git(root, ['status', '--porcelain', '--', 'new.txt'])).toBe('?? new.txt');
  });

  it('uses the given message; generated ones name the command and the ids', async () => {
    const { root } = await repoWithBoard();
    expect((await runBoardCli(['create', 'phase-2', '--name', 'Phase 2', '--repo', root, '--yes', '--commit', 'Start phase 2'])).code).toBe(0);
    expect(subject(root)).toBe('Start phase 2');
    expect((await runBoardCli(['add', '--title', 'A', '--kind', 'task', '--board', 'main', '--repo', root, '--yes', '--commit'])).code).toBe(0);
    expect((await runBoardCli(['set', 'b1', '--status', 'done', '--repo', root, '--yes', '--commit'])).code).toBe(0);
    expect(subject(root)).toBe('c4mp board set b1');
    expect((await runBoardCli(['move', 'b1', '--board', 'phase-2', '--repo', root, '--yes', '--commit'])).code).toBe(0);
    expect(subject(root)).toBe('c4mp board move b1 to phase-2');
    expect((await runBoardCli(['archive', 'phase-2', '--repo', root, '--yes', '--commit'])).code).toBe(0);
    expect(subject(root)).toBe('c4mp board archive phase-2');
  });

  it('--json adds a commit key; board apply and --from-file commit too, with the new ids', async () => {
    const { root, rel } = await repoWithBoard();
    const j = await runBoardCli(['add', '--title', 'A', '--kind', 'task', '--board', 'main', '--repo', root, '--yes', '--json', '--commit']);
    expect(j.code).toBe(0);
    const obj = JSON.parse(j.stdout);
    expect(obj).toMatchObject({ ok: true, written: true, commit: { committed: true, message: 'c4mp board add "A" (new b1)' } });
    expect(obj.commit.sha).toBe(git(root, ['rev-parse', 'HEAD']));

    const ops = path.join(root, 'ops.json');
    fs.writeFileSync(ops, JSON.stringify({ schemaVersion: 1, ops: [
      { op: 'add', ref: 'x', title: 'B', kind: 'task', board: 'main' },
      { op: 'set', id: 'b1', status: 'done' },
    ] }));
    const a = await runBoardCli(['apply', ops, '--repo', root, '--yes', '--commit']);
    expect(a.code).toBe(0);
    expect(subject(root)).toBe('c4mp board apply ops.json: 2 ops (new b2)');
    expect(filesOfHead(root)).toEqual([rel]);

    const items = path.join(root, 'items.json');
    fs.writeFileSync(items, JSON.stringify({ items: [{ title: 'C', kind: 'task' }, { title: 'D', kind: 'task' }] }));
    expect((await runBoardCli(['add', '--from-file', items, '--board', 'main', '--repo', root, '--yes', '--commit'])).code).toBe(0);
    expect(subject(root)).toBe('c4mp board add items.json (new b3, b4)');
    expect(git(root, ['status', '--porcelain', '--', 'ops.json', 'items.json'])).toBe('?? items.json\n?? ops.json');
  });

  it('board quick-add --commit: only the board file is committed, message names the file and the new ids', async () => {
    const { root, rel } = await repoWithBoard();
    fs.writeFileSync(path.join(root, 'other.txt'), 'two\n');
    const lines = path.join(root, 'items.txt');
    fs.writeFileSync(lines, 'Login API | K | high\n  Token refresh\nLogin page | | | @prev\n');
    const n = commitCount(root);
    const r = await runBoardCli(['quick-add', lines, '--board', 'main', '--repo', root, '--yes', '--commit']);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toMatch(/committed: [0-9a-f]{7} c4mp board quick-add items\.txt \(new b1, b2, b3\)/);
    expect(commitCount(root)).toBe(n + 1);
    expect(filesOfHead(root)).toEqual([rel]);
    expect(subject(root)).toBe('c4mp board quick-add items.txt (new b1, b2, b3)');
    expect(git(root, ['diff', '--name-only'])).toBe('other.txt');
    expect(git(root, ['status', '--porcelain', '--', 'items.txt'])).toBe('?? items.txt');

    fs.writeFileSync(lines, 'Login API | K | high\nSession store\n');   // line 1 is there already: one new item
    const j = await runBoardCli(['quick-add', lines, '--board', 'main', '--repo', root, '--yes', '--json', '--commit', 'Add the session store']);
    expect(j.code).toBe(0);
    expect(JSON.parse(j.stdout)).toMatchObject({ ok: true, written: true, commit: { committed: true, message: 'Add the session store' } });
    expect(subject(root)).toBe('Add the session store');
    expect(filesOfHead(root)).toEqual([rel]);
  });

  it.each([
    [['add', '--title', 'A', '--kind', 'task', '--board', 'main']],
    [['set', 'b1', '--status', 'done']],
    [['create', 'x']],
    [['remove', 'b1']],
    [['apply', 'ops.json']],
    [['add', '--from-file', 'items.json']],
    [['quick-add', 'items.txt']],
  ])('%j --commit without --yes is refused: exit 1, nothing written, no commit', async (args) => {
    const { root, file } = await repoWithBoard();
    const before = fs.readFileSync(file, 'utf8');
    const n = commitCount(root);
    const r = await runBoardCli([...args, '--repo', root, '--commit']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('--commit needs --yes');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(commitCount(root)).toBe(n);
  });

  it('nothing changed: a note, exit 0, no commit', async () => {
    const { root } = await repoWithBoard();
    gitCommit(root, 'board', { files: ['.c4mp'] });
    const n = commitCount(root);
    const r = await runBoardCli(['archive', 'main', '--repo', root, '--yes', '--commit']);
    expect(r.code).toBe(0);
    const again = await runBoardCli(['archive', 'main', '--repo', root, '--yes', '--commit']);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('nothing to commit');
    expect(commitCount(root)).toBe(n + 1);
  });

  it('not a git repo: the write stays, a warning, exit 1', async () => {
    const repo = makeBoardRepo('c4mp-b1166-nogit-');   // an empty .git folder marker: not a work tree
    const r = await runBoardCli(['set', 'b5', '--status', 'done', '--repo', repo.root, '--yes', '--commit']);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('updated b5');
    expect(r.stderr).toContain('warning: the board change is written but NOT committed: not a git work tree');
    expect(repo.data().boards[0].items.find((i) => i.id === 'b5')!.status).toBe('done');
    const j = await runBoardCli(['remove', 'b4', '--repo', repo.root, '--yes', '--commit', '--json']);
    expect(j.code).toBe(1);
    expect(JSON.parse(j.stdout)).toMatchObject({ ok: true, written: true, commit: { committed: false } });
  });

  it('git hooks run: a pre-commit hook that refuses keeps the write, unstages the file, warns, exit 1', async () => {
    const { root, rel } = await repoWithBoard();
    const hooks = tmpDir('c4mp-b1166-hooks-');
    fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho "no commits today" >&2\nexit 1\n', { mode: 0o755 });
    git(root, ['config', 'core.hooksPath', hooks]);
    const n = commitCount(root);
    const r = await runBoardCli(['add', '--title', 'A', '--kind', 'task', '--board', 'main', '--repo', root, '--yes', '--commit']);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('git commit failed: no commits today');
    expect(commitCount(root)).toBe(n);
    expect(readJson<BoardFile>(path.join(root, rel)).boards[0].items.map((i) => i.id)).toEqual(['b1']);
    expect(git(root, ['diff', '--cached', '--name-only'])).toBe('');
  });

  it('a fresh repo with no commit yet: board init --commit makes the first commit', async () => {
    const root = gitInit(tmpDir('c4mp-b1166-fresh-'));
    makeTree(root, { 'other.txt': 'x\n' });
    const r = await runBoardCli(['init', 'shop', '--name', 'Shop', '--repo', root, '--yes', '--commit']);
    expect(r.code).toBe(0);
    expect(subject(root)).toBe('c4mp board create shop');
    expect(filesOfHead(root)).toEqual([path.relative(root, boardFileFor(requireProject(root)))]);
    expect(git(root, ['status', '--porcelain', '--', 'other.txt'])).toBe('?? other.txt');
  });

  it('help of every board write command lists --commit', () => {
    const { Command } = require('commander') as typeof import('commander');
    const { registerBoardCommands } = require('../src/cli/board') as typeof import('../src/cli/board');
    const program = new Command();
    registerBoardCommands(program);
    const board = program.commands.find((c) => c.name() === 'board')!;
    const sub = (name: string) => board.commands.find((c) => c.name() === name)!;
    const writes = ['add', 'set', 'link', 'unlink', 'remove', 'move', 'create', 'rename', 'renumber', 'archive', 'unarchive', 'delete', 'apply', 'quick-add'].map(sub);
    writes.push(sub('docs').commands.find((c) => c.name() === 'rename')!);
    for (const g of ['add', 'remove', 'order']) writes.push(sub('group').commands.find((c) => c.name() === g)!);
    for (const c of writes) expect(c.helpInformation()).toContain('--commit [message]');
    for (const r of ['list', 'show', 'tree', 'for']) expect(sub(r).helpInformation()).not.toContain('--commit');
  });
});
