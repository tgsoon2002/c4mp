/**
 * The releases of a repo for `c4mp release list|show` and the MCP tool release_list (b1373 R7, spec 2.7). Read-only:
 * no code scan, nothing is written.
 */
import * as path from 'path';
import { loadBoard } from '../board/load';
import { EditError } from '../edit/errors';
import { buildReleases } from '../release/model';
import { readLocalReleaseInput } from '../release/readLocal';
import { openProject } from '../scan/project';
import type { C4pmConfig, ViewRelease, ViewReleases } from '../types';

/** `note` of the --json and MCP reply, and the text line, when there is nothing to list. */
export const NO_RELEASES = 'no releases: no release notes file, releases board item or version tag';

/** One release with what holds for the whole list: where "not released" starts and what could not be read. */
export type ShownRelease = ViewRelease & Pick<ViewReleases, 'branch' | 'notesFile' | 'cut' | 'commitsLeft' | 'problems'>;

/**
 * Next, planned and past releases; null = the repo has no release notes, releases board item or version tag. A board
 * file that does not parse is a problem line, and an error when nothing else gives a release.
 */
export function listReleases(repoRoot: string, cli: Partial<C4pmConfig>): ViewReleases | null {
  const repo = path.resolve(repoRoot);
  const { config, project } = openProject(repo, cli);
  const board = loadBoard(project);
  const broken = board.issues.map(i => `${board.path}: ${i.line ? `line ${i.line}: ` : ''}${i.message}`);
  const input = readLocalReleaseInput(repo, config, project, board.data);
  const releases = buildReleases({ ...input, problems: [...broken, ...(input.problems ?? [])] });
  if (!releases && broken.length) throw new Error(broken.join('\n'));
  return releases;
}

/** `key`: a version (with or without 'v'), 'next', or the id of a releases-board item. */
export function showRelease(repoRoot: string, cli: Partial<C4pmConfig>, key: string): ShownRelease | EditError {
  const all = listReleases(repoRoot, cli);
  const version = key.replace(/^v/i, '');
  const release = all?.releases.find(r => r.key === key || r.version === version || r.boardItem === key || r.key === `board:${key}`);
  if (!release) {
    return new EditError('not-found', `no release '${key}'; 'c4mp release list' lists them`, all?.releases.map(r => r.key));
  }
  const { branch, notesFile, cut, commitsLeft, problems } = all!;
  return { ...release, branch, notesFile, cut, commitsLeft, problems };
}
