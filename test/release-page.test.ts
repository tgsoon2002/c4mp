// b1405 (R6): the local release reader, ViewModel.releases on the page, and the notes and marks files as watched
// inputs, against real temp repos and this repo.

import * as fs from 'fs';
import * as path from 'path';
import { loadBoard } from '../src/board/load';
import { initProject } from '../src/init';
import { tryResolveProject } from '../src/outputs';
import { buildPageModel } from '../src/page/html';
import { buildReleases } from '../src/release/model';
import { parseReleaseNotes } from '../src/release/notes';
import { findReleaseNotes, readLocalReleaseInput } from '../src/release/readLocal';
import { projectInputRoots } from '../src/scan/inputs';
import { openProject } from '../src/scan/project';
import { inputDropReason, inputFilter } from '../src/watch';
import { git, gitCommit, gitInit } from './helpers/gitRepo';
import { makeTree, tmpDir } from './helpers/tmp';

const NOTES = '# Changes\n\n## Unreleased\n\n- soon (b1)\n\n## 1.0.0 (2026-01-01)\n\n- shipped (b2)\n';
const item = (id: string, more: object = {}) => ({ id, title: `title ${id}`, kind: 'task', status: 'done', ...more });
const BOARD = JSON.stringify({
  schemaVersion: 1,
  boards: [
    { id: 'work', name: 'Work', items: [item('b1', { closed: '2026-02-01' }), item('b2', { closed: '2025-12-30' })] },
    { id: 'releases', name: 'Releases', items: [item('b3', { title: 'v1.1.0', status: 'planned', dependsOn: ['b1'] })] },
  ],
}, null, 2) + '\n';

function repoOf(files: Record<string, string>, opts: { commit?: boolean } = {}): string {
  const repo = gitInit(tmpDir('c4mp-relpage-'));
  git(repo, ['checkout', '-q', '-b', 'main']);
  makeTree(repo, { 'src/index.ts': 'export const a = 1;\n' });
  initProject(repo);
  const project = tryResolveProject(repo)!;
  fs.mkdirSync(project.planDir, { recursive: true });
  fs.writeFileSync(path.join(project.planDir, 'arch.c4'), "model {\n  app = system 'App'\n}\n");
  makeTree(repo, files);
  if (opts.commit !== false) gitCommit(repo, 'release 1.0.0', { date: '2026-01-01T10:00:00+00:00' });
  return repo;
}

/** The files of a repo with a board and marks in its project folder. */
function full(opts: { commit?: boolean } = {}): string {
  const repo = repoOf({ 'CHANGELOG.md': NOTES }, { commit: false });
  const project = tryResolveProject(repo)!;
  fs.mkdirSync(path.join(project.projectDir, 'board'), { recursive: true });
  fs.writeFileSync(path.join(project.projectDir, 'board', 'board.json'), BOARD);
  fs.writeFileSync(path.join(project.planDir, 'release-marks.txt'), 'next b1 skip\n');
  if (opts.commit !== false) gitCommit(repo, 'release 1.0.0', { date: '2026-01-01T10:00:00+00:00' });
  return repo;
}

const read = (repo: string) => {
  const { config, project } = openProject(repo);
  return readLocalReleaseInput(repo, config, project, loadBoard(project).data);
};

describe('the page model', () => {
  it('holds the releases: next with marks and branch commits, planned and past; the cut is the heading commit', () => {
    const repo = full();
    makeTree(repo, { 'src/more.ts': 'export const b = 2;\n' });
    const added = gitCommit(repo, 'b2 follow up', { date: '2026-01-03T10:00:00+00:00' });
    const releases = buildPageModel({ repo }).model.releases!;
    expect(releases.branch).toBe('main');
    expect(releases.notesFile).toBe('CHANGELOG.md');
    expect(releases.cut).toMatchObject({ kind: 'notes-commit', date: '2026-01-01' });
    expect(releases.releases.map(r => [r.key, r.status])).toEqual([['next', 'next'], ['1.1.0', 'planned'], ['1.0.0', 'past']]);
    const next = releases.releases[0];
    expect(next.items.find(i => i.ref === 'b1')).toMatchObject({ mark: 'skip', plannedIn: 'b3' });
    expect(next.items.find(i => i.ref === 'b2')!.commits).toEqual([added.slice(0, 8)]);
    expect(releases.problems).toEqual([]);
  });

  it('has no releases key in a repo with no notes, release board or tag', () => {
    const { model } = buildPageModel({ repo: repoOf({}) });
    expect('releases' in model).toBe(false);
  });
});

describe('readLocalReleaseInput', () => {
  it('cuts at a version tag HEAD contains', () => {
    const repo = full();
    git(repo, ['tag', 'v1.0.0']);
    makeTree(repo, { 'src/more.ts': 'export const b = 2;\n' });
    gitCommit(repo, 'after the tag', { date: '2026-01-03T10:00:00+00:00' });
    const input = read(repo);
    expect(input.cut).toMatchObject({ kind: 'tag', ref: 'v1.0.0' });
    expect(input.commits.map(c => c.subject)).toEqual(['after the tag']);
  });

  it('falls back to the release date when the heading is not committed', () => {
    const repo = repoOf({});
    makeTree(repo, { 'CHANGELOG.md': NOTES });
    expect(read(repo).cut).toEqual({ kind: 'date', ref: null, date: '2026-01-01' });
  });

  it('a repo without commits keeps the notes, has no branch part and says why', () => {
    const out = buildReleases(read(full({ commit: false })))!;
    expect(out).toMatchObject({ branch: null, cut: { kind: 'none' }, commitsLeft: 0 });
    expect(out.releases.map(r => r.key)).toContain('1.0.0');
    expect(out.problems).toEqual([expect.stringContaining('git history not read')]);
  });

  it('a folder that is no git work tree has no branch part and no message', () => {
    const dir = tmpDir('c4mp-relpage-nogit-');
    makeTree(dir, { 'CHANGELOG.md': NOTES, '.c4mp/config.json': '{}' });
    const input = read(dir);
    expect(input).toMatchObject({ branch: null, commits: [], problems: [] });
  });

  it('a configured notes file that is missing is a problem; notes: null turns the file off', () => {
    const repo = repoOf({ 'CHANGELOG.md': NOTES });
    const project = tryResolveProject(repo);
    const { config } = openProject(repo);
    const missing = readLocalReleaseInput(repo, { ...config, releases: { notes: 'NEWS.md' } }, project, null);
    expect(missing.problems).toEqual(['releases.notes: NEWS.md is not a file']);
    expect(readLocalReleaseInput(repo, { ...config, releases: { notes: null } }, project, null).notes).toBeNull();
  });

  it('findReleaseNotes looks in the folder that holds .c4mp first, then in the scan root', () => {
    const anchor = tmpDir('c4mp-relpage-notes-');
    const scan = path.join(anchor, 'app');
    makeTree(anchor, { 'app/CHANGELOG.md': 'x' });
    expect(findReleaseNotes(anchor, scan)).toBe(path.join(scan, 'CHANGELOG.md'));
    makeTree(anchor, { 'HISTORY.md': 'x' });
    expect(findReleaseNotes(anchor, scan)).toBe(path.join(anchor, 'HISTORY.md'));
  });

  it('this repo: one past release for every version heading of Project/CHANGELOG.md', () => {
    const repo = path.join(__dirname, '..');
    const notes = parseReleaseNotes(fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'), 'CHANGELOG.md');
    const versions = notes.releases.filter(r => r.version !== null).map(r => r.version!);
    const out = buildReleases(read(repo))!;
    expect(out.notesFile).toBe('CHANGELOG.md');
    const past = out.releases.filter(r => r.status === 'past').map(r => r.key);
    expect(past).toEqual(expect.arrayContaining(versions));
    expect(versions.length).toBeGreaterThan(10);
  });
});

describe('watched inputs', () => {
  it('takes the marks file and a release notes file, also one made later', () => {
    const repo = repoOf({});
    const project = tryResolveProject(repo)!;
    const { config } = openProject(repo);
    const roots = projectInputRoots(repo, config);
    const filter = inputFilter(repo, config);
    const seen = (file: string): boolean => roots.some(r => inputDropReason(r, file, filter) === null);
    expect(seen(path.join(project.planDir, 'release-marks.txt'))).toBe(true);
    expect(seen(path.join(repo, 'CHANGELOG.md'))).toBe(true);
    expect(seen(path.join(repo, 'notes.txt'))).toBe(false);
    expect(seen(path.join(project.planDir, 'other.txt'))).toBe(false);
  });
});
