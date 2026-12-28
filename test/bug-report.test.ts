import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ISSUES_URL } from '../src/constants';
import { resolvePaths } from '../src/paths';
import { recordLastError } from '../src/services/bugReport';
import { registerBugReportCommand } from '../src/cli/bugReportCmd';
import { captureCli } from './helpers/cliCapture';
import { projectRepo, tmpDir } from './helpers/tmp';
import { runCli } from './helpers/runCli';

const TOKEN = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
const run = captureCli(registerBugReportCommand, ['bug-report']);

describe('c4mp bug-report (b773, b776)', () => {
  const keys = ['C4MP_USER_DIR', 'C4PM_USER_DIR'];
  const saved: Record<string, string | undefined> = {};
  let tmp: string;
  let repo: string;
  beforeEach(() => {
    for (const k of keys) { saved[k] = process.env[k]; delete process.env[k]; }
    tmp = fs.realpathSync(tmpDir('c4mp-bugrep-'));
    repo = projectRepo(path.join(tmp, 'repo'), {
      'src/a.ts': 'export function secretSauceFunction() { return "hidden-body-text-77"; }\n',
      'src/b.py': 'def other():\n    return 1\n',
    });
    process.env.C4MP_USER_DIR = path.join(tmp, 'user');
  });
  afterEach(() => {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });
  const withError = (): void => {
    recordLastError(repo, new Error(`boom in ${repo}/src/a.ts with ${TOKEN} and ${os.homedir()}/x`), ['node', 'cli', 'show', '--repo', repo]);
  };
  const reportsDir = (): string => path.join(resolvePaths(repo).dataDir, 'reports');

  it('prints the report with the error; no repo or home path, no token, no source text, no file name', async () => {
    withError();
    const r = await run(['--repo', repo]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('# c4mp bug report');
    expect(r.stdout).toMatch(/- c4mp \d+\.\d+\.\d+/);
    expect(r.stdout).toContain('boom in <repo>/src/a.ts');
    expect(r.stdout).not.toContain(repo);
    expect(r.stdout).not.toContain(os.homedir());
    expect(r.stdout).not.toContain(TOKEN);
    expect(r.stdout).not.toContain('secretSauceFunction');
    expect(r.stdout).not.toContain('hidden-body-text-77');
    expect(r.stdout).toContain('typescript 1');
    expect(r.stdout).toContain('Read this text before you share it. c4mp sent nothing.');
  });

  it('no last error: none recorded, exit 0', async () => {
    const r = await run(['--repo', repo]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('none recorded');
  });

  it('--json parses with the report keys', async () => {
    withError();
    const r = await run(['--repo', repo, '--json']);
    const o = JSON.parse(r.stdout);
    expect(Object.keys(o)).toEqual(expect.arrayContaining(['version', 'time', 'node', 'os', 'lastError', 'configKeys', 'shape']));
    expect(o.issue).toBeUndefined();
  });

  it('saves reports/<date>-1.md, then -2', async () => {
    await run(['--repo', repo]);
    await run(['--repo', repo]);
    const day = new Date().toISOString().slice(0, 10);
    expect(fs.readdirSync(reportsDir()).sort()).toEqual([`${day}-1.md`, `${day}-2.md`]);
    expect(fs.readFileSync(path.join(reportsDir(), `${day}-1.md`), 'utf8')).toContain('# c4mp bug report');
  });

  it('--out writes the same text; a second run with the same file is refused', async () => {
    const out = path.join(tmp, 'r.md');
    const first = await run(['--repo', repo, '--out', out]);
    expect(first.stderr).toBe('');
    expect(first.code).toBe(0);
    expect(fs.readFileSync(out, 'utf8').trim()).toBe(first.stdout.trim());
    const second = await run(['--repo', repo, '--out', out]);
    expect(second.code).toBe(1);
    expect(second.stderr).toContain(`error: invalid: ${out} exists`);
  });

  it('--issue prints the link after the report; --json carries issue{url,truncated}', async () => {
    withError();
    const text = await run(['--repo', repo, '--issue']);
    expect(text.stdout.indexOf('# c4mp bug report')).toBeLessThan(text.stdout.indexOf('Open this link to start the issue'));
    expect(text.stdout).toContain(`${ISSUES_URL}/new?title=`);
    const json = JSON.parse((await run(['--repo', repo, '--json', '--issue'])).stdout);
    expect(json.issue.url.startsWith(`${ISSUES_URL}/new?`)).toBe(true);
    expect(json.issue.truncated).toBe(false);
    expect(decodeURIComponent(json.issue.url)).not.toContain(repo);
  });

  it('the built command lists --out, --json and --issue in --help and needs no language pack', () => {
    const r = runCli(['bug-report', '--help']);
    expect(r.status).toBe(0);
    for (const flag of ['--out', '--json', '--issue']) expect(r.stdout).toContain(flag);
    const real = runCli(['bug-report', '--repo', repo], { env: { ...process.env, C4MP_USER_DIR: path.join(tmp, 'user') } });
    expect(real.status).toBe(0);
    expect(real.stdout).toContain('# c4mp bug report');
  });
});
