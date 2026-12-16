import * as fs from 'fs';
import * as path from 'path';
import { runBoardCli, makeBoardRepo } from './helpers/boardHarness';
import { tmpDir, readJson } from './helpers/tmp';
import { boardFileFor } from '../src/board/load';
import { requireProject } from '../src/outputs';
import type { BoardFile } from '../src/types';

// b1165: "start a board here" is one step: `board init` (alias of `board create`) makes .c4mp/ and the board, says
// what it made and what to run next; the no-board messages point to it.

/** A tmp repo with only a `.git` marker: no .c4mp/ yet. */
function bareRepo(): string {
  const root = tmpDir('c4mp-b1165-');
  fs.mkdirSync(path.join(root, '.git'));
  return root;
}

describe('board init (alias of board create)', () => {
  it('dry run: says it makes .c4mp/, writes nothing, no next steps', async () => {
    const root = bareRepo();
    const r = await runBoardCli(['init', 'shop', '--name', 'Shop', '--repo', root]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("create board 'shop' (Shop)");
    expect(r.stdout).toContain('no .c4mp/ folder in this repo yet: --yes makes it');
    expect(r.stdout).toContain('dry run: nothing written');
    expect(r.stdout).not.toContain('next:');
    expect(fs.existsSync(path.join(root, '.c4mp'))).toBe(false);
  });

  it('--yes: one step makes .c4mp/ and the board, prints the file and the next commands', async () => {
    const root = bareRepo();
    const r = await runBoardCli(['init', 'shop', '--name', 'Shop', '--repo', root, '--yes']);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toContain('written: .c4mp/projects/');
    expect(r.stdout).toContain('next:');
    expect(r.stdout).toContain(`c4mp board add --board shop --title "<title>" --kind task --repo ${root} --yes`);
    expect(r.stdout).toContain(`c4mp board list --board shop --repo ${root}`);
    expect(readJson<BoardFile>(boardFileFor(requireProject(root))).boards).toEqual([{ id: 'shop', name: 'Shop', items: [] }]);
  });

  it('--json stays one object (no next lines)', async () => {
    const root = bareRepo();
    const r = await runBoardCli(['create', 'shop', '--repo', root, '--yes', '--json']);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, command: 'board create', written: true });
  });

  it('a refused init (the id exists) prints no next steps', async () => {
    const repo = makeBoardRepo('c4mp-b1165-');
    const r = await runBoardCli(['init', 'main', '--repo', repo.root, '--yes']);
    expect(r.code).toBe(1);
    expect(r.stdout).not.toContain('next:');
  });

  it('help names the alias', () => {
    const { Command } = require('commander') as typeof import('commander');
    const { registerBoardCommands } = require('../src/cli/board') as typeof import('../src/cli/board');
    const program = new Command();
    registerBoardCommands(program);
    const create = program.commands.find((c) => c.name() === 'board')!.commands.find((c) => c.name() === 'create')!;
    expect(create.aliases()).toEqual(['init']);
  });
});

describe('the no-board messages point to board create', () => {
  it('board list / show in a repo with no board file', async () => {
    const root = bareRepo();
    for (const args of [['list'], ['show', 'b1']]) {
      const r = await runBoardCli([...args, '--repo', root]);
      expect(r.stdout).toContain('c4mp board create <id> --name "<name>" --repo R --yes starts one');
    }
    expect(fs.existsSync(path.join(root, '.c4mp'))).toBe(false);
  });

  it('a group command with no open board', async () => {
    const repo = makeBoardRepo('c4mp-b1165-', { schemaVersion: 1, boards: [] });
    const r = await runBoardCli(['group', 'add', 'QA', '--repo', repo.root]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('the file has no open board (c4mp board create <id> starts one)');
  });
});
