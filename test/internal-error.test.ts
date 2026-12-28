import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { reportInternalError } from '../src/cli/common';
import { resetLogCache } from '../src/log';
import { readLastError } from '../src/services/bugReport';
import { resolvePaths } from '../src/paths';

describe('reportInternalError (b771)', () => {
  let tmp: string;
  let repo: string;
  let spy: jest.SpyInstance;
  const keys = ['C4MP_DEBUG', 'C4PM_DEBUG', 'C4MP_USER_DIR', 'C4PM_USER_DIR'];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of keys) { saved[k] = process.env[k]; delete process.env[k]; }
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-interr-')));
    repo = path.join(tmp, 'repo');
    fs.mkdirSync(path.join(repo, '.c4mp'), { recursive: true });
    fs.mkdirSync(resolvePaths(repo).projectDir, { recursive: true });
    process.env.C4MP_USER_DIR = path.join(tmp, 'user');
    spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    spy.mockRestore();
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    resetLogCache();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const printed = (): string[] => spy.mock.calls.map((c) => String(c[0]));
  const argv = (): string[] => ['node', 'cli.js', 'show', '--repo', repo];

  it('one line with the version, one line with the report hint, no stack, returns 1', () => {
    expect(reportInternalError(new Error('boom'), argv())).toBe(1);
    const lines = printed();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^c4mp \d+\.\d+\.\d+: internal error: boom$/);
    expect(lines[1]).toMatch(/^please report it: run c4mp bug-report \(version \d+\.\d+\.\d+\)$/);
  });

  it('a message over 300 characters is cut in the printed line (b1398)', () => {
    reportInternalError(new Error('x'.repeat(1000)), argv());
    expect(printed()[0]).toBe(`${printed()[0].split(': internal error: ')[0]}: internal error: ${'x'.repeat(300)}`);
  });

  it.each(['C4MP_DEBUG', 'C4PM_DEBUG'])('%s=* adds the stack', (name) => {
    process.env[name] = '*';
    reportInternalError(new Error('boom'), argv());
    expect(printed().length).toBe(3);
    expect(printed()[2]).toContain('Error: boom');
    expect(printed()[2]).toContain('at ');
  });

  it('message with the repo path, a path outside, and a token is cleaned; first message line only', () => {
    reportInternalError(new Error(`bad ${repo}/a.ts and /etc/passwd ghp_abcdefghijklmnopqrstuvwxyz0123456789\nsecond line`), argv());
    expect(printed()[0]).toMatch(/^c4mp \d+\.\d+\.\d+: internal error: bad <repo>\/a\.ts and <path> <redacted>$/);
    expect(printed().join('\n')).not.toContain('second line');
  });

  it('records the last error in the project data folder, redacted', () => {
    reportInternalError(new Error(`x ${repo}/s.ts`), argv());
    const rec = readLastError(repo);
    expect(rec?.message).toBe('x <repo>/s.ts');
    expect(rec?.argv).toEqual(['show', '--repo', '<repo>']);
    expect(rec?.stack).not.toContain(repo);
  });

  it('a thrown non-Error value works', () => {
    expect(reportInternalError('plain', ['node', 'cli.js', '--repo=' + repo])).toBe(1);
    expect(printed()[0]).toMatch(/internal error: plain$/);
  });
});
