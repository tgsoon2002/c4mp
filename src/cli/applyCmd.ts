/**
 * b325 (PLANOPS-2b, K4): `c4mp plan apply <file>`: many plan edits from one ops file
 * `{ "schemaVersion": 1, "ops": [{ "op": "link" | "unlink" | "set" | "add" | "relate" | "remove", ... }] }` (the fields are
 * the argument and option names of the single commands). The ops are folded through the same pure builders as
 * plan link/unlink/set/add/relate/remove (applyOpsEdit), then ONE run of the write gate: one validation, one atomic write.
 * All or nothing: a bad op i refuses the batch as `ops[i]: ...` and nothing is written. An op already done is skipped,
 * so a second run of the same file changes nothing. Dry run unless --yes. `-` reads the file from stdin.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Command } from 'commander';
import { addExamples, addRepo, addScanOptions } from '../cliHelp';
import { NO_PLAN_MESSAGE, cmdError, emitResult, failedReport, runAction, runWrite, withQuietLogs } from './common';
import { loadPlanState } from '../services/planState';
import type { Opts, PlanEditDeps, WriteReport } from './common';
import { registerPlanCommand } from './planGroup';
import { applyOpsEdit, isCmdError, parseApplyOps } from '../services/planOps';
import { errorText } from '../util/text';

function runApply(file: string, opts: Opts, deps: PlanEditDeps): WriteReport {
  let text: string;
  try {
    text = file === '-' ? fs.readFileSync(0, 'utf-8') : fs.readFileSync(path.resolve(file), 'utf-8');
  } catch (err) {
    return failedReport('apply', opts, cmdError('invalid', `cannot read the ops file ${file}: ${errorText(err)}`));
  }
  const ops = parseApplyOps(text);
  if (isCmdError(ops)) return failedReport('apply', opts, ops);
  const state = loadPlanState(opts.repo as string, deps.buildCliConfig(opts));
  if (!state) return failedReport('apply', opts, cmdError('no-plan', NO_PLAN_MESSAGE));
  const fold = applyOpsEdit(state, ops);
  if (!fold.ok) return failedReport('apply', opts, fold.error, fold.target);
  const counts = `${ops.length} op${ops.length === 1 ? '' : 's'}: ${fold.applied} to apply, ${fold.skipped} already done`;
  return runWrite({
    command: 'apply', opts, state, target: fold.target, newTexts: fold.newTexts, notes: fold.notes, scan: fold.needsScan,
    allowLost: fold.lost, allowLostTests: fold.lostTests, post: fold.post,
    report: { headline: `apply ${file}  (${counts})` },
  });
}

export function registerApplyCommand(program: Command, deps: PlanEditDeps): void {
  registerPlanCommand(program, { name: 'apply', args: '<file>', noAlias: true }, cmd => buildApply(cmd, deps));
}

function buildApply(cmd: Command, deps: PlanEditDeps): Command {
  const applyCmd = addScanOptions(
    addRepo(
      cmd
        .description(
          'Apply many plan edits from one ops file in one run: one plan load, one scan, one check, one write. ' +
            'The file is { "schemaVersion": 1, "ops": [ ... ] }; each op is { "op": "link"|"unlink"|"set"|"add"|"relate"|"remove", ... } ' +
            'with the argument and option names of that plan command (link: target, path, title; set: target, pairs, unset; ' +
            'add: kind, name, parent, ...; relate: from, to, label; remove: target, relations, test). ' +
            'All or nothing: a bad op is refused as ops[i] and nothing is written; an op already done is skipped, so a re-run changes nothing. ' +
            '- reads the file from stdin. Dry run unless --yes',
        ),
    )
      .option('--yes', 'write the change; without it only the diff is printed')
      .option('--force', 'also write plan files outside .c4mp/ and C4MP/')
      .option('--check', 'gate with the full check (a batch with a link op always scans)')
      .option('--json', 'print one JSON object instead of text'),
    ['lang', 'ignore', 'tests'],
  ).action((file: string, opts: Opts) => {
    runAction(opts, 'apply', () => emitResult(opts, withQuietLogs(() => runApply(file, opts, deps))));
  });
  addExamples(applyCmd, [
    'c4mp plan apply ops.json --repo .          dry run: the diff of all ops',
    'c4mp plan apply ops.json --repo . --yes    write them (all or nothing)',
    'ops.json: { "schemaVersion": 1, "ops": [',
    '  { "op": "link", "target": "auth", "path": "src/auth/login.ts#login" },',
    '  { "op": "set", "target": "auth", "pairs": ["status=done", "owner=K"] } ] }',
  ]);
  return applyCmd;
}
