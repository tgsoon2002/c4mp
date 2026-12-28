// b1406 (R7): `c4mp release list|show` and the MCP tool release_list, on a temp repo with notes and a releases board.

import * as fs from 'fs';
import * as path from 'path';
import { EditError } from '../src/edit/errors';
import { initProject } from '../src/init';
import { buildTools } from '../src/mcp/tools';
import { tryResolveProject } from '../src/outputs';
import { listReleases, showRelease } from '../src/query/release';
import { git, gitCommit, gitInit } from './helpers/gitRepo';
import { runCli } from './helpers/runCli';
import { makeTree, tmpDir } from './helpers/tmp';

jest.setTimeout(60000);

const NOTES = '# Changes\n\n## Unreleased\n\n### Added\n- soon (b1)\n\n## 1.0.0 (2026-01-01)\n\n- shipped (b2)\n';
const item = (id: string, more: object = {}) => ({ id, title: `title ${id}`, kind: 'task', status: 'done', ...more });
const BOARD = JSON.stringify({
  schemaVersion: 1,
  boards: [
    { id: 'work', name: 'Work', items: [item('b1', { closed: '2026-02-01' }), item('b2', { closed: '2025-12-30' })] },
    { id: 'releases', name: 'Releases', items: [item('b3', { title: 'Autumn', status: 'planned', due: '2026-09-01' })] },
  ],
}, null, 2) + '\n';

function repoOf(files: Record<string, string>, board: string | null): string {
  const repo = gitInit(tmpDir('c4mp-relcli-'));
  git(repo, ['checkout', '-q', '-b', 'main']);
  initProject(repo);
  makeTree(repo, files);
  if (board !== null) {
    const dir = path.join(tryResolveProject(repo)!.projectDir, 'board');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'board.json'), board);
  }
  gitCommit(repo, 'release 1.0.0', { date: '2026-01-01T10:00:00+00:00' });
  return repo;
}

let repo: string;
beforeAll(() => { repo = repoOf({ 'CHANGELOG.md': NOTES }, BOARD); });

const mcp = async (dir: string, args: Record<string, unknown>) => {
  const tool = buildTools(dir, {}).find(t => t.name === 'release_list')!;
  const reply = (await tool.handler(args)) as { content: { text: string }[]; isError?: boolean };
  return { body: reply.content[0].text, isError: reply.isError === true };
};

describe('listReleases and showRelease', () => {
  it('lists next, planned and past; show finds a version with v, next and a releases-board id', () => {
    expect(listReleases(repo, {})!.releases.map(r => r.key)).toEqual(['next', 'board:b3', '1.0.0']);
    expect(showRelease(repo, {}, 'v1.0.0')).toMatchObject({ key: '1.0.0', status: 'past', notesFile: 'CHANGELOG.md', problems: [] });
    expect(showRelease(repo, {}, 'next')).toMatchObject({ key: 'next', branch: 'main', cut: { kind: 'notes-commit' } });
    expect(showRelease(repo, {}, 'b3')).toMatchObject({ key: 'board:b3', title: 'Autumn' });
    const none = showRelease(repo, {}, '9.9.9') as EditError;
    expect(none).toBeInstanceOf(EditError);
    expect(none.candidates).toEqual(['next', 'board:b3', '1.0.0']);
  });

  it('a board file that does not parse is a problem, and an error when nothing else gives a release', () => {
    expect(listReleases(repoOf({ 'CHANGELOG.md': NOTES }, '{ nope'), {})!.problems[0]).toContain('board.json');
    expect(() => listReleases(repoOf({}, '{ nope'), {})).toThrow(/board\.json/);
  });
});

describe('c4mp release', () => {
  it('list: one line per release; show: notes sections and items with ids', () => {
    const list = runCli(['release', 'list', '--repo', repo]);
    expect(list.status).toBe(0);
    expect(list.stdout.trimEnd().split('\n')).toEqual([
      'next      next     -           1 in, 0 skip',
      'board:b3  planned  2026-09-01  0 in, 0 skip  Autumn',
      '1.0.0     past     2026-01-01  1 item',
    ]);
    const next = runCli(['release', 'show', 'next', '--repo', repo]).stdout;
    expect(next).toContain('branch: main  since: notes-commit ');
    expect(next).toContain('Added\n  - soon (b1)');
    expect(next).toContain('  b1  done  title b1  [notes, branch]');
    expect(next).toContain('\nitems (1 in, 0 skip):\n  b1');
    expect(runCli(['release', 'show', '1.0.0', '--repo', repo]).stdout).toContain('\nitems (1):\n');
  });

  it('a not-done item that a commit names is counted and listed apart', () => {
    const board = JSON.stringify({
      schemaVersion: 1,
      boards: [{ id: 'work', name: 'Work', items: [item('b4', { status: 'planned' })] }],
    });
    const other = repoOf({ 'CHANGELOG.md': NOTES }, board);
    makeTree(other, { 'a.txt': 'a' });
    gitCommit(other, 'b4: first step', { date: '2026-01-02T10:00:00+00:00' });
    expect(runCli(['release', 'list', '--repo', other]).stdout).toContain('0 in, 0 skip, 1 mentioned not done');
    const next = runCli(['release', 'show', 'next', '--repo', other]).stdout;
    expect(next).toMatch(/\nmentioned by commits, not done:\n  b4  planned  title b4  \[branch\]  [0-9a-f]{8}\n/);
  });

  it('show of an unknown release: exit 1 and the not-found line', () => {
    const r = runCli(['release', 'show', '2.0.0', '--repo', repo]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("error: not-found: no release '2.0.0'");
  });

  it('a repo with no releases says so', () => {
    const empty = repoOf({ 'a.txt': 'a' }, null);
    const r = runCli(['release', 'list', '--repo', empty, '--json']);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, command: 'release list', releases: [] });
  });

  it('MCP release_list answers the same JSON as --json, list and one release', async () => {
    for (const [cli, args] of [[['list'], {}], [['show', '1.0.0'], { release: '1.0.0' }]] as const) {
      const r = runCli(['release', ...cli, '--repo', repo, '--json']);
      expect(await mcp(repo, args)).toEqual({ body: r.stdout.trimEnd(), isError: false });
    }
    const bad = await mcp(repo, { release: 'nope' });
    expect(bad.isError).toBe(true);
    expect(JSON.parse(bad.body)).toMatchObject({ ok: false, command: 'release show', error: { code: 'not-found' } });
  });
});
