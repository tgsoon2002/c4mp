/**
 * Phase 35 A: `c4mp migrate [--yes] [--json]`: move this repo's data folder `.c4pm` to `.c4mp`. Dry run unless --yes.
 * The per-user folder and the git hooks are not touched.
 */
import * as path from 'path';
import type { Command } from 'commander';
import { addExamples, addRepo } from '../cliHelp';
import { migrateDataDir } from '../services/migrateDataDir';
import { cmdError, emitError } from './common';
import type { Opts } from './common';
import { runningServeLink } from './serveCmd';
import { userFile, SERVE_KEYS_FILE } from '../util/userFiles';
import { errorText } from '../util/text';

export function registerMigrateCommand(program: Command): void {
  const cmd = addRepo(
    program
      .command('migrate')
      .description(
        'Move the repo data folder .c4pm to .c4mp (git mv when git tracks it, else a rename) and fix the comment in its .gitignore. ' +
          'Also adds projects/*/write.lock to that .gitignore when it lacks it (older projects), on its own when the folder is already .c4mp. ' +
          'Dry run unless --yes; refuses when both folders exist; says "nothing to migrate" when there is no .c4pm. ' +
          'Does not move the per-user folder and does not touch git hooks. ' +
          'When this repo\'s c4mp serve answers on its kept port, says so on stderr (--json: field serveRunning, the link)',
      ),
  )
    .option('--yes', 'do it (without it: only print what would happen)')
    .option('--json', 'print one JSON object instead of text')
    .action(async (opts: Opts) => {
      try {
        const repo = path.resolve(opts.repo as string);
        const result = migrateDataDir(repo, { yes: opts.yes === true, findAnchor: true });
        // b1035: a serve started before the move keeps its page data from the old folder; tell, the move still happens.
        const link = result.status === 'would-move' || result.status === 'moved' ? await runningServeLink(result.anchor, userFile(SERVE_KEYS_FILE)) : null;
        if (link !== null && opts.json !== true) console.error(`a c4mp serve is running for this repo (${link}): restart it after the move`);
        if (opts.json) console.log(JSON.stringify(link === null ? result : { ...result, serveRunning: link }, null, 2));
        else console.log(result.message);
        process.exitCode = result.status === 'refused' ? 1 : 0;
      } catch (err) {
        process.exitCode = emitError(opts, 'migrate', cmdError('invalid', errorText(err)));
      }
    });
  addExamples(cmd, [
    'c4mp migrate               dry run: what would move',
    'c4mp migrate --yes         move .c4pm to .c4mp (or add the write.lock line to .c4mp/.gitignore)',
  ]);
}
