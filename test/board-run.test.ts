import * as fs from 'fs';
import * as path from 'path';
import { boardForView } from '../src/board/run';
import { boardFileFor } from '../src/board/load';
import { resolvePaths } from '../src/paths';
import { initProject } from '../src/init';
import { tryResolveProject } from '../src/outputs';
import type { Plan } from '../src/types';
import { makeTree, tmpDir } from './helpers/tmp';
import { oneBoardFile, rawBoardItem as item } from './helpers/boardItems';

const TODAY = '2026-10-21';
const UID = '00000000-0000-4000-8000-000000000001';
const PLAN: Plan = {
  files: ['a.c4'],
  elements: [{ id: 'app', kind: 'system', title: 'App', description: null, technology: null, links: [], metadata: { uid: UID }, parent: null, source: { file: 'a.c4', line: 1 } }],
  relations: [],
  issues: [],
};

/** Writes `text` as the board file of the project `repo`; returns repo. */
const withBoard = (repo: string, text: string, project = resolvePaths(repo, { anchor: repo })): string => {
  const file = boardFileFor(project);
  makeTree(path.dirname(file), { [path.basename(file)]: text });
  return repo;
};
function repoWith(boardText: string | null): string {
  const repo = makeTree(tmpDir('c4pm-board-run-'), { 'a.ts': 'export const a = 1;\n' });
  initProject(repo);
  return boardText === null ? repo : withBoard(repo, boardText);
}

const text = (items: object[]) => JSON.stringify(oneBoardFile(items));

/** boardForView with the project of the repo (null without an anchor), as openProject gives it to collectFindings. */
const view = (repo: string, plan: Plan | null) => boardForView(repo, tryResolveProject(repo), plan, TODAY);

describe('boardForView', () => {
  it('no board file: null and no findings', () => {
    expect(view(repoWith(null), PLAN)).toEqual({ data: null, findings: [] });
  });

  it('a repo without a project: null and no findings', () => {
    const bare = tmpDir('c4pm-board-run-bare-');
    expect(view(bare, PLAN)).toEqual({ data: null, findings: [] });
  });

  it('broken board: one board-parse finding, data null', () => {
    const r = view(repoWith('{ not json'), PLAN);
    expect(r.data).toBeNull();
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'warning', rule: 'board-parse', id: 'board.json' });
  });

  it('clean board: data and no findings', () => {
    const r = view(repoWith(text([item('b1', { links: [UID] })])), PLAN);
    expect(r.data?.boards[0].items).toHaveLength(1);
    expect(r.findings).toEqual([]);
  });

  it('dead link is reported', () => {
    const r = view(repoWith(text([item('b1', { links: ['nope'] })])), PLAN);
    expect(r.findings.map((f) => `${f.rule}:${f.id}`)).toEqual(['board-dead-link:b1']);
  });

  it('a partly bad file gives parse findings AND rule findings, sorted', () => {
    const r = view(repoWith(text([item('b1', { links: ['nope'], bogus: 1 })])), PLAN);
    expect(r.data).not.toBeNull();
    expect(r.findings.map((f) => f.rule)).toEqual(['board-dead-link', 'board-parse']);
  });

  it('doc paths are found relative to the folder that holds .c4pm, even when a sub-folder is scanned', () => {
    const root = makeTree(tmpDir('c4pm-board-run-sub-'), { 'docs/spec.md': '# spec\n', 'Project/a.ts': 'export const a = 1;\n' });
    fs.mkdirSync(path.join(root, '.git'));
    const code = path.join(root, 'Project');
    initProject(code);
    withBoard(code, text([item('b1', { docs: [{ path: 'docs/spec.md' }, { path: 'docs/none.md' }] })]), resolvePaths(code));
    const r = view(code, null);
    expect(r.findings.filter((f) => f.rule === 'board-doc-missing').map((f) => f.message)).toEqual([
      "b1: docs[1] path 'docs/none.md' does not exist in the repo",
    ]);
  });

  const twoBoards = (extra: Record<string, unknown> = {}) => JSON.stringify({
    schemaVersion: 1,
    boards: [
      { id: 'main', name: 'Main', items: [item('b3', { title: 'A item' })] },
      { id: 'other', name: 'Other', items: [item('b3', { title: 'B item', ...extra })] },
    ],
  });

  it('a duplicate item id: one critical board-duplicate-id finding naming both titles, no board-parse for it', () => {
    const r = view(repoWith(twoBoards()), PLAN);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'critical', rule: 'board-duplicate-id', id: 'b3' });
    expect(r.findings[0].message).toContain("'A item' (board 'main')");
    expect(r.findings[0].message).toContain("'B item' (board 'other')");
    expect(r.findings[0].message).toContain('renumber b3 --board other');
  });

  it('a duplicate plus an unknown key: board-parse (note) stays, one duplicate finding', () => {
    const r = view(repoWith(twoBoards({ bogus: 1 })), PLAN);
    expect(r.findings.map((f) => f.rule).sort()).toEqual(['board-duplicate-id', 'board-parse']);
    expect(r.findings.filter((f) => f.rule === 'board-parse')[0].message).toMatch(/unknown key 'bogus'/);
    const r2 = view(repoWith(JSON.stringify({
      schemaVersion: 1,
      boards: [{ id: 'main', name: 'Main', items: [item('b3'), item('b3'), item('b4', { bogus: 1 })] }],
    })), PLAN);
    expect(r2.findings.map((f) => f.rule).sort()).toEqual(['board-duplicate-id', 'board-parse']);
  });

  it('plan null: links unchecked info', () => {
    const r = view(repoWith(text([item('b1', { links: ['x'] })])), null);
    expect(r.findings.map((f) => f.rule)).toEqual(['board-links-unchecked']);
  });
});
