// b776: `c4mp bug-report --issue` only prints the link; it never starts a browser or any other process.
import * as fs from 'fs';
import * as path from 'path';
import { registerBugReportCommand } from '../src/cli/bugReportCmd';
import { captureCli } from './helpers/cliCapture';
import { projectRepo, tmpDir } from './helpers/tmp';

jest.mock('child_process', () => ({ ...jest.requireActual('child_process'), spawn: jest.fn(), spawnSync: jest.fn(), exec: jest.fn(), execFile: jest.fn(), execSync: jest.fn(), execFileSync: jest.fn() }));

import * as childProcess from 'child_process';

describe('bug-report --issue starts no process (b776)', () => {
  it('prints the link and calls none of spawn, spawnSync, exec, execFile', async () => {
    const repo = projectRepo(path.join(fs.realpathSync(tmpDir('c4mp-nospawn-')), 'repo'), { 'src/a.ts': 'export const a = 1;\n' });
    process.env.C4MP_USER_DIR = 'off';
    const r = await captureCli(registerBugReportCommand, ['bug-report'])(['--repo', repo, '--issue']);
    delete process.env.C4MP_USER_DIR;
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('Open this link to start the issue');
    for (const fn of ['spawn', 'spawnSync', 'exec', 'execFile', 'execSync', 'execFileSync'] as const) {
      expect(childProcess[fn]).not.toHaveBeenCalled();
    }
  });
});
