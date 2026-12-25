import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';
import { errorText, rawFsErrorText } from '../src/util/text';
import { thrownOutcome } from '../src/query/guardedWrite';

// b1114 / b1097: a raw Node fs error never reaches a person: `cannot <verb> <path>: <reason> (<CODE>)`, one place (errorText).

function fsError(code: string, syscall: string, p: string | undefined): Error {
  const err = new Error(`${code}: raw node text, ${syscall} '${p}'`) as NodeJS.ErrnoException;
  err.code = code;
  err.syscall = syscall;
  if (p !== undefined) err.path = p;
  return err;
}

describe('rawFsErrorText / errorText (b1114)', () => {
  it.each([
    ['EACCES', 'mkdir', 'cannot write /x/a: permission denied (EACCES)'],
    ['EPERM', 'rename', 'cannot write /x/a: permission denied (EPERM)'],
    ['EROFS', 'open', 'cannot access /x/a: read-only file system (EROFS)'],
    ['ENOSPC', 'write', 'cannot write /x/a: disk full (ENOSPC)'],
    ['EDQUOT', 'write', 'cannot write /x/a: disk quota exceeded (EDQUOT)'],
    ['EISDIR', 'read', 'cannot read /x/a: it is a folder (EISDIR)'],
    ['ENOTDIR', 'mkdir', 'cannot write /x/a: a part of the path is not a folder (ENOTDIR)'],
    ['EMFILE', 'open', 'cannot access /x/a: too many open files (EMFILE)'],
  ])('%s from %s -> %s', (code, syscall, text) => {
    const err = fsError(code, syscall, '/x/a');
    expect(rawFsErrorText(err)).toBe(text);
    expect(errorText(err)).toBe(text);
    expect(thrownOutcome(err)).toEqual({ error: text, reasons: [] });
  });

  it('leaves other errors alone: no syscall or path (already worded), ENOENT, plain Error, non-Error', () => {
    const worded = Object.assign(new Error('cannot write /x/a: permission denied'), { code: 'EACCES' });
    expect(errorText(worded)).toBe('cannot write /x/a: permission denied');
    expect(rawFsErrorText(fsError('ENOENT', 'open', '/x/a'))).toBeNull();
    expect(rawFsErrorText(fsError('EACCES', 'open', undefined))).toBeNull();
    expect(errorText(new Error('boom'))).toBe('boom');
    expect(rawFsErrorText('EACCES')).toBeNull();
  });
});

const asRoot = process.getuid?.() === 0;

(asRoot ? describe.skip : describe)('read-only folders through the CLI (b1114, b1097)', () => {
  let repo: string;
  const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-b1114-'));
    fs.mkdirSync(path.join(repo, '.git'));
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'package.json'), '{"name": "rofix"}\n');
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    const plan = path.join(repo, '.c4mp', 'projects', 'rofix', 'plan');
    fs.mkdirSync(plan, { recursive: true });
    fs.writeFileSync(path.join(plan, 'architecture.c4'),
      `model {\n  app = system 'App' {\n    api = container 'API' {\n      orders = component 'Orders' {\n        link ../../../../src/\n      }\n    }\n  }\n}\n`);
    expect(runCli(['board', 'add', '--repo', repo, '--title', 'T', '--kind', 'task', '--yes']).status).toBe(0);
  }, SPAWN_TIMEOUT_MS);

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  /** chmod -R a-w (or back to writable) of a folder. */
  const setWritable = (dir: string, writable: boolean): void => {
    if (writable) fs.chmodSync(dir, 0o755);
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) setWritable(path.join(dir, e.name), writable);
      else fs.chmodSync(path.join(dir, e.name), writable ? 0o644 : 0o444);
    }
    if (!writable) fs.chmodSync(dir, 0o555);
  };

  /** Runs `args` with `dir` read-only; the whole stderr must be one coded `cannot ...: permission denied` line, exit 1. */
  const expectDenied = (dir: string, recursive: boolean, args: string[], stderrPattern: RegExp): void => {
    if (recursive) setWritable(dir, false); else fs.chmodSync(dir, 0o555);
    try {
      const r = runCli([...args, '--repo', repo]);
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(stderrPattern);
      expect(r.stderr).not.toMatch(/EACCES: permission denied, /);
      expect(r.stderr.trim().split('\n')).toHaveLength(1);
    } finally {
      if (recursive) setWritable(dir, true); else fs.chmodSync(dir, 0o755);
    }
  };

  const c4mp = (): string => path.join(repo, '.c4mp');

  it('view into a read-only repo folder: invalid + cannot write <folder>: permission denied (EACCES)', () => {
    expectDenied(repo, false, ['view'],
      new RegExp(`^error: invalid: cannot write ${escape(path.join(repo, 'C4MP'))}\\S*: permission denied \\(EACCES\\)\\n$`));
  }, SPAWN_TIMEOUT_MS);

  it('config init in a read-only repo folder: invalid + names .c4mprc.json', () => {
    expectDenied(repo, false, ['config', 'init'],
      new RegExp(`^error: invalid: cannot \\w+ ${escape(path.join(repo, '.c4mprc.json'))}: permission denied \\(EACCES\\)\\n$`));
  }, SPAWN_TIMEOUT_MS);

  it('plan add on a read-only .c4mp: rolled-back + cannot write <plan file>: permission denied', () => {
    expectDenied(c4mp(), true, ['plan', 'add', 'component', 'x', '--parent', 'app.api', '--yes'],
      new RegExp(`^error: rolled-back: cannot write ${escape(c4mp())}/\\S+\\.c4: permission denied\\n$`));
  }, SPAWN_TIMEOUT_MS);

  it('board set --yes on a read-only .c4mp: only the coded error, no change preview before it', () => {
    setWritable(c4mp(), false);
    try {
      const r = runCli(['board', 'set', 'b1', '--status', 'done', '--yes', '--repo', repo]);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr).toMatch(new RegExp(`^error: invalid: cannot write ${escape(c4mp())}/\\S+board\\.json: permission denied\\n$`));
    } finally {
      setWritable(c4mp(), true);
    }
  }, SPAWN_TIMEOUT_MS);
});
