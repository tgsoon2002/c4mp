/**
 * b1320: wires `c4mp update` and the new-version line of `c4mp --version` (logic: src/selfUpdate.ts) to the real
 * network, clock, files and terminal.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { TOOL_VERSION } from '../constants';
import type { Command } from 'commander';
import { addExamples } from '../cliHelp';
import { UPDATE_CACHE_FILE, runUpdate } from '../selfUpdate';
import type { UpdateEnv } from '../selfUpdate';
// b1320: C4MP_UPDATE_API and C4MP_UPDATE_BASE (test hooks) are deliberately not in --help; they are listed in the guide.
import { SETTINGS_FILE, readUserSettings, userFile } from '../util/userFiles';
import { askYesNo } from './installCmd';

export function realUpdateEnv(): UpdateEnv {
  return {
    version: TOOL_VERSION.split('@')[1],
    env: process.env,
    argv: process.argv,
    stdoutIsTTY: Boolean(process.stdout.isTTY),
    stdinIsTTY: Boolean(process.stdin.isTTY),
    execPath: process.execPath,
    scriptPath: process.argv[1],
    platform: process.platform,
    arch: process.arch,
    fetch: globalThis.fetch,
    now: () => Date.now(),
    cacheFile: userFile(UPDATE_CACHE_FILE),
    settings: readUserSettings(userFile(SETTINGS_FILE)),
    ask: askYesNo,
    run: (cmd, args, timeoutMs) => {
      const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs });
      return { status: r.error ? null : r.status, stdout: r.stdout ?? '' };
    },
    tmpDir: () => fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-update-')),
    out: l => console.log(l),
    err: l => console.error(l),
  };
}

export function registerUpdateCommand(program: Command, env: () => UpdateEnv = realUpdateEnv): void {
  const update = program
    .command('update')
    .description(
      'Replace this single-file binary with the newest release. ' +
        'Makes one anonymous GET to the public releases page on GitHub (nothing about you or your code is sent), ' +
        'downloads the file for this platform, checks it against the release SHA256SUMS and runs its own install over this copy ' +
        '(the old one is kept as c4mp-<version>). Asks once, or use --yes; without a terminal it needs --yes. ' +
        'Copies installed by brew, scoop or npm print their own update command instead',
    )
    .option('--yes', 'do it without asking')
    .option('--check', 'only say whether a newer version exists; download nothing')
    .action(async (opts: { yes?: boolean; check?: boolean }) => {
      process.exitCode = await runUpdate(env(), { yes: opts.yes, check: opts.check });
    });
  addExamples(update, ['c4mp update', 'c4mp update --check', 'c4mp update --yes']);
}
