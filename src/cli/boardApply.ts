/**
 * b442: `c4mp board apply <file|->` (alias `board batch`): many board changes from one ops file, folded by Board editing
 * (src/services/boardBatch.ts) and written ONCE through the guarded board writer. Named after `plan apply`: the same
 * ops file shape ({ schemaVersion: 1, ops: [...] }), the same all-or-nothing `ops[i]` refusal, the same skip of an op
 * already done, `-` for stdin, dry run unless --yes, --json. Output: text on stdout (the count line, then each op), errors
 * on stderr as `error: <code>: <message>`; `--json` = exactly one object (the guarded write JSON, minted ids with their
 * ref). Exit 0/1, never process.exit.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Command } from 'commander';
import { addExamples, addRepo } from '../cliHelp';
import { emitFailure, emitThrown } from './common';
import type { Opts } from './common';
import { guardedWriteJson } from '../query/guardedWrite';
import { applyBoardOps, parseBoardApplyOps } from '../services/boardBatch';
import { COMMIT_FLAGS, COMMIT_TEXT, commitAsked, commitBoardFile, commitMessage, commitNeedsYes, printCommitReport } from './boardCommit';
import { errorText } from '../util/text';

const COMMAND = 'board apply';

/** Read and check the ops file, fold it, print the batch (dry run) or what was written. Returns the exit code. */
export function runBoardApply(file: string, opts: Opts): number {
  const needsYes = commitNeedsYes(opts);   // b1166
  if (needsYes) return emitFailure(opts, COMMAND, needsYes);
  let text: string;
  try {
    text = file === '-' ? fs.readFileSync(0, 'utf-8') : fs.readFileSync(path.resolve(file), 'utf-8');
  } catch (err) {
    return emitFailure(opts, COMMAND, `cannot read the ops file ${file}: ${errorText(err)}`);
  }
  const ops = parseBoardApplyOps(text);
  if (typeof ops === 'string') return emitFailure(opts, COMMAND, ops);
  try {
    const yes = opts.yes === true;
    const repoRoot = path.resolve(opts.repo as string);
    const outcome = applyBoardOps(repoRoot, ops, yes);
    if ('error' in outcome) return emitFailure(opts, COMMAND, outcome.error, outcome.reasons);
    const subject = `${file === '-' ? 'stdin' : path.basename(file)}: ${ops.length} op${ops.length === 1 ? '' : 's'}`;
    const commit = yes && commitAsked(opts)
      ? commitBoardFile(path.resolve(repoRoot, outcome.file), outcome.written, commitMessage(opts, COMMAND, subject, (outcome.result as { minted?: unknown[] }).minted))
      : null;
    if (opts.json) {
      const json = guardedWriteJson(COMMAND, outcome, yes);
      console.log(JSON.stringify(commit ? { ...json, commit: commit.report } : json, null, 2));
      return commit?.code ?? 0;
    }
    for (const l of outcome.result.lines) console.log(l);   // the skip notes too, also when nothing changes
    if (!outcome.changed) console.log('nothing to change');
    else console.log(yes ? `written: ${outcome.file}` : 'dry run: nothing written. Add --yes to apply.');
    if (commit) printCommitReport(commit.report);
    return commit?.code ?? 0;
  } catch (err) {
    return emitThrown(opts, COMMAND, err);
  }
}

/** Add `apply <file>` (alias `batch`) to the `board` command. */
export function registerBoardApply(board: Command): void {
  const cmd = addRepo(board.command('apply <file>').alias('batch'))
    .description(
      'Apply many board changes from one ops file in one run: one dry run of the whole batch, ONE write. ' +
        'The file is { "schemaVersion": 1, "ops": [ ... ] }; each op is { "op": "add"|"set"|"link"|"unlink"|"remove"|"move"|"create"|"rename"|' +
        '"archive"|"unarchive"|"delete"|"group-add"|"group-remove"|"group-order"|"docs-rename", ... } with the argument and option names of that board command ' +
        '(set: id, status, addTag, ...; link: id, target; move: id, board; create: board, name; group-order: names; docs-rename: old, new). ' +
        'An add may carry "ref": "x"; later ops name that new item as @x (id, parent, depends, addDepends); @prev is the item of the add before. ' +
        'All or nothing: a bad op is refused as ops[i] and nothing is written; an op already done is skipped (add: same title and kind on that board), so a re-run changes nothing. ' +
        '- reads the file from stdin. Dry run unless --yes',
    )
    .option('--yes', 'write the change; without it only the change is printed')
    .option('--json', 'print one JSON object instead of text (the new ids are under "minted", with their ref)')
    .option(COMMIT_FLAGS, COMMIT_TEXT)   // b1166
    .action((file: string, opts: Opts) => { process.exitCode = runBoardApply(file, opts); });
  addExamples(cmd, [
    'c4mp board apply ops.json --repo .          dry run: every change of the batch',
    'c4mp board apply ops.json --repo . --yes    write them (all or nothing, one write)',
    'ops.json: { "schemaVersion": 1, "ops": [',
    '  { "op": "add", "ref": "api", "title": "Login API", "kind": "task", "board": "sprint-s12" },',
    '  { "op": "add", "title": "Login page", "kind": "task", "board": "sprint-s12", "depends": "@api" },',
    '  { "op": "set", "id": "b7", "status": "done", "addTag": ["auth"] },',
    '  { "op": "link", "id": "@api", "target": "app.api" } ] }',
  ]);
}
