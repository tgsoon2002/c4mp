import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { checkOpenRequest, isInsideRepo, leavesRepo, otherColumn, resolveOpenAt } from '../editors/vscode/src/openSource';

let repo = '';
let outside = '';
const real = (p: string): string => fs.realpathSync(p);
const exists = (p: string): boolean => fs.existsSync(p);
const open = (file: unknown, line: unknown = 1, extra: Record<string, unknown> = {}) => checkOpenRequest({ c4mp: 'open', file, line, ...extra }, repo, real, exists);

beforeAll(() => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-open-')));
  repo = path.join(base, 'repo');
  outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(repo, 'a'), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(repo, 'a', 'x.ts'), 'x\n');
  fs.writeFileSync(path.join(repo, 'b.ts'), 'b\n');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 's\n');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(repo, 'link.txt'));
});

describe('checkOpenRequest', () => {
  it('a good request', () => {
    expect(open('a/x.ts', 12)).toEqual({ file: 'a/x.ts', line: 12 });
  });
  it('a/../b.ts inside the repo is allowed', () => {
    expect(open('a/../b.ts', 1)).toEqual({ file: 'b.ts', line: 1 });
  });
  it('outside paths are refused', () => {
    expect(open('../../etc/passwd')).toEqual({ error: "'../../etc/passwd' is outside the project" });
    expect(open('../outside/secret.txt')).toEqual({ error: "'../outside/secret.txt' is outside the project" });
  });
  it('absolute refused', () => {
    expect(open(path.join(repo, 'b.ts'))).toEqual({ error: 'file must be relative to the project' });
    expect(open('/etc/passwd')).toEqual({ error: 'file must be relative to the project' });
  });
  it('a symlink pointing outside is refused', () => {
    expect(open('link.txt')).toEqual({ error: "'link.txt' is outside the project" });
  });
  it('bad lines are refused', () => {
    for (const line of [0, 1.5, '3', -1, NaN]) {
      const r = open('b.ts', line);
      expect('error' in r).toBe(true);
    }
    expect(open('b.ts', 0)).toEqual({ error: 'line must be a whole number of 1 or more' });
  });
  it('type exec is refused', () => {
    expect('error' in checkOpenRequest({ c4mp: 'exec', file: 'b.ts', line: 1 }, repo, real, exists)).toBe(true);
    expect('error' in checkOpenRequest(null, repo, real, exists)).toBe(true);
  });
  it('NUL and missing files are refused', () => {
    expect('error' in open('b\0.ts')).toBe(true);
    expect(open('nope.ts')).toEqual({ error: "'nope.ts' does not exist" });
  });
  it('extra keys are accepted and dropped', () => {
    expect(open('b.ts', 2, { cmd: 'rm -rf' })).toEqual({ file: 'b.ts', line: 2 });
  });
});

describe('resolveOpenAt (side views: Architecture / board opens)', () => {
  it('a real file inside the repo resolves to an absolute path', () => {
    expect(resolveOpenAt(repo, 'a/x.ts', 3, real, exists)).toEqual({ path: path.join(repo, 'a', 'x.ts'), line: 3 });
  });
  it('lexical escapes and a symlink pointing outside are refused', () => {
    expect(resolveOpenAt(repo, '../outside/secret.txt', 1, real, exists)).toBeNull();
    expect(resolveOpenAt(repo, 'link.txt', 1, real, exists)).toBeNull();
    expect(resolveOpenAt(repo, 'nope.ts', 1, real, exists)).toBeNull();
  });
});

describe('containment helpers (a name starting with two dots is not an escape)', () => {
  it('leavesRepo', () => {
    expect(leavesRepo('..')).toBe(true);
    expect(leavesRepo('../x')).toBe(true);
    expect(leavesRepo('..x')).toBe(false);
    expect(leavesRepo('..x/y')).toBe(false);
    expect(leavesRepo('a/b')).toBe(false);
  });
  it('isInsideRepo: equality and children yes, sibling with the same prefix no', () => {
    expect(isInsideRepo('/w/repo', '/w/repo')).toBe(true);
    expect(isInsideRepo('/w/repo', '/w/repo/a.ts')).toBe(true);
    expect(isInsideRepo('/w/repo', '/w/repo/..x')).toBe(true);
    expect(isInsideRepo('/w/repo', '/w/repo2/a.ts')).toBe(false);
    expect(isInsideRepo('/w/repo', '/w/other')).toBe(false);
  });
  it('checkOpenRequest accepts a file named ..x', () => {
    fs.writeFileSync(path.join(repo, '..x'), 'x\n');
    expect(open('..x', 1)).toEqual({ file: '..x', line: 1 });
  });
});

describe('otherColumn', () => {
  it('map in column one -> two, else one', () => {
    expect(otherColumn(1)).toBe(2);
    expect(otherColumn(2)).toBe(1);
    expect(otherColumn(3)).toBe(1);
    expect(otherColumn(undefined)).toBe(2);
  });
});
