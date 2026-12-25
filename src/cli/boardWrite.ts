/**
 * P18-PB4: `c4mp board remove|move|create|rename|renumber|archive|unarchive|delete|group add|group remove|group order` (create b220, rename b687; archive,
 * unarchive, delete b443; renumber b1321). Every write goes through Board editing
 * (src/services/boardEdit.ts, b473) and its guarded board writer (write.ts: dry run unless --yes, refuses when the file changed since it was read, atomic, the whole
 * file re-parsed after the write and rolled back on error, only `.c4mp/.../board.json`) and through the pure
 * operations of ops.ts (which refuse a result that adds a `board-*` warning). `runBoardWrite` (on runGuardedWrite, common.ts) is shared with the
 * bulk add (boardBulk.ts). Output: text on stdout, errors on stderr as `error: <code>: <message>` with at most 10
 * reason lines; `--json` = exactly one object on stdout (full reasons). Exit 0/1, never process.exit.
 */
import type { Command } from 'commander';
import { addExamples, addRepo } from '../cliHelp';
import { emitFailure, runGuardedWrite } from './common';
import { COMMIT_FLAGS, COMMIT_TEXT } from './boardCommit';
import type { Opts } from './common';
import { addBoardGroup, archiveRepoBoard, createRepoBoard, deleteRepoBoard, moveBoardItem, orderBoardGroups, removeBoardGroup, removeBoardItem, renameRepoBoard, renameRepoDocs, renumberRepoItem } from '../services/boardEdit';
import type { BoardOpOutcome } from '../services/boardEdit';

// The failure printer lives in common.ts (T5a); old imports from here keep working.
export { emitFailure };

/**
 * Run one Board editing write and print the dry run or what was written (the generic body is runGuardedWrite, common.ts).
 * `subject` (b1166): what the command named (item, board, paths), for the generated --commit message. Returns the exit code.
 */
export function runBoardWrite(opts: Opts, command: string, write: (repoRoot: string, yes: boolean) => BoardOpOutcome, subject?: string): number {
  return runGuardedWrite(opts, command, write, subject);
}

function setExit(code: number): void {
  process.exitCode = code;
}

const boardOpt = (opts: Opts): string | undefined => (typeof opts.board === 'string' ? opts.board : undefined);

/** b1165: what to run after `board create --yes` wrote a new board (text output only; --json stays one object). */
export function createNextSteps(boardId: string, repo: string): string[] {
  const r = /\s/.test(repo) ? `"${repo}"` : repo;
  return [
    'next:',
    `  c4mp board add --board ${boardId} --title "<title>" --kind task --repo ${r} --yes    add the first item`,
    `  c4mp board list --board ${boardId} --repo ${r}    show the board`,
  ];
}

/** Add `remove`, `move`, `create`, `rename`, `archive`, `unarchive`, `delete` and `group` to the `board` command. */
export function registerBoardWrite(board: Command): void {
  const yesOpt = '--yes';
  const yesText = 'write the change; without it only the change is printed';
  const jsonText = 'print one JSON object instead of text';

  const removeCmd = addRepo(board.command('remove <id>'))
    .description('Remove one item. Refused while another item depends on it or is nested under it (they are listed); nothing is removed with it. Prints the change (dry run) and writes only with --yes')
    .option(yesOpt, yesText)
    .option('--json', jsonText)
    .option(COMMIT_FLAGS, COMMIT_TEXT)
    .action((id: string, opts: Opts) => setExit(runBoardWrite(opts, 'board remove', (repo, yes) => removeBoardItem(repo, id, yes), id)));
  addExamples(removeCmd, ['c4mp board remove b7 --repo .          show the change', 'c4mp board remove b7 --repo . --yes    write it']);

  const moveCmd = addRepo(board.command('move <id>'))
    .description('Move an item to another board; ids stay. A top-level item takes everything nested under it; a nested item moves alone and each nest link that would cross boards (to its parent, to its children) becomes a dependency, the parent waiting for the child (listed in the dry run). Refused for a missing or archived board. Sets updated. Prints the change (dry run) and writes only with --yes')
    .requiredOption('--board <id>', '(required) the board to move to')
    .option(yesOpt, yesText)
    .option('--json', jsonText)
    .option(COMMIT_FLAGS, COMMIT_TEXT)
    .action((id: string, opts: Opts) => setExit(runBoardWrite(opts, 'board move', (repo, yes) => moveBoardItem(repo, id, String(opts.board), yes), `${id} to ${String(opts.board)}`)));
  addExamples(moveCmd, ['c4mp board move b3 --board backlog --repo .', 'c4mp board move b3 --board backlog --repo . --yes']);

  const createCmd = addRepo(board.command('create <board>').alias('init'))   // b220; alias init: b1165
    .description('Create an empty board with the default groups (Planned, In progress, Done). The display name is --name, else the id. Refused for an id that exists, archived too. ' +
      'In a repo with no .c4mp/ yet it also makes that folder (start a board here in one step; alias: board init). Prints the change (dry run) and writes only with --yes')
    .option('--name <text>', 'the display name (default: the id)')
    .option(yesOpt, yesText)
    .option('--json', jsonText)
    .option(COMMIT_FLAGS, COMMIT_TEXT)
    .action((boardId: string, opts: Opts) => {
      const code = runBoardWrite(opts, 'board create', (repo, yes) => createRepoBoard(repo, boardId, typeof opts.name === 'string' ? opts.name : undefined, yes), boardId);
      if (code === 0 && opts.yes === true && !opts.json) for (const l of createNextSteps(boardId, String(opts.repo))) console.log(l);
      setExit(code);
    });
  addExamples(createCmd, ['c4mp board create phase-9 --name "Phase 9: polish" --repo .', 'c4mp board create phase-9 --name "Phase 9: polish" --repo . --yes', 'c4mp board init shop --name "Shop" --yes  same command: start a board in a repo with no .c4mp/']);

  const renameCmd = addRepo(board.command('rename <board> [name]'))
    .description('Rename a board: a new display name (the second argument or --name; the id stays) and/or a new id (--id). Items keep their ids; an archived board can be renamed too. Prints the change (dry run) and writes only with --yes')
    .option('--id <new-id>', 'the new board id')
    .option('--name <text>', 'the new display name (same as the second argument)')
    .option(yesOpt, yesText)
    .option('--json', jsonText)
    .option(COMMIT_FLAGS, COMMIT_TEXT)
    .action((boardId: string, newName: string | undefined, opts: Opts) => {
      if (newName !== undefined && opts.name !== undefined) { setExit(emitFailure(opts, 'board rename', 'give the new name once: as the second argument or with --name, not both')); return; }
      const name = newName ?? (typeof opts.name === 'string' ? opts.name : undefined);
      setExit(runBoardWrite(opts, 'board rename', (repo, yes) => renameRepoBoard(repo, boardId, { id: typeof opts.id === 'string' ? opts.id : undefined, name }, yes), boardId));
    });
  addExamples(renameCmd, ['c4mp board rename polishing "Polishing" --repo .', 'c4mp board rename sprint-s12 --id sprint-s13 --repo . --yes']);

  const renumberCmd = addRepo(board.command('renumber <id> [new-id]'))   // b1321
    .description('Give an item a new id (the next free one when new-id is left out); its children (parent) and dependents (dependsOn) follow. Mentions of the old id in titles, descriptions and outcomes are listed, not changed. After a merge left two items with one id (check: board-duplicate-id), --board names the board whose copy changes. Sets updated. Prints the change (dry run) and writes only with --yes')
    .option('--board <id>', 'only for a board.json that uses the id twice: the board whose copy gets the new id (default: the later copy)')
    .option(yesOpt, yesText)
    .option('--json', jsonText)
    .option(COMMIT_FLAGS, COMMIT_TEXT)
    .action((id: string, newId: string | undefined, opts: Opts) =>
      setExit(runBoardWrite(opts, 'board renumber', (repo, yes) => renumberRepoItem(repo, id, newId, { board: boardOpt(opts) }, yes), `${id}${newId ? ' ' + newId : ''}`)));
  addExamples(renumberCmd, ['c4mp board renumber b1316 --repo .', 'c4mp board renumber b1316 b1330 --repo . --yes']);

  for (const archived of [true, false]) {   // b443
    const name = archived ? 'archive' : 'unarchive';
    const cmd = addRepo(board.command(`${name} <board>`))
      .description(archived
        ? 'Archive a board: it is hidden from board list (shown with --all) and from the page, and board add and move refuse it; its items stay. Prints the change (dry run) and writes only with --yes'
        : 'Bring an archived board back: shown again in board list and on the page. Prints the change (dry run) and writes only with --yes')
      .option(yesOpt, yesText)
      .option('--json', jsonText)
    .option(COMMIT_FLAGS, COMMIT_TEXT)
      .action((boardId: string, opts: Opts) => setExit(runBoardWrite(opts, `board ${name}`, (repo, yes) => archiveRepoBoard(repo, boardId, archived, yes), boardId)));
    addExamples(cmd, [`c4mp board ${name} phase-8 --repo .`, `c4mp board ${name} phase-8 --repo . --yes`]);
  }

  const deleteCmd = addRepo(board.command('delete <board>'))   // b443
    .description('Delete an EMPTY board (archived or not). Refused while it holds items (they are listed); to keep a finished board, archive it instead. Prints the change (dry run) and writes only with --yes')
    .option(yesOpt, yesText)
    .option('--json', jsonText)
    .option(COMMIT_FLAGS, COMMIT_TEXT)
    .action((boardId: string, opts: Opts) => setExit(runBoardWrite(opts, 'board delete', (repo, yes) => deleteRepoBoard(repo, boardId, yes), boardId)));
  addExamples(deleteCmd, ['c4mp board delete phase-8 --repo .', 'c4mp board delete phase-8 --repo . --yes']);

  const docs = board.command('docs').description('Docs entries of the board items. Run c4mp board docs <command> --help for details');   // b446
  const docsRenameCmd = addRepo(docs.command('rename <old> <new>'))
    .description('A document or folder was renamed: rewrite every item\'s docs entry with path <old> to <new>, on every board. A folder rewrites every path under it ' +
      '(path-segment aware: renaming docs/a leaves docs/ab.md). Lists each item and old -> new; a note when <new> is not on disk yet (not a refusal). Prints the change (dry run) and writes only with --yes')
    .option(yesOpt, yesText)
    .option('--json', jsonText)
    .option(COMMIT_FLAGS, COMMIT_TEXT)
    .action((oldPath: string, newPath: string, opts: Opts) => setExit(runBoardWrite(opts, 'board docs rename', (repo, yes) => {
      const outcome = renameRepoDocs(repo, oldPath, newPath, yes);
      if (!opts.json && !('error' in outcome) && !outcome.changed) for (const l of outcome.result.lines) console.log(l);   // why nothing changes
      return outcome;
    }, `${oldPath} ${newPath}`)));
  addExamples(docsRenameCmd, [
    'c4mp board docs rename docs/old-name.md docs/new-name.md --repo .   show every item it fixes',
    'c4mp board docs rename docs/specs docs/design --repo . --yes          a folder: every path under it',
  ]);

  const group = board.command('group').description('Kanban groups of a board: add, remove or order them. Run c4mp board group <command> --help for details');

  const addCmd = addRepo(group.command('add <name>'))
    .description('Add a custom group (no status). The id is made from the name. Refused for a duplicate name or id. Prints the change (dry run) and writes only with --yes')
    .option('--board <id>', 'board of the group (default: the only open board)')
    .option(yesOpt, yesText)
    .option('--json', jsonText)
    .option(COMMIT_FLAGS, COMMIT_TEXT)
    .action((name: string, opts: Opts) => setExit(runBoardWrite(opts, 'board group add', (repo, yes) => addBoardGroup(repo, boardOpt(opts), name, yes), `"${name}"`)));
  addExamples(addCmd, ['c4mp board group add "Needs triage" --board sprint-s12 --repo . --yes']);

  const rmCmd = addRepo(group.command('remove <name>'))
    .description('Remove a custom group, by name or id. Refused while an item is in it, and for a group that follows a status. Prints the change (dry run) and writes only with --yes')
    .option('--board <id>', 'board of the group (default: the only open board)')
    .option(yesOpt, yesText)
    .option('--json', jsonText)
    .option(COMMIT_FLAGS, COMMIT_TEXT)
    .action((name: string, opts: Opts) => setExit(runBoardWrite(opts, 'board group remove', (repo, yes) => removeBoardGroup(repo, boardOpt(opts), name, yes), `"${name}"`)));
  addExamples(rmCmd, ['c4mp board group remove "Needs triage" --board sprint-s12 --repo . --yes']);

  const orderCmd = addRepo(group.command('order <names>'))
    .description('Set the order of the groups. Names (or ids) as a comma list that names every group of the board exactly once. Only the order changes. Prints the change (dry run) and writes only with --yes')
    .option('--board <id>', 'board of the groups (default: the only open board)')
    .option(yesOpt, yesText)
    .option('--json', jsonText)
    .option(COMMIT_FLAGS, COMMIT_TEXT)
    .action((names: string, opts: Opts) => setExit(runBoardWrite(opts, 'board group order', (repo, yes) => orderBoardGroups(repo, boardOpt(opts), names.split(',').map((s) => s.trim()).filter((s) => s !== ''), yes), boardOpt(opts))));
  addExamples(orderCmd, ['c4mp board group order "Needs triage,Planned,Done" --board sprint-s12 --repo .']);
}
