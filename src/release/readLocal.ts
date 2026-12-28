/**
 * Reads what buildReleases needs from the working copy: the notes file, the marks file, git tags, branch and the
 * commits after the cut (b1373 R6, spec 2.2-2.3, 2.8). The only file of src/release that reads disk or git; it writes
 * nothing.
 */
import * as fs from 'fs';
import * as path from 'path';
import { commitAddingLine, commitInfo, commitsInRange, currentBranch, gitTags, nearestTag } from '../history/git';
import { log } from '../log';
import { findPlanFiles } from '../plan/files';
import { BoardFile, C4pmConfig, ProjectPaths, ReleasesConfig, ViewReleases } from '../types';
import { textStamp } from '../util/stamp';
import { RELEASE_MARKS_FILE } from './marks';
import { lastReleaseDate, ReleaseInput } from './model';
import { NOTES_NAMES, NotesRelease, parseReleaseNotes } from './notes';

const MAX_COMMITS = 500;
const NO_CUT: ViewReleases['cut'] = { kind: 'none', ref: null, date: null };

/**
 * The files the release notes may be, best first: config `releases.notes` (relative to the folder that holds .c4mp),
 * else the common names in that folder, then in the scan root. Empty when notes is null (off).
 */
export function releaseNotesCandidates(anchorDir: string, scanRoot: string, cfg?: ReleasesConfig): string[] {
  if (cfg?.notes === null) return [];
  if (cfg?.notes) return [path.resolve(anchorDir, cfg.notes)];
  return [...new Set([anchorDir, scanRoot].flatMap(dir => NOTES_NAMES.map(name => path.resolve(dir, name))))];
}

/** The release notes file (absolute path), or null when none of the candidates is a file. */
export function findReleaseNotes(anchorDir: string, scanRoot: string, cfg?: ReleasesConfig): string | null {
  return releaseNotesCandidates(anchorDir, scanRoot, cfg).find(f => fs.existsSync(f) && fs.statSync(f).isFile()) ?? null;
}

/** Where "not released" starts (spec 2.3): a version tag HEAD contains, else the notes heading's commit, else the date. */
function findCut(
  repo: string, config: ReleasesConfig, notes: ReleaseInput['notes'], board: BoardFile | null, tags: ReleaseInput['tags'],
): ViewReleases['cut'] {
  if (tags.length) {
    for (const pattern of config.tagPattern ? [config.tagPattern] : ['v{version}', '{version}']) {
      const name = nearestTag(repo, pattern.replace('{version}', '[0-9]*'));
      if (name) return { kind: 'tag', ref: name, date: tags.find(t => t.name === name)?.date ?? null };
    }
  }
  const past: NotesRelease[] = notes ? parseReleaseNotes(notes.text, notes.file).releases.filter(r => r.version !== null) : [];
  const newest = past.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')
    || b.version!.localeCompare(a.version!, 'en', { numeric: true }))[0];
  if (newest) {
    const sha = commitAddingLine(repo, notes!.file, newest.heading);
    if (sha) return { kind: 'notes-commit', ref: sha, date: newest.date ?? commitInfo(repo, sha)?.date ?? null };
  }
  const date = lastReleaseDate(notes, board, config.board);
  return date ? { kind: 'date', ref: null, date } : NO_CUT;
}

/** plan/release-marks.txt of the repo (it need not exist), or null without a plan folder. */
export function releaseMarksFile(repo: string, config: C4pmConfig, project: ProjectPaths | null): string | null {
  const planDir = findPlanFiles(repo, config).dir ?? project?.planDir;
  return planDir ? path.join(planDir, RELEASE_MARKS_FILE) : null;
}

/**
 * The "changed since read" stamp of the marks file text (null = no file): c4mp serve sends it with the page data, and
 * api/release-mark refuses a write made on another one (b1411).
 */
export function marksStamp(text: string | null): string {
  return textStamp([['release-marks', text]]);
}

/**
 * The buildReleases input of one working copy. No git, or no work tree: no branch part and no message. Any other git
 * failure (a repo without commits among them) is a problem line and leaves the branch part out.
 */
export function readLocalReleaseInput(
  repoRoot: string, config: C4pmConfig, project: ProjectPaths | null, board: BoardFile | null,
): ReleaseInput {
  const repo = path.resolve(repoRoot);
  const releases = config.releases ?? {};
  const problems: string[] = [];

  const found = findReleaseNotes(project?.anchor ?? repo, repo, releases);
  if (!found && releases.notes) problems.push(`releases.notes: ${releases.notes} is not a file`);
  const notes = found
    ? { file: path.relative(repo, found).split(path.sep).join('/'), text: fs.readFileSync(found, 'utf8') }
    : null;

  const marksFile = releaseMarksFile(repo, config, project);
  const marksText = marksFile && fs.existsSync(marksFile) ? fs.readFileSync(marksFile, 'utf8') : null;

  const input: ReleaseInput = {
    notes, board, tags: [], branch: null, cut: NO_CUT, commits: [], commitsLeft: 0, marksText, config: releases, problems,
  };
  try {
    input.tags = gitTags(repo);
    if (notes || input.tags.length || board?.boards.some(b => b.id === (releases.board ?? 'releases') && b.items.length)) {
      const cut = findCut(repo, releases, notes, board, input.tags);
      if (cut.kind !== 'none') {
        const range = cut.kind === 'date' ? { since: `${cut.date}T23:59:59` }
          : { from: cut.kind === 'tag' ? `refs/tags/${cut.ref}` : cut.ref! };
        const { commits, left } = commitsInRange(repo, { ...range, max: MAX_COMMITS });
        Object.assign(input, { commits, commitsLeft: left });
      }
      input.cut = cut;
      input.branch = currentBranch(repo);
    }
  } catch (err) {
    const e = err as Error & { code?: string; stderr?: string | Buffer };
    const why = String(e.stderr || e.message).trim().split('\n')[0];
    log('release', 'git not read', { repo, error: why });
    if (e.code !== 'ENOENT' && !/not a git repository/i.test(why)) problems.push(`git history not read: ${why}`);
  }
  log('release', 'readLocalReleaseInput', { repo, notes: notes?.file ?? null, tags: input.tags.length, cut: input.cut.kind });
  return input;
}
