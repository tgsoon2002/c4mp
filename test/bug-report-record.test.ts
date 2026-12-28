import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readLastError, recordLastError, redactText } from '../src/services/bugReport';
import { resolvePaths } from '../src/paths';
import pkg from '../package.json';

const ROOTS = { repo: '/Users/x/secret/proj', home: '/Users/x' };

describe('redactText (b772)', () => {
  it.each([
    ['/Users/x/secret/proj/a.ts', '<repo>/a.ts'],
    ['/Users/x/other/b.ts', '~/other/b.ts'],
    ['/etc/passwd', '<path>'],
    ['C:\\Users\\x\\f.ts', '<path>'],
    ['ghp_' + 'a'.repeat(36), '<redacted>'],
    ['github_pat_' + 'B'.repeat(30), '<redacted>'],
    ['sk-' + 'x'.repeat(24), '<redacted>'],
    ['Bearer abc.def', '<redacted>'],
    ['token=abc123', '<redacted>'],
    ['PASSWORD=hunter2', '<redacted>'],
    ['plain text, a/b and https://github.com/x/y', 'plain text, a/b and https://github.com/x/y'],
    ['/Users/x/secret/proj2/c.ts', '~/secret/proj2/c.ts'],
    ['', ''],
  ])('%s', (input, expected) => expect(redactText(input, ROOTS)).toBe(expected));

  it('hostile line: path, token and a stack frame in one text', () => {
    const out = redactText(`fail at (/Users/x/secret/proj/src/x.ts:10:5) read /private/etc/hosts with Bearer zzz token=q`, ROOTS);
    expect(out).toBe('fail at (<repo>/src/x.ts:10:5) read <path> with <redacted> <redacted>');
  });
});

describe('recordLastError / readLastError (b772)', () => {
  let tmp: string;
  let repo: string;
  let userDirPath: string;
  const saved = { a: process.env.C4MP_USER_DIR, b: process.env.C4PM_USER_DIR };
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-bugrec-')));
    repo = path.join(tmp, 'repo');
    userDirPath = path.join(tmp, 'user');
    fs.mkdirSync(path.join(repo, '.c4mp'), { recursive: true });
    process.env.C4MP_USER_DIR = userDirPath;
    delete process.env.C4PM_USER_DIR;
  });
  afterEach(() => {
    if (saved.a === undefined) delete process.env.C4MP_USER_DIR; else process.env.C4MP_USER_DIR = saved.a;
    if (saved.b === undefined) delete process.env.C4PM_USER_DIR; else process.env.C4PM_USER_DIR = saved.b;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const makeProject = (): void => {
    fs.mkdirSync(resolvePaths(repo).projectDir, { recursive: true });
  };

  it('writes data/last-error.json with the 7 keys, no absolute path, mode 0600', () => {
    makeProject();
    const err = new Error(`boom at ${repo}/src/a.ts and /etc/passwd ghp_${'a'.repeat(36)}`);
    const file = recordLastError(repo, err, ['node', '/x/cli.js', 'show', `${repo}/src/a.ts`]);
    expect(file).toBe(path.join(resolvePaths(repo).dataDir, 'last-error.json'));
    const rec = JSON.parse(fs.readFileSync(file as string, 'utf8'));
    expect(Object.keys(rec).sort()).toEqual(['argv', 'message', 'node', 'os', 'stack', 'time', 'version']);
    expect(rec.version).toBe(pkg.version);
    expect(rec.argv).toEqual(['show', '<repo>/src/a.ts']);
    expect(rec.message).toBe('boom at <repo>/src/a.ts and <path> <redacted>');
    expect(rec.stack).not.toContain(repo);
    expect(rec.stack.split('\n').length).toBeLessThanOrEqual(30);
    if (process.platform !== 'win32') expect(fs.statSync(file as string).mode & 0o777).toBe(0o600);
  });

  it('no project folder: the personal folder; user dir off: null and nothing written', () => {
    const file = recordLastError(repo, new Error('x'), ['node', 'cli']);
    expect(file).toBe(path.join(userDirPath, 'last-error.json'));
    expect(fs.existsSync(file as string)).toBe(true);
    process.env.C4MP_USER_DIR = 'off';
    fs.rmSync(userDirPath, { recursive: true });
    expect(recordLastError(repo, new Error('x'), ['node', 'cli'])).toBeNull();
    expect(fs.existsSync(userDirPath)).toBe(false);
    expect(recordLastError(null, new Error('x'), [])).toBeNull();
  });

  it('unwritable target (data path is a file): null, no throw', () => {
    makeProject();
    fs.writeFileSync(resolvePaths(repo).dataDir, 'not a folder');
    expect(recordLastError(repo, new Error('x'), ['node', 'cli'])).toBeNull();
  });

  it('readLastError: round trip, project first then personal; bad JSON and wrong shape give null', () => {
    makeProject();
    expect(readLastError(repo)).toBeNull();
    const file = recordLastError(repo, 'plain string', ['node', 'cli', 'a']) as string;
    expect(readLastError(repo)).toMatchObject({ message: 'plain string', argv: ['a'], version: pkg.version });
    fs.writeFileSync(file, '{not json');
    expect(readLastError(repo)).toBeNull();
    fs.writeFileSync(file, JSON.stringify({ version: 1 }));
    expect(readLastError(repo)).toBeNull();
    fs.rmSync(file);
    fs.mkdirSync(userDirPath, { recursive: true });
    recordLastError(null, new Error('personal'), ['node', 'cli']);
    expect(readLastError(repo)?.message).toBe('personal');
  });
});

describe('redactText gaps closed by QA', () => {
  const clean = (s: string): string => redactText(s, { repo: '/tmp/r', home: '/Users/me' });
  it('emails, url credentials, file urls and more token shapes', () => {
    expect(clean('mail someone@example.com')).toBe('mail <email>');
    expect(clean('DB postgres://u:pw@host/db')).toBe('DB postgres://<redacted>@host/db');
    expect(clean('open file:///opt/private/a.txt')).toBe('open <path>');
    for (const t of ['AKIAIOSFODNN7EXAMPLE', `npm_${'b'.repeat(36)}`, 'xoxb-1234567890-abcdef', 'eyJhbGciOiJIUzI1.eyJzdWIiOiIxIn0.abc', `gho_${'c'.repeat(30)}`]) {
      expect(clean(`x ${t} y`)).toBe('x <redacted> y');
    }
    expect(clean('PASSWORD: hunter2 ok')).toBe('<redacted> ok');
  });
});
