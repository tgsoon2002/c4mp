/**
 * `c4mp languages` (b451): bare, it checks that each language grammar loads and parses on this machine (machine-level, reads
 * nothing of a project, writes nothing, exit 1 when any grammar fails). LP-5 (b1058) grows it into a group:
 *   languages list [--json]                 every language this project sees: built in, configured, locked packs, status
 *   languages add <spec> [--yes] [--offline]  fetch and verify a pack, then write the config entry and the lock entry
 *   languages remove <id> [--yes]           drop the pack's config and lock entries (the cache stays)
 *   languages check [--json] [--offline]    every configured or locked pack end to end; exit 1 on any problem
 * Output rules: `add` and `remove` are writers: dry run unless --yes, and --json is the write envelope of the other
 * writers (`{ok, command, dryRun, written, file, changes, error}`, errors `error: {code, message, reasons}`). `list` and `check`
 * are readers: errors are `{ok:false, command, error:{code, message}}` like `plan tree`; `check` reports a bad pack as
 * `{ok:false, packs:[...]}` (one object, exit 1). Every subcommand rejects extra arguments (usage error, exit 1).
 */
import * as path from 'path';
import type { Command } from 'commander';
import { addExamples, addRepo } from '../cliHelp';
import { ISSUES_URL } from '../constants';
import { cmdError, emitError, emitFailure } from './common';
import {
  applyLanguageChange, checkLanguagePacks, formatSize, LanguagePackError, listLanguages, planAddLanguage, planRemoveLanguage, TRUST_NOTICE,
  type AddPlan, type CheckResult, type LanguageRow, type ListResult, type RemovePlan,
} from '../services/languagePacks';
import { guardedWriteJson } from '../query/guardedWrite';
import { checkLanguages } from '../services/languageCheck';
import type { LanguageCheckResult } from '../services/languageCheck';
import { errorText } from '../util/text';

/** The text report: machine lines, then one PASS/FAIL line per grammar, then the verdict. */
export function formatLanguageCheck(r: LanguageCheckResult): string[] {
  const lines = [
    `platform: ${r.platform}`,
    `arch: ${r.arch}`,
    `node: ${r.node}`,
    `ABI (process.versions.modules): ${r.abi}`,
    `web-tree-sitter: ${r.treeSitter.error ? `FAILED to load: ${r.treeSitter.error}` : (r.treeSitter.version ?? 'unknown') === 'unknown' ? 'version unknown' : r.treeSitter.version}`,
  ];
  let failures = 0;
  for (const g of r.grammars) {
    if (g.ok) lines.push(`PASS ${g.label} (${g.grammar}, ${g.source === 'unknown' ? 'source unknown' : `built from ${g.source}`})`);
    else {
      failures += 1;
      lines.push(`FAIL ${g.label}: ${g.error}`);
    }
  }
  lines.push(failures === 0 && r.ok ? 'ALL PASS' : `${failures} language(s) FAILED. Open an issue with this output: ${ISSUES_URL}`);
  return lines;
}


// -- list

const short = (sha: string): string => sha.slice(0, 12);

/** The text of `languages list`: one line per language, then the grammars and the reason under a pack that is not loaded. */
export function formatLanguageList(r: ListResult): string[] {
  const lines: string[] = [];
  const rows = r.languages.map((l: LanguageRow) => ({
    l,
    cells: [
      l.id,
      l.source,
      l.pack ? `${l.pack}${l.version ? ` ${l.version}` : ''}` : l.movesToPack ? 'built-in (moving to a pack)' : 'built in',
      l.status,
      l.extensions.length > 0 ? l.extensions.join(' ') : '-',
    ],
  }));
  const widths = [0, 1, 2, 3].map((i) => Math.max(...rows.map((x) => x.cells[i].length)));
  for (const { l, cells } of rows) {
    lines.push([...cells.slice(0, 4).map((c, i) => c.padEnd(widths[i])), cells[4]].join('  ').trimEnd());
    if (l.source !== 'builtin') {
      for (const g of l.grammars) lines.push(`    grammar ${g.name} sha256 ${short(g.sha256)}`);
      if (l.integrity) lines.push(`    integrity ${l.integrity}`);
    }
    if (l.reason) lines.push(`    ${l.reason}`);
  }
  if (rows.length === 0) lines.push('no languages');
  return lines;
}

// -- add / remove (the writers)

/** The text of an add plan: what is fetched, the pack facts, the update, the diff and the trust notice. */
export function formatAddPlan(p: AddPlan, yes: boolean): string[] {
  const k = p.pack;
  const lines = [`add ${p.spec}${yes ? '' : '  (dry run)'}`];
  if (k.source === 'npm') {
    lines.push(`fetch:     ${k.name} ${k.version} ${k.fromCache ? 'from the cache (no download)' : `downloaded from ${k.registry} into the cache`}`);
  } else {
    lines.push(`fetch:     nothing (local folder ${k.dir})`);
  }
  lines.push(`pack:      ${k.name} ${k.version}  (${k.source})`);
  lines.push(`size:      ${formatSize(k.size)}${k.source === 'npm' ? ' unpacked' : ' (entry file and grammars)'}`);
  if (k.integrity) lines.push(`integrity: ${k.integrity}`);
  lines.push(`languages: ${k.languages.join(', ')}`);
  for (const g of k.grammars) lines.push(`grammar:   ${g.name}  sha256 ${g.sha256}`);
  lines.push(`engines:   c4mp ${k.engines}  (this c4mp satisfies it)`);
  if (k.license) lines.push(`license:   ${k.license}`);
  if (p.update) lines.push(`update:    ${k.name} ${p.update.from} -> ${p.update.to}`);
  for (const w of p.warnings) lines.push(`warning:   ${w}`);
  lines.push(`config entry: ${p.entry}`);
  lines.push('');
  lines.push(...TRUST_NOTICE);
  lines.push('');
  if (p.noop) lines.push('nothing to change: the config and the lock already say this');
  else lines.push(...p.changes);
  return lines;
}

/** The text of a remove plan. */
export function formatRemovePlan(p: RemovePlan, yes: boolean): string[] {
  return [
    `remove ${p.id}${yes ? '' : '  (dry run)'}`,
    `pack:      ${p.pack ?? '(not in the lock)'}`,
    `languages: ${p.ids.join(', ')}`,
    `config:    ${p.entries.length > 0 ? p.entries.join(', ') : '(no entry)'}`,
    'cache:     kept (the downloaded pack stays in the pack cache)',
    '',
    ...p.changes,
  ];
}

interface Opts { repo: string; json?: boolean; yes?: boolean; offline?: boolean }

/** Extra words after the operands: a usage error (exit 1), as `--json` one object. Returns true when it reported one. */
function rejectExtra(command: string, json: boolean | undefined, extra: string[], usage: string, known?: string[]): boolean {
  if (extra.length === 0) return false;
  const unknown = known && !known.includes(extra[0]) && extra.length === 1;
  const message = unknown
    ? `unknown command '${extra[0]}' for 'c4mp ${command}' (known: ${known.join(', ')})`
    : `too many arguments for 'c4mp ${command}': ${extra.map((e) => `'${e}'`).join(' ')} (usage: ${usage})`;
  emitError({ json }, command, cmdError('invalid', message));
  process.exitCode = 1;
  return true;
}

function writerAction(command: string, build: (opts: Opts) => Promise<{ lines: (yes: boolean) => string[]; noop: boolean; files: AddPlan['files']; project: AddPlan['project']; configFile: string; extra: Record<string, unknown> }>) {
  return async (opts: Opts): Promise<void> => {
    const yes = opts.yes === true;
    try {
      const plan = await build(opts);
      const repoRel = (f: string): string => path.relative(path.resolve(opts.repo), f).split(path.sep).join('/');
      let written = false;
      if (yes && !plan.noop) {
        applyLanguageChange(plan.project, plan.files);
        written = true;
      }
      if (opts.json) {
        const lines = plan.lines(yes);
        const json = { ...guardedWriteJson(command, { result: { lines }, file: repoRel(plan.configFile), changed: !plan.noop, written }, yes), ...plan.extra, files: plan.files.map((f) => repoRel(f.path)) };
        console.log(JSON.stringify(json, null, 2));
        return;
      }
      for (const l of plan.lines(yes)) console.log(l);
      if (plan.noop) return;
      console.log(written ? `written: ${plan.files.map((f) => repoRel(f.path)).join(', ')}` : 'dry run: nothing written. Add --yes to apply.');
    } catch (err) {
      if (err instanceof LanguagePackError) {
        process.exitCode = emitFailure({ json: opts.json, yes }, command, err.message, err.reasons);
        return;
      }
      process.exitCode = emitFailure({ json: opts.json, yes }, command, errorText(err));
    }
  };
}

/** The text of `languages check`: one PASS or FAIL line per pack, then the verdict. */
export function formatPackCheck(r: CheckResult): string[] {
  const lines: string[] = [];
  for (const p of r.packs) {
    const what = `${p.pack}${p.version ? ` ${p.version}` : ''} (${p.source}${p.languages.length > 0 ? `; ${p.languages.join(', ')}` : ''})`;
    if (p.ok) lines.push(`PASS ${what}${p.configured ? '' : ' - locked, not in the config languages'}`);
    else {
      lines.push(`FAIL ${what}: ${p.status}`);
      for (const problem of p.problems) lines.push(`  ${problem}`);
    }
  }
  if (r.packs.length === 0) lines.push('no language packs in this project (built-in languages: c4mp languages)');
  const failed = r.packs.filter((p) => !p.ok).length;
  lines.push(failed === 0 ? 'ALL PASS' : `${failed} pack(s) FAILED`);
  return lines;
}

const GROUP_COMMANDS = ['list', 'add', 'remove', 'check'];

export function registerLanguagesCommand(program: Command): void {
  const cmd = program
    .command('languages')
    .description(
      'Check the language grammars, and manage language packs. ' +
        'Bare, it parses a small snippet per language and prints PASS or FAIL for each (needs no repo, writes nothing; exit 1 when one fails). ' +
        'Subcommands: list, add <spec>, remove <id>, check. A pack is JavaScript that runs with your rights: add asks for --yes',
    )
    .option('--json', 'print one JSON object instead of text')
    .action((opts: { json?: boolean }, command: Command) => {
      if (rejectExtra('languages', opts.json, command.args, 'c4mp languages [list|add|remove|check]', GROUP_COMMANDS)) return;
      const result = checkLanguages();
      if (opts.json) console.log(JSON.stringify(result, null, 2));
      else for (const line of formatLanguageCheck(result)) console.log(line);
      if (!result.ok) process.exitCode = 1;
    });
  addExamples(cmd, [
    'c4mp languages                      PASS or FAIL per language grammar (the self-test)',
    'c4mp languages --json               the same as one JSON object',
    'c4mp languages list --repo .        the languages and packs of this project',
    'c4mp languages add path:tools/lang-go --repo .      dry run: what adding this pack folder would change',
    'c4mp languages add path:tools/lang-go --repo . --yes',
    'c4mp languages remove go --repo . --yes',
    'c4mp languages check --repo .       every pack: cache, integrity, grammars, loads',
  ]);

  const globalJson = (c: Command): boolean => c.optsWithGlobals().json === true;

  const list = addRepo(cmd.command('list')
    .description('List the languages of this project: built-in ones, configured packs and locked packs, each with its pack name, version, source (builtin, path, npm), grammars with sha256, extensions and status (loaded, missing from cache, not locked, failed with the reason). Reads the config and the lock; writes nothing'))
    .option('--json', 'print one JSON object instead of text')
    .action((opts: Opts, command: Command) => {
      const json = globalJson(command);
      if (rejectExtra('languages list', json, command.args, 'c4mp languages list [--repo <p>] [--json]')) return;
      try {
        const r = listLanguages(opts.repo);
        if (json) console.log(JSON.stringify(r, null, 2));
        else for (const l of formatLanguageList(r)) console.log(l);
      } catch (err) {
        process.exitCode = emitError({ json }, 'languages list', cmdError('invalid', errorText(err)));
      }
    });
  addExamples(list, ['c4mp languages list --repo .', 'c4mp languages list --repo . --json']);

  const add = addRepo(cmd.command('add [spec]')
    .description(
      'Add a language pack to this project: fetch it into the pack cache, verify it, write the config languages entry and the lock entry. ' +
        'Spec: path:<folder>, npm:<package>[@<version>], <id> (the package @c4mp/lang-<id>; the c4mp packs are not on npm yet) or <id>@<range>. ' +
        'A dry run unless --yes (the pack is still fetched into the cache, which is outside the project, so its details can be shown). ' +
        'A pack is JavaScript that runs with your rights every time c4mp runs here: add only packs you trust. add itself runs none of its code',
    ))
    .option('--yes', 'write the config and lock entries; without it only the diff is printed')
    .option('--offline', 'use only the pack cache, no network (also C4MP_OFFLINE=1)')
    .option('--json', 'print one JSON object instead of text')
    .action(async (spec: string | undefined, opts: Opts, command: Command) => {
      const json = globalJson(command);
      const o = { ...opts, json };
      if (rejectExtra('languages add', json, command.args.slice(1), 'c4mp languages add <spec> [--repo <p>] [--yes] [--offline]')) return;
      if (spec === undefined) {
        process.exitCode = emitFailure({ json, yes: opts.yes }, 'languages add', 'give a pack spec: <id>, <id>@<range>, npm:<package>[@<version>] or path:<folder>');
        return;
      }
      await writerAction('languages add', async (x) => {
        const p = await planAddLanguage(x.repo, spec, { offline: opts.offline === true ? true : undefined });
        return {
          lines: (yes) => formatAddPlan(p, yes), noop: p.noop, files: p.files, project: p.project, configFile: p.configFile,
          extra: {
            pack: {
              name: p.pack.name, version: p.pack.version, source: p.pack.source, integrity: p.pack.integrity, languages: p.pack.languages,
              grammars: p.pack.grammars, engines: { c4mp: p.pack.engines }, size: p.pack.size, fromCache: p.pack.fromCache,
            },
            entry: p.entry, update: p.update, warnings: p.warnings, trust: TRUST_NOTICE.map((l) => l.trim()).join(' '),
          },
        };
      })(o);
    });
  addExamples(add, [
    'c4mp languages add path:tools/lang-zig --repo .               dry run: the pack, its hashes, the diff',
    'c4mp languages add path:tools/lang-zig --repo . --yes         verify, write config + lock',
    'c4mp languages add npm:@acme/lang-zig --repo . --yes          a pack somebody published on npm',
    'c4mp languages add npm:@acme/lang-zig --repo . --offline --yes   only from the cache',
  ]);

  const remove = addRepo(cmd.command('remove [id]')
    .description('Remove a language pack from this project: its config languages entry and its lock entry (the downloaded copy stays in the pack cache). Refuses a built-in language and the last language of the config. Dry run unless --yes'))
    .option('--yes', 'write the change; without it only the diff is printed')
    .option('--json', 'print one JSON object instead of text')
    .action(async (id: string | undefined, opts: Opts, command: Command) => {
      const json = globalJson(command);
      const o = { ...opts, json };
      if (rejectExtra('languages remove', json, command.args.slice(1), 'c4mp languages remove <id> [--repo <p>] [--yes]')) return;
      if (id === undefined) {
        process.exitCode = emitFailure({ json, yes: opts.yes }, 'languages remove', 'give the language id to remove');
        return;
      }
      await writerAction('languages remove', async (x) => {
        const p = planRemoveLanguage(x.repo, id);
        return {
          lines: (yes) => formatRemovePlan(p, yes), noop: false, files: p.files, project: p.project, configFile: p.configFile,
          extra: { pack: p.pack, languages: p.ids, entries: p.entries },
        };
      })(o);
    });
  addExamples(remove, ['c4mp languages remove go --repo .', 'c4mp languages remove go --repo . --yes']);

  const check = addRepo(cmd.command('check')
    .description('Verify every language pack of this project end to end: in the cache, integrity equal to the lock, manifest valid for this c4mp, grammar sha256, loads, declared languages equal the lock, snippets parse. Exit 1 on any problem, with the reason per pack. A locked pack missing from the cache is downloaded as a scan would; --offline uses only the cache'))
    .option('--offline', 'use only the pack cache, no network (also C4MP_OFFLINE=1)')
    .option('--json', 'print one JSON object instead of text')
    .action(async (opts: Opts, command: Command) => {
      const json = globalJson(command);
      if (rejectExtra('languages check', json, command.args, 'c4mp languages check [--repo <p>] [--offline] [--json]')) return;
      try {
        const r = await checkLanguagePacks(opts.repo, { offline: opts.offline === true ? true : undefined });
        if (json) console.log(JSON.stringify(r, null, 2));
        else for (const l of formatPackCheck(r)) console.log(l);
        if (!r.ok) process.exitCode = 1;
      } catch (err) {
        process.exitCode = emitError({ json }, 'languages check', cmdError('invalid', errorText(err)));
      }
    });
  addExamples(check, ['c4mp languages check --repo .', 'c4mp languages check --repo . --offline --json']);
}
