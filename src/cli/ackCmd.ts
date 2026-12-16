/**
 * FIND-3 (b326, K2(c)): `c4mp ack add|list|remove`, the entries of `<projectDir>/acknowledged.json`. An acknowledged
 * finding is counted on one line of `c4mp check` instead of listed, is marked `acknowledged: true` in --format json and
 * does not count for --fail-on. Acks are presentation only (the plan write gate ignores them). The work is the ack
 * editing service (src/services/ackEdit.ts); writes go through runGuardedWrite (dry run unless --yes, --json).
 */
import * as path from 'path';
import type { Command } from 'commander';
import { addExamples, addRepo, addScanOptions } from '../cliHelp';
import { emitFailure, emitThrown, runGuardedWrite } from './common';
import type { Opts, PlanEditDeps } from './common';
import { ackTarget, addAck, listAcks, removeAck } from '../services/ackEdit';
import type { AckKey } from '../services/ackEdit';

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const keyOf = (rule: string, opts: Opts): AckKey => ({ rule, ...(str(opts.id) !== undefined ? { id: str(opts.id) } : {}), ...(str(opts.glob) !== undefined ? { glob: str(opts.glob) } : {}) });

export function registerAckCommands(program: Command, deps: PlanEditDeps): void {
  const ack = program
    .command('ack')
    .description(
      'Acknowledge known findings in acknowledged.json (project folder, committed): check counts them on one line ' +
        'instead of listing them, --format json marks them acknowledged: true, and --fail-on ignores them. ' +
        'Presentation only: plan edits are still checked against every finding (subcommands: add, list, remove)',
    );

  const addCmd = addScanOptions(
    addRepo(ack.command('add <rule>'))
      .description(
        'Acknowledge the findings of <rule> with this --id, or whose id or file matches this --glob (same syntax as --ignore). ' +
          'Runs the check once and prints what the entry covers. Refused for a duplicate, and when it covers a critical finding unless --force. ' +
          'An entry that covers nothing is written; check then reports it as a stale ack (info). ' +
          'A link-drift entry is counted with check --link-drift (git); a check without the flag lists it as not checked, never stale. Dry run unless --yes',
      )
      .option('--id <id>', 'the finding id (as check prints it)')
      .option('--glob <pattern>', 'a file or folder pattern for the finding ids or their files, e.g. src/shared/**')
      .requiredOption('--reason <text>', '(required) why the finding is accepted')
      .option('--force', 'also acknowledge critical findings')
      .option('--yes', 'write the change; without it only the change is printed')
      .option('--json', 'print one JSON object instead of text'),
    ['lang', 'ignore', 'tests'],
  ).action((rule: string, opts: Opts) => {
    process.exitCode = runGuardedWrite(opts, 'ack add', (repo, yes) =>
      addAck(repo, deps.buildCliConfig(opts), { ...keyOf(rule, opts), reason: String(opts.reason), force: opts.force === true }, yes));
  });
  addExamples(addCmd, [
    "c4mp ack add shared-auto --glob 'src/shared/**' --reason 'shared helpers on purpose'          dry run: what it covers",
    "c4mp ack add shared-auto --glob 'src/shared/**' --reason 'shared helpers on purpose' --yes",
    "c4mp ack add planned-not-built --id app.web.export --reason 'next sprint' --yes",
  ]);

  const removeCmd = addRepo(ack.command('remove <rule>'))
    .description('Remove the entry of <rule> with this --id or --glob (exactly as listed). Dry run unless --yes')
    .option('--id <id>', 'the id of the entry')
    .option('--glob <pattern>', 'the glob of the entry')
    .option('--yes', 'write the change; without it only the change is printed')
    .option('--json', 'print one JSON object instead of text')
    .action((rule: string, opts: Opts) => {
      process.exitCode = runGuardedWrite(opts, 'ack remove', (repo, yes) => removeAck(repo, deps.buildCliConfig(opts), keyOf(rule, opts), yes));
    });
  addExamples(removeCmd, ["c4mp ack remove shared-auto --glob 'src/shared/**' --yes"]);

  const listCmd = addScanOptions(
    addRepo(ack.command('list'))
      .description('List the entries of acknowledged.json with how many current findings each covers (runs the check, with --link-drift when an entry is of link-drift; 0 = stale; an opt-in rule that did not run = not checked). Writes nothing')
      .option('--json', 'print one JSON object instead of text'),
    ['lang', 'ignore', 'tests'],
  ).action((opts: Opts) => {
    try {
      const r = listAcks(path.resolve(opts.repo as string), deps.buildCliConfig(opts));
      if ('error' in r) { process.exitCode = emitFailure(opts, 'ack list', r.error, r.reasons); return; }
      if (opts.json) {
        console.log(JSON.stringify({ file: r.file, entries: r.entries.map((e) => ({ ...e.entry, covers: e.covers, ...(e.notChecked ? { notChecked: e.notChecked } : {}) })), stale: r.stale }, null, 2));
        return;
      }
      if (r.entries.length === 0) { console.log(`no acknowledged findings (${r.file})`); return; }
      console.log(`${r.file}: ${r.entries.length} ${r.entries.length === 1 ? 'entry' : 'entries'}${r.stale > 0 ? `, ${r.stale} stale` : ''}`);
      for (const { entry, covers, notChecked } of r.entries) {
        const n = notChecked ? `not checked: ${notChecked}` : covers === null ? 'not checked (no plan)' : covers === 0 ? 'stale: covers nothing' : `covers ${covers}`;
        console.log(`  ${entry.rule}  ${ackTarget(entry)}  ${n}  added ${entry.added}  "${entry.reason}"`);
      }
    } catch (err) {
      process.exitCode = emitThrown(opts, 'ack list', err);
    }
  });
  addExamples(listCmd, ['c4mp ack list', 'c4mp ack list --json']);
}
