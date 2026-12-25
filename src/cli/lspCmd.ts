/**
 * Phase 17 E7 (b817): `c4mp lsp`, the language server of c4mp on stdio. The server core is createLspServer (E5,
 * src/lsp/server.ts), the checks createCheckRunner (E6, src/lsp/checker.ts); this file only reads the flags and wires
 * them to stdin and stdout.
 *
 * stdout carries only LSP frames: the start line and every error go to stderr, the project is opened (an invalid config
 * fails here, exit 1, nothing served) with console.log sent to stderr (withQuietLogs), and while serving guardStdout
 * sends console.log/info/debug (C4MP_DEBUG lines) to stderr. A --repo that is not a folder is refused before the
 * action by the preAction check of bin/cli.ts (checkRepoOption). The exit code is serve()'s: 0 after shutdown + exit,
 * else 1.
 *
 * b1223: a configured language that is not installed (or whose pack does not load) does not stop the server: the
 * preAction of bin/cli.ts skips it for `lsp` (one stderr line each), the scan leaves it out, and the first
 * `initialized` shows one warning listing the skipped entries (skippedLanguagesNotice).
 */
import * as path from 'path';
import type { Command } from 'commander';
import { MIN_SEVERITIES, TOOL_VERSION } from '../constants';
import { addExamples, addRepo, addScanOptions, choiceOption, wholeNumberOpt } from '../cliHelp';
import { createCheckRunner, DEFAULT_CHECK_DEBOUNCE_MS, DEFAULT_LSP_MIN_SEVERITY } from '../lsp/checker';
import { watchParentProcess } from '../lsp/parentWatch';
import { createLspServer, type LspLogType, type LspServer } from '../lsp/server';
import { allowHomeForThisRun, openProject } from '../scan/project';
import { skippedLanguages, type SkippedLanguage } from '../services/languageCheck';
import type { Severity } from '../types';
import { createResourceNote, resourceLimitsFromEnv } from '../util/resourceNote';
import { emitThrown, withQuietLogs, type Opts, type PlanEditDeps } from './common';

/**
 * b1223: the one warning (window/showMessage) of the config languages the CLI preAction left out (skippedLanguages),
 * or none. The problem of each entry names its own fix (a missing language's: packs/loader.ts missingLanguageProblem).
 */
export function skippedLanguagesNotice(skipped: readonly SkippedLanguage[]): { type: LspLogType; message: string }[] {
  if (skipped.length === 0) return [];
  const list = skipped.map((s) => `'${s.entry}' (${s.problem})`).join('; ');
  return [{
    type: 2,
    message: `c4mp: ${skipped.length} configured language(s) skipped, findings cover the others: ${list}. ` +
      'Fix it, then restart the c4mp language server.',
  }];
}

/** `c4mp lsp --repo <p> [--lang ...] [--ignore ...] [--tests ...] [--sprint S] [--min-severity l] [--debounce ms] [--no-watch]`. */
export function registerLspCommand(program: Command, deps: PlanEditDeps): void {
  const cmd = addScanOptions(addRepo(program.command('lsp')), ['lang', 'ignore', 'tests', 'sprint'])
    .description(
      'Serve the c4mp check findings to an editor as a language server (LSP over stdio). ' +
        'Diagnostics on the plan, sim and source files, again after each save and file change; ' +
        'the command c4mp.check runs a check now. Reads LSP frames on stdin, answers on stdout, logs on stderr; ' +
        'stops on exit. Writes nothing. Start it from the editor, not by hand',
    )
    .addOption(choiceOption('--min-severity <level>', 'hide findings below this level', MIN_SEVERITIES, DEFAULT_LSP_MIN_SEVERITY))
    .option('--debounce <ms>', 'wait this many milliseconds after a save or a file change before checking again', String(DEFAULT_CHECK_DEBOUNCE_MS))
    .option('--no-watch', 'do not watch the project files: check again on saves only')
    .option('--allow-home', 'serve a --repo that is your home folder, the file system root or a system folder (refused by default)');

  cmd.action(async (opts: Opts) => {
    const repoRoot = path.resolve(opts.repo as string);
    if (opts.allowHome === true) allowHomeForThisRun();
    const minSeverity = opts.minSeverity as Severity;
    const watch = opts.watch !== false;
    let server: LspServer;
    try {
      const debounceMs = wholeNumberOpt('--debounce', opts.debounce, 0) as number;   // has a default
      const cli = deps.buildCliConfig(opts);
      withQuietLogs(() => openProject(repoRoot, cli));   // an invalid config is reported here, before serving
      // b1351 P5: one stderr line (the editor's Output) when a check passes the file or heap limit
      const resourceNote = createResourceNote(resourceLimitsFromEnv(), (line) => void process.stderr.write(line + '\n'));
      server = createLspServer({
        name: 'c4mp',
        version: TOOL_VERSION.split('@')[1],
        notices: skippedLanguagesNotice(skippedLanguages()),   // b1223: what the preAction left out
        checker: (publish) => createCheckRunner(repoRoot, cli, publish, {
          minSeverity,
          sprint: opts.sprint as string | undefined,
          debounceMs,
          resourceNote,
          ...(watch ? {} : { watch: null }),
        }),
      });
    } catch (err) {
      process.exitCode = emitThrown({}, 'lsp', err);
      return;
    }
    process.stderr.write(
      `c4mp lsp ${TOOL_VERSION.split('@')[1]}: ${repoRoot}, stdio, findings from ${minSeverity}, ${watch ? 'watching files' : 'saves only'}\n`,
    );
    // b1351 P4: the editor is gone (killed, or this server was reparented): stop, do not keep scanning for nobody
    const stopWatch = watchParentProcess(process.ppid, {
      onGone: () => {
        process.stderr.write('c4mp lsp: the editor is gone, stopping\n');
        process.exit(1);
      },
    });
    const code = await server.serve(process.stdin, process.stdout);
    stopWatch();
    process.stdin.destroy();   // the client may keep its end open after exit: let the process end
    process.exitCode = code;
  });

  addExamples(cmd, [
    'c4mp lsp --repo .                            stdio language server for this folder',
    'c4mp lsp --repo . --min-severity warning --no-watch',
    'VS Code: the c4mp extension starts it (planned)',
    "Neovim: vim.lsp.start({ name = 'c4mp',",
    "  cmd = { 'c4mp', 'lsp', '--repo', '.' } })",
  ]);
}
