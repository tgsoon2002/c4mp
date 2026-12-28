// b1410 (R11): `c4mp release mark` changes one line of plan/release-marks.txt, on a temp repo.

import * as fs from 'fs';
import * as path from 'path';
import { initProject } from '../src/init';
import { tryResolveProject } from '../src/outputs';
import { releaseMarksFile } from '../src/release/readLocal';
import { openProject } from '../src/scan/project';
import { setReleaseMark } from '../src/services/releaseMarks';
import { git, gitCommit, gitInit } from './helpers/gitRepo';
import { runCli } from './helpers/runCli';
import { makeTree, tmpDir } from './helpers/tmp';

jest.setTimeout(60000);

const NOTES = '# Changes\n\n## Unreleased\n\n- soon (b1)\n\n## 1.0.0 (2026-01-01)\n\n- shipped (b2)\n';
const item = (id: string, more: object = {}) => ({ id, title: `title ${id}`, kind: 'task', status: 'done', ...more });
const BOARD = JSON.stringify({
  schemaVersion: 1,
  boards: [
    { id: 'work', name: 'Work', items: [item('b1', { closed: '2026-02-01' }), item('b2', { closed: '2025-12-30' }), item('b4', { status: 'planned' }), item('b10', { closed: '2026-02-02' })] },
    { id: 'releases', name: 'Releases', items: [item('b3', { title: 'Autumn', status: 'planned', due: '2026-09-01' }), item('b5', { title: '2.0.0', status: 'planned', dependsOn: ['b1'] })] },
  ],
}, null, 2) + '\n';

let repo: string;
let file: string;

beforeAll(() => {
  repo = gitInit(tmpDir('c4mp-relmark-'));
  git(repo, ['checkout', '-q', '-b', 'main']);
  initProject(repo);
  makeTree(repo, { 'CHANGELOG.md': NOTES });
  const dir = path.join(tryResolveProject(repo)!.projectDir, 'board');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'board.json'), BOARD);
  const configFile = path.join(repo, '.c4mp', 'config.json');
  const config = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : {};
  fs.writeFileSync(configFile, JSON.stringify({ ...config, releases: { targets: [{ id: 'tap', kind: 'homebrew-tap', where: 'o/tap' }] } }, null, 2));
  gitCommit(repo, 'release 1.0.0', { date: '2026-01-01T10:00:00+00:00' });
  makeTree(repo, { 'a.txt': 'a' });
  gitCommit(repo, 'b4: first step', { date: '2026-02-03T10:00:00+00:00' });
  const opened = openProject(repo, {});
  file = releaseMarksFile(repo, opened.config, opened.project)!;
});

beforeEach(() => fs.rmSync(file, { force: true }));

const mark = (release: string, ref: string, value: 'in' | 'skip' | 'clear', yes = true) =>
  setReleaseMark(repo, { release, item: ref, mark: value }, { yes });
const text = () => fs.readFileSync(file, 'utf8');

describe('setReleaseMark', () => {
  it('a dry run shows the diff and the .gitattributes hint and writes nothing', () => {
    const r = mark('next', 'b1', 'skip', false);
    expect(r).toMatchObject({ ok: true, dryRun: true, written: false });
    expect(r.files[0].diff).toContain('+next b1 skip');
    expect(r.notes.join('\n')).toContain('release-marks.txt merge=union');
    expect(fs.existsSync(file)).toBe(false);
  });

  it('a new file gets the header line; the hint is not printed again', () => {
    expect(mark('next', 'b1', 'skip').written).toBe(true);
    expect(text()).toMatch(/^# C4MP release marks: [^\n]*\nnext b1 skip\n$/);
    expect(mark('next', 'b10', 'in').notes).toEqual([]);
  });

  it('add, replace and clear keep every other line and note byte for byte', () => {
    const own = '# mine\r\n\r\n  next   b1   skip   # waits for  the spec\r\nnext b10 in # ten\r\nnot a mark\r\n2.0.0 b1 skip';
    fs.writeFileSync(file, own);
    mark('next', 'b1', 'in');
    expect(text()).toBe(own.replace('b1   skip', 'b1   in'));
    fs.writeFileSync(file, own);
    mark('next', 'target:tap', 'skip');
    expect(text()).toBe(own.replace('2.0.0 b1 skip', '2.0.0 b1 skip\r\nnext target:tap skip\r\n'));
    mark('next', 'target:tap', 'clear');
    expect(text()).toBe(own + '\r\n');
    mark('next', 'b10', 'clear');
    expect(text()).toBe(own.replace('next b10 in # ten\r\n', '') + '\r\n');
  });

  it('a new line goes in sorted place; the last of two lines wins and clear removes both', () => {
    fs.writeFileSync(file, 'next b10 skip\n');
    mark('next', 'b1', 'skip');
    mark('2.0.0', 'b1', 'skip');
    expect(text()).toBe('2.0.0 b1 skip\nnext b1 skip\nnext b10 skip\n');
    fs.writeFileSync(file, 'next b1 in # a\nnext b1 in # b\n');
    mark('next', 'b1', 'skip');
    expect(text()).toBe('next b1 in # a\nnext b1 skip # b\n');
    mark('next', 'b1', 'clear');
    expect(text()).toBe('');
  });

  it('the same mark again, and clear without a mark line, change nothing', () => {
    for (const ref of ['b1', 'b2', 'target:gone']) {
      expect(mark('next', ref, 'clear')).toMatchObject({ ok: true, written: false, files: [], notes: ['nothing to clear'] });
    }
    expect(fs.existsSync(file)).toBe(false);
    mark('next', 'b1', 'skip');
    expect(mark('next', 'b1', 'skip')).toMatchObject({ written: false, notes: ['nothing to change'] });
  });

  it('clear removes the stale mark of an item or target the release does not list; in and skip stay refused', () => {
    fs.writeFileSync(file, '# mine\nnext b1 skip # keep\nnext b2 skip\nnext target:gone skip\n1.0.0 b2 skip\n');
    expect(mark('next', 'b2', 'in').ok).toBe(false);
    for (const ref of ['b2', 'target:gone']) {
      expect(mark('next', ref, 'clear')).toMatchObject({ ok: true, written: true, notes: ['removed a mark for an item not in release next'] });
    }
    expect(text()).toBe('# mine\nnext b1 skip # keep\n1.0.0 b2 skip\n');
  });

  it('clear removes the line of a release that is released or gone, and says which', () => {
    fs.writeFileSync(file, '# mine\n1.0.0 b2 skip\n9.9.9 b1 skip\nnext b1 skip\n');
    expect(mark('v1.0.0', 'b2', 'in').error?.message).toBe('release mark: release 1.0.0 is already released');
    expect(mark('9.9.9', 'b1', 'in').error?.message).toContain("no release '9.9.9'");
    expect(mark('v1.0.0', 'b2', 'clear')).toMatchObject({ ok: true, written: true, notes: ['removed a mark for release 1.0.0, which is already released'] });
    expect(mark('9.9.9', 'b1', 'clear')).toMatchObject({ ok: true, written: true, notes: ['removed a mark for release 9.9.9: no such release'] });
    expect(text()).toBe('# mine\nnext b1 skip\n');
    // without a line to remove, the refusals stay
    expect(mark('1.0.0', 'b2', 'clear').error?.message).toBe('release mark: release 1.0.0 is already released');
    expect(mark('9.9.9', 'b1', 'clear').error?.message).toContain("no release '9.9.9'");
  });

  it('refuses an item the release does not list, with the exact text', () => {
    expect(mark('next', 'b2', 'skip').error?.message)
      .toBe("release mark: b2 is not in release next; 'c4mp release show next' lists its items");
    expect(mark('v2.0.0', 'b10', 'skip').error?.message)
      .toBe("release mark: b10 is not in release 2.0.0; 'c4mp release show 2.0.0' lists its items");
    expect(fs.existsSync(file)).toBe(false);
  });

  it('refuses a past release, a release without a version and an unknown one', () => {
    expect(mark('1.0.0', 'b2', 'skip').error?.message).toBe('release mark: release 1.0.0 is already released');
    expect(mark('b3', 'target:tap', 'skip').error?.message).toContain('release board:b3 has no version yet');
    expect(mark('9.9.9', 'b1', 'skip').error?.message).toContain("no release '9.9.9'");
    expect(fs.existsSync(file)).toBe(false);
  });

  it('a mentioned item may be marked, with a note', () => {
    const r = mark('next', 'b4', 'skip');
    expect(r.written).toBe(true);
    expect(r.notes).toContain('b4 is not done yet; the mark takes effect once it is done');
  });

  it('a target mark takes only an id of releases.targets', () => {
    expect(mark('next', 'target:nope', 'skip').error?.message).toBe('release mark: target:nope is not in releases.targets (ids: tap)');
    expect(mark('b5', 'target:tap', 'skip').written).toBe(true);
    expect(text()).toContain('\n2.0.0 target:tap skip\n');
  });
});

describe('c4mp release mark', () => {
  it('dry run without --yes, writes with it, and release show reads the mark', () => {
    const dry = runCli(['release', 'mark', 'next', 'b1', 'skip', '--repo', repo]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain('+next b1 skip');
    expect(dry.stdout).toContain('dry run: nothing written. Add --yes to apply.');
    expect(fs.existsSync(file)).toBe(false);
    expect(runCli(['release', 'mark', 'next', 'b1', 'skip', '--repo', repo, '--yes']).stdout).toContain('written: ');
    expect(runCli(['release', 'show', 'next', '--repo', repo]).stdout).toContain('[notes, branch]  skip');
  });

  it('a refusal and a bad mark word: exit 1 and the error line', () => {
    const refused = runCli(['release', 'mark', 'next', 'b2', 'skip', '--repo', repo]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("release mark: b2 is not in release next; 'c4mp release show next' lists its items");
    const bad = runCli(['release', 'mark', 'next', 'b1', 'out', '--repo', repo]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("'out' is not in, skip or clear");
  });

  it.each([['a git repo', true], ['a plain folder', false]])('%s without .c4mp: refused, points to init, creates nothing', (_n, isGit) => {
    const bare = tmpDir('c4mp-relmark-bare-');
    if (isGit) gitInit(bare);
    makeTree(bare, { 'CHANGELOG.md': NOTES });
    for (const value of ['skip', 'clear']) {
      const r = runCli(['release', 'mark', 'next', 'b1', value, '--repo', bare, '--yes']);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`run: c4mp init --repo ${bare}`);
    }
    expect(fs.existsSync(path.join(bare, '.c4mp'))).toBe(false);
  });
});
