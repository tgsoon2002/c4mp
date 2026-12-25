import * as fs from 'fs';
import * as path from 'path';
import { boardFileFor, loadBoard } from '../src/board/load';
import { resolvePaths } from '../src/paths';
import { initProject } from '../src/init';
import type { ProjectPaths } from '../src/types';
import { listing, makeTree, tmpDir } from './helpers/tmp';
import { oneBoardFile, rawBoardItem } from './helpers/boardItems';

/** An initialised repo; `board` (text) is written as its board file. */
function projectRepo(board?: string): { repo: string; project: ProjectPaths; file: string } {
  const repo = makeTree(tmpDir('c4pm-board-load-'), { 'a.ts': 'export const a = 1;\n' });
  initProject(repo);
  const project = resolvePaths(repo, { anchor: repo });
  const file = boardFileFor(project);
  if (board !== undefined) makeTree(path.dirname(file), { [path.basename(file)]: board });
  return { repo, project, file };
}

const GOOD = JSON.stringify(oneBoardFile([rawBoardItem('b1', { title: 'One' })]));

describe('boardFileFor', () => {
  it('is <projectDir>/board/board.json', () => {
    const p = resolvePaths('/x/repo', { anchor: '/x/repo' });
    expect(boardFileFor(p)).toBe(path.join('/x/repo', '.c4mp', 'projects', 'repo', 'board', 'board.json'));
  });
});

describe('loadBoard', () => {
  it('no project: all null', () => {
    expect(loadBoard(null)).toEqual({ data: null, issues: [], notes: [], duplicates: [], path: null });
  });

  it('project but no board file: all null and nothing is created', () => {
    const { repo, project } = projectRepo();
    const before = listing(repo);
    expect(loadBoard(project)).toEqual({ data: null, issues: [], notes: [], duplicates: [], path: null });
    expect(listing(repo)).toEqual(before);
  });

  it('a board file: parsed, path set', () => {
    const { project, file } = projectRepo(GOOD);
    const r = loadBoard(project);
    expect(r.issues).toEqual([]);
    expect(r.path).toBe(file);
    expect(r.data!.boards[0].items[0].id).toBe('b1');
  });

  it('a broken board file: data null, issues, path set', () => {
    const { project, file } = projectRepo('{ nope');
    const r = loadBoard(project);
    expect(r.data).toBeNull();
    expect(r.issues).toHaveLength(1);
    expect(r.path).toBe(file);
  });

  const unreadable = process.platform === 'win32' || (process.getuid && process.getuid() === 0) ? it.skip : it;
  unreadable('an unreadable file: data null and one issue with the error message', () => {
    const { project, file } = projectRepo(GOOD);
    fs.chmodSync(file, 0o000);
    try {
      const r = loadBoard(project);
      expect(r.data).toBeNull();
      expect(r.issues).toHaveLength(1);
      expect(r.issues[0].message).toMatch(/cannot read .*EACCES/);
      expect(r.path).toBe(file);
    } finally {
      fs.chmodSync(file, 0o644);
    }
  });
});
