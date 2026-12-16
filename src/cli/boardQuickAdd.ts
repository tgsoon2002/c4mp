/**
 * b1163: `c4mp board quick-add <file|->`: many board items from plain lines (`title | owner | priority | depends`, a
 * 2-space indent = child of the line above). The lines are translated to board apply add ops (src/services/
 * boardQuickAdd.ts) and written by the board apply engine: one dry run, ONE guarded write with --yes, all or nothing
 * (`line N: <reason>`), a re-run adds nothing. Output as board apply: text on stdout, errors on stderr as
 * `error: <code>: <message>`; `--json` = one object (minted ids with their line). `--commit [message]` (needs --yes)
 * then commits the board file alone (boardCommit.ts, as board apply). Exit 0/1, never process.exit.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Command } from 'commander';
import { addExamples, addRepo } from '../cliHelp';
import { emitFailure, emitThrown } from './common';
import type { Opts } from './common';
import { guardedWriteJson } from '../query/guardedWrite';
import { QUICK_ADD_DEFAULT_KIND, quickAddItems } from '../services/boardQuickAdd';
import { COMMIT_FLAGS, COMMIT_TEXT, commitAsked, commitBoardFile, commitMessage, commitNeedsYes, printCommitReport } from './boardCommit';
import { errorText } from '../util/text';

const COMMAND = 'board quick-add';

/** Read the lines (- = stdin), translate and apply them, print the change (dry run) or what was written. Returns the exit code. */
export function runBoardQuickAdd(file: string, opts: Opts): number {
  const needsYes = commitNeedsYes(opts);   // --commit without --yes: refused before the lines are read
  if (needsYes) return emitFailure(opts, COMMAND, needsYes);
  let text: string;
  try {
    text = file === '-' ? fs.readFileSync(0, 'utf-8') : fs.readFileSync(path.resolve(file), 'utf-8');
  } catch (err) {
    return emitFailure(opts, COMMAND, `cannot read the lines file ${file}: ${errorText(err)}`);
  }
  try {
    const yes = opts.yes === true;
    const repoRoot = path.resolve(opts.repo as string);
    const defaults = { board: typeof opts.board === 'string' ? opts.board : undefined, kind: typeof opts.kind === 'string' ? opts.kind : undefined };
    const outcome = quickAddItems(repoRoot, text, defaults, yes);
    if ('error' in outcome) return emitFailure(opts, COMMAND, outcome.error, outcome.reasons);
    // b1166 follow-up: --commit commits the written board file alone, as board apply does
    const subject = file === '-' ? 'stdin' : path.basename(file);
    const commit = yes && commitAsked(opts)
      ? commitBoardFile(path.resolve(repoRoot, outcome.file), outcome.written, commitMessage(opts, COMMAND, subject, (outcome.result as { minted?: unknown[] }).minted))
      : null;
    if (opts.json) {
      const json = guardedWriteJson(COMMAND, outcome, yes);
      console.log(JSON.stringify(commit ? { ...json, commit: commit.report } : json, null, 2));
      return commit?.code ?? 0;
    }
    for (const l of outcome.result.lines) console.log(l);
    if (!outcome.changed) console.log('nothing to change');
    else console.log(yes ? `written: ${outcome.file}` : 'dry run: nothing written. Add --yes to apply.');
    if (commit) printCommitReport(commit.report);
    return commit?.code ?? 0;
  } catch (err) {
    return emitThrown(opts, COMMAND, err);
  }
}

/** Add `quick-add <file>` to the `board` command. */
export function registerBoardQuickAdd(board: Command): void {
  const cmd = addRepo(board.command('quick-add <file>'))
    .description(
      'Add many items from plain lines, one item per line: title | owner | priority | depends. Fields after the title are optional; ' +
        'an empty field is not set; a title cannot hold |. Blank lines and # lines are skipped. depends: a comma list of ids, @prev (the item line before), ' +
        '@<n> (the item on line n of this file) or title:<text>. A line indented 2 spaces more than the item line above is its child. ' +
        'Optional [kind] before the title (else --kind); markdown - [ ] is tolerated and - [x] makes the item done. ' +
        'Written by the board apply engine: all or nothing (a bad line is refused as line N), one write, a re-run adds nothing ' +
        '(an item with the same title and kind on that board is already there). - reads the lines from stdin. Dry run unless --yes',
    )
    .option('--board <id>', 'board of every item (a new id creates it; default: the only open board)')
    .option('--kind <kind>', `kind of every line without its own [kind] (default ${QUICK_ADD_DEFAULT_KIND})`)
    .option('--yes', 'write the items; without it only the change is printed')
    .option('--json', 'print one JSON object instead of text (the new ids are under "minted", with their line)')
    .option(COMMIT_FLAGS, COMMIT_TEXT)   // b1166 follow-up
    .action((file: string, opts: Opts) => { process.exitCode = runBoardQuickAdd(file, opts); });
  addExamples(cmd, [
    'c4mp board quick-add items.txt --board sprint-s12 --repo .          dry run: every item it would add',
    'c4mp board quick-add items.txt --board sprint-s12 --repo . --yes    write them (all or nothing, one write)',
    'printf "Login API | K | high\\nLogin page | | | @prev\\n" | c4mp board quick-add - --repo . --yes',
    'c4mp board quick-add items.txt --repo . --yes --commit              write them, then commit ONLY the board file',
    'items.txt (line 2 is a child of line 1; line 3 depends on line 1 and the item titled Session store; line 4 is done):',
    '  Login API | K | high',
    '    Token refresh | | low',
    '  [bug] Login page 500 | | | @1, title:Session store',
    '  - [x] Write the plan | K',
  ]);
}
