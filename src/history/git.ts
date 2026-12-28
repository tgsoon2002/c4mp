import { execFileSync, spawnSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { log } from '../log';
import { gitBin } from '../util/gitBin';

export interface CommitInfo {
  commit: string;
  date: string;
  subject: string;
  depth: number;
}

/** The `git log` format both readers parse: sha, committer date (ISO), subject, separated by \x1f. */
const LOG_FORMAT = '--format=%H%x1f%cI%x1f%s';

/** One LOG_FORMAT line as a CommitInfo (depth from `git rev-list --count`); null when the line is not in that form. */
function parseLogLine(repo: string, line: string): CommitInfo | null {
  const parts = line.split('\x1f');
  if (parts.length !== 3) {
    return null;
  }
  const commit = parts[0];
  const depth = Number(execFileSync(gitBin(), ['-C', repo, 'rev-list', '--count', commit], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  }).trim());
  return {
    commit,
    date: parts[1],
    subject: parts[2],
    depth
  };
}

export function listCommits(repo: string, opts?: { max?: number; since?: string }): CommitInfo[] {
  const args = ['-C', repo, 'log', '--first-parent', LOG_FORMAT];

  if (opts?.max) {
    args.push(`-n`, `${opts.max}`);
  }

  if (opts?.since) {
    args.push(`--since=${opts.since}`);
  }

  try {
    const output = execFileSync(gitBin(), args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });

    if (!output.trim()) {
      return [];
    }

    const lines = output.trim().split('\n');
    const commits: CommitInfo[] = lines
      .map(line => parseLogLine(repo, line))
      .filter((c): c is CommitInfo => c !== null);

    // Reverse to get oldest first
    commits.reverse();

    log('git', 'listCommits', { repo, count: commits.length, oldest: commits[0]?.commit, newest: commits[commits.length - 1]?.commit });

    return commits;
  } catch (err) {
    const errObj = err as any;
    const message = errObj?.message || '';
    const stderr = errObj?.stderr?.toString() || '';
    // b1125: a repo whose HEAD has no commit yet (git init only, an unborn orphan branch) is a repo: say so
    if (stderr.includes('does not have any commits yet')) {
      log('git', 'listCommits error', { repo, error: 'no commits yet' });
      throw new Error(`No commits yet in ${repo}: commit first, then run history`);
    }
    if (message.includes('fatal:') || stderr.includes('fatal:') || stderr.includes('not a git repository')) {
      log('git', 'listCommits error', { repo, error: 'not a git repository' });
      throw new Error(`Not a git repository: ${repo}`);
    }
    throw err;
  }
}

/**
 * The CommitInfo of one ref (HEAD, ORIG_HEAD, a branch, a sha): the same fields listCommits gives. null when the ref
 * names no commit (no ORIG_HEAD yet, HEAD of a repo without commits). The ref is resolved first with
 * `git rev-parse --verify --quiet <ref>^{commit}` (exit 1, no output = no such commit); any other git failure
 * (not a git repository, git missing) is thrown.
 */
export function commitInfo(repo: string, ref: string): CommitInfo | null {
  const resolved = spawnSync(gitBin(), ['-C', repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (resolved.error) throw resolved.error;
  if (resolved.status === 1 && !resolved.stdout.trim()) {
    log('git', 'commitInfo unresolved', { repo, ref });
    return null;
  }
  if (resolved.status !== 0) {
    const stderr = resolved.stderr.trim();
    throw new Error(stderr.includes('not a git repository') ? `Not a git repository: ${repo}` : `git rev-parse ${ref} failed: ${stderr}`);
  }
  const sha = resolved.stdout.trim();
  const line = execFileSync(gitBin(), ['-C', repo, 'log', '-1', LOG_FORMAT, sha], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
  const info = parseLogLine(repo, line);
  if (!info) throw new Error(`git log -1 ${sha}: unexpected output '${line}'`);
  log('git', 'commitInfo', { repo, ref, commit: info.commit.slice(0, 7), depth: info.depth });
  return info;
}

/**
 * Write the tree of `commit` into destDir, as a checkout of it would: `git read-tree` into a temp index file inside
 * destDir, then `git checkout-index -a --prefix=destDir/` (git writes the files itself, nothing passes through node
 * memory, b637/b638), and the index file is removed in every case. b1124: not `git archive`, which drops
 * `export-ignore` files and applies `export-subst`, so history and the live snapshot of one commit differed. Being
 * inside destDir, a run killed mid-export leaves it to the caller's cleanup of destDir (history: the 24 h
 * c4pm-export-* sweep). git failing throws; a non-repo throws `Not a git repository: <repo>`.
 * b1184: the repo's filter drivers (`filter=<name>` in .gitattributes) are turned off (filterDriverOverrides), so no
 * smudge command of the repo's config runs and the files hold the committed content, as `git archive` gave.
 */
export function exportCommit(repo: string, commit: string, destDir: string): void {
  const indexFile = path.join(destDir, `.c4pm-index-${crypto.randomBytes(6).toString('hex')}`);
  // b1124: a temp index, so the repo's own index is untouched; no LFS download (pointer files stay as they are)
  const env = { ...process.env, GIT_INDEX_FILE: indexFile, GIT_LFS_SKIP_SMUDGE: '1' };
  try {
    execFileSync(gitBin(), ['-C', repo, 'read-tree', commit], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    execFileSync(gitBin(), ['-C', repo, ...filterDriverOverrides(repo), 'checkout-index', '-a', '-f', `--prefix=${destDir}/`], { env, stdio: ['ignore', 'pipe', 'pipe'] });

    log('git', 'exportCommit', { repo, commit: commit.slice(0, 7), destDir });
  } catch (err) {
    const message = (err as Error)?.message || '';
    if (message.includes('not a git repository')) {
      throw new Error(`Not a git repository: ${repo}`);
    }
    throw err;
  } finally {
    fs.rmSync(indexFile, { force: true });
  }
}

/**
 * b1184: `-c` options that turn off every filter driver the git config of `repo` defines (`filter.<name>.smudge`,
 * `.process`, `.clean` or `.required`, any scope): an empty smudge and process (git then passes the content through)
 * and `required=false` (else git refuses a required filter that did not run). Empty when none is defined or git
 * config cannot be read. Drivers named in .gitattributes but not configured do nothing anyway.
 */
export function filterDriverOverrides(repo: string): string[] {
  const res = spawnSync(gitBin(), ['-C', repo, 'config', '--name-only', '--get-regexp', '^filter\\..*\\.(smudge|process|clean|required)$'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (res.error || res.status !== 0) return [];
  const names = new Set<string>();
  for (const key of res.stdout.split('\n')) {
    const m = /^filter\.(.+)\.(?:smudge|process|clean|required)$/.exec(key.trim());
    if (m) names.add(m[1]);
  }
  return [...names].flatMap((name) => ['-c', `filter.${name}.smudge=`, '-c', `filter.${name}.process=`, '-c', `filter.${name}.required=false`]);
}

export function currentBranch(repo: string): string | null {
  try {
    const branch = execFileSync(gitBin(), ['-C', repo, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();

    if (branch === 'HEAD') {
      log('git', 'currentBranch', { repo, branch: null });
      return null;
    }

    log('git', 'currentBranch', { repo, branch });
    return branch;
  } catch {
    log('git', 'currentBranch error', { repo });
    return null;
  }
}

/**
 * b333 (DRIFT-1): can this repo's history be read for link drift? `{ ok: false, reason }` (one sentence) when git is not
 * found, the folder is not in a git work tree, or the clone is shallow (blame would date every old line to the shallow
 * boundary, so every link would look recent or drifted at random). Never throws.
 */
export function gitHistoryState(repo: string): { ok: true } | { ok: false; reason: string } {
  const run = spawnSync(gitBin(), ['-C', repo, 'rev-parse', '--is-inside-work-tree', '--is-shallow-repository'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (run.error) {
    log('git', 'gitHistoryState: git not runnable', { repo, error: String(run.error) });
    return { ok: false, reason: 'git was not found' };
  }
  if (run.status !== 0) {
    log('git', 'gitHistoryState: not a work tree', { repo, stderr: run.stderr.trim() });
    return { ok: false, reason: `${repo} is not in a git work tree` };
  }
  const [inside, shallow] = run.stdout.trim().split('\n');
  if (inside !== 'true') return { ok: false, reason: `${repo} is not in a git work tree` };
  if (shallow === 'true') return { ok: false, reason: 'the clone is shallow (git fetch --unshallow gives the full history)' };
  return { ok: true };
}

/** b333: the commit that last changed one line and its committer time (seconds since 1970). */
export interface BlameLine {
  commit: string;
  time: number;
}

/**
 * b333: `git blame --porcelain` of one file at HEAD plus the working tree: per line (index = line - 1) the commit that
 * last changed it, null for a line not committed yet (the all-zero commit). git failing (an untracked file, not a repo)
 * throws. `followMoves` (b1170): `-w -M -C` - a line moved inside the file, or moved or copied from another file changed
 * in the same commit (a plan block moved to another component or .c4 file), also re-indented, keeps the commit that
 * wrote it, not the move's. About 3-8x the time of a plain blame.
 */
export function blameFile(repo: string, file: string, opts: { followMoves?: boolean } = {}): (BlameLine | null)[] {
  const out = execFileSync(gitBin(), ['-C', repo, 'blame', '--porcelain', ...(opts.followMoves ? ['-w', '-M', '-C'] : []), '--', file], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 256 * 1024 * 1024
  });
  const times = new Map<string, number>();
  const lines: (BlameLine | null)[] = [];
  let commit = '';
  let finalLine = 0;
  for (const row of out.split('\n')) {
    if (row.startsWith('\t')) {
      lines[finalLine - 1] = /^0+$/.test(commit) ? null : { commit, time: times.get(commit) ?? 0 };
      continue;
    }
    const head = /^([0-9a-f]{40,64}) \d+ (\d+)/.exec(row);
    if (head) {
      commit = head[1];
      finalLine = Number(head[2]);
    } else if (row.startsWith('committer-time ')) {
      times.set(commit, Number(row.slice('committer-time '.length)));
    }
  }
  log('git', 'blameFile', { repo, file, lines: lines.length, commits: times.size });
  return lines;
}

/** b333: what changed in one file (or one line range of it) since a commit: commits without merges, lines added and deleted. */
export interface ChangeCount {
  commits: number;
  added: number;
  deleted: number;
}

const gitOut = (args: string[]): string =>
  execFileSync(gitBin(), args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });

/** b333: every commit reachable from HEAD with its parents (`rev-list --parents HEAD`); one call for any number of ranges. */
export function commitParents(repo: string): Map<string, string[]> {
  const parents = new Map<string, string[]>();
  for (const row of gitOut(['-C', repo, 'rev-list', '--parents', 'HEAD']).split('\n')) {
    const [commit, ...rest] = row.trim().split(' ');
    if (commit) parents.set(commit, rest);
  }
  log('git', 'commitParents', { repo, commits: parents.size });
  return parents;
}

/** b333: one changed file of one commit, as `--numstat` counts it (a binary file: 0 and 0). */
export interface FileChange {
  commit: string;
  file: string;
  added: number;
  deleted: number;
}

/**
 * b333: every change to one of `files` (paths relative to `repo`) by a commit reachable from HEAD, merges left out,
 * from ONE `log --numstat --relative --no-renames --full-history` over all of them (full history: a file's count does not
 * depend on which other files are asked); newest first. git failing throws.
 */
export function fileChanges(repo: string, files: string[]): FileChange[] {
  if (files.length === 0) return [];
  const wanted = new Set(files);
  const out = gitOut(['-C', repo, 'log', '--no-merges', '--full-history', '--no-renames', '--relative', '--format=%x1e%H', '--numstat', 'HEAD', '--', ...files]);
  const changes: FileChange[] = [];
  for (const block of out.split('\x1e').slice(1)) {
    const rows = block.split('\n');
    const commit = rows[0].trim();
    for (const row of rows.slice(1)) {
      const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(row);
      if (!m || !wanted.has(m[3])) continue;
      changes.push({ commit, file: m[3], added: m[1] === '-' ? 0 : Number(m[1]), deleted: m[2] === '-' ? 0 : Number(m[2]) });
    }
  }
  log('git', 'fileChanges', { repo, files: files.length, changes: changes.length });
  return changes;
}

/**
 * b333: the commits of `since..HEAD` (reachable from HEAD, not from `since`) by the parent map of commitParents: a walk
 * from `since` over its ancestors, then the rest. Pure.
 */
export function commitsSince(parents: Map<string, string[]>, since: string): Set<string> {
  const old = new Set<string>();
  const stack = [since];
  while (stack.length > 0) {
    const c = stack.pop() as string;
    if (old.has(c)) continue;
    old.add(c);
    for (const p of parents.get(c) ?? []) if (!old.has(p)) stack.push(p);
  }
  return new Set([...parents.keys()].filter((c) => !old.has(c)));
}

/**
 * b1373: every tag that names a commit (light or annotated), with that commit and its committer date (ISO). A tag on a
 * tree or a blob is left out (logged). git failing throws.
 */
export function gitTags(repo: string): { name: string; commit: string; date: string }[] {
  // For an annotated tag the %(*...) fields are the tagged object; for a light one they are empty.
  const format = ['%(refname:lstrip=2)', '%(objecttype)', '%(objectname)', '%(committerdate:iso-strict)',
    '%(*objecttype)', '%(*objectname)', '%(*committerdate:iso-strict)'].join('%1f');
  const tags: { name: string; commit: string; date: string }[] = [];
  for (const row of gitOut(['-C', repo, 'for-each-ref', `--format=${format}`, 'refs/tags']).split('\n')) {
    if (!row) continue;
    const [name, type, sha, date, peeledType, peeledSha, peeledDate] = row.split('\x1f');
    if (type === 'commit') tags.push({ name, commit: sha, date });
    else if (peeledType === 'commit') tags.push({ name, commit: peeledSha, date: peeledDate });
    else log('git', 'gitTags: tag names no commit, left out', { repo, name });
  }
  log('git', 'gitTags', { repo, tags: tags.length });
  return tags;
}

/**
 * b1373: the newest tag matching `glob` that HEAD contains (`git describe --tags --abbrev=0 --match`), or null when HEAD
 * contains none. Other git failures throw.
 */
export function nearestTag(repo: string, glob: string): string | null {
  // LC_ALL=C: "no tag here" is told apart from a failure by git's message.
  const run = spawnSync(gitBin(), ['-C', repo, 'describe', '--tags', '--abbrev=0', `--match=${glob}`, 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, LC_ALL: 'C' }
  });
  if (run.error) throw run.error;
  if (run.status === 0) {
    const tag = run.stdout.trim();
    log('git', 'nearestTag', { repo, glob, tag });
    return tag;
  }
  if (/No names found|No tags can describe|No annotated tags can describe/.test(run.stderr)) {
    log('git', 'nearestTag', { repo, glob, tag: null });
    return null;
  }
  throw new Error(`git describe failed in ${repo}: ${run.stderr.trim()}`);
}

/**
 * b1373: the newest commit that added `line` to `file` (path relative to `repo`), by git's pickaxe (`log -S`, which also
 * matches a commit that removed it: pass a line the file holds now). null when no commit holds it. git failing throws.
 */
export function commitAddingLine(repo: string, file: string, line: string): string | null {
  const commit = gitOut(['-C', repo, 'log', '-1', '--format=%H', `-S${line}`, '--', file]).trim() || null;
  log('git', 'commitAddingLine', { repo, file, commit });
  return commit;
}

/**
 * b1373: the commits of HEAD after a cut (`from` = a commit or tag, `since` = a date), merges left out, newest first, at
 * most `max`; `left` counts the ones beyond the cap. `depth` is not read for these (0): it costs one git call a commit.
 * git failing (an unknown `from` too) throws.
 */
export function commitsInRange(repo: string, opts: { from?: string; since?: string; max: number }): { commits: CommitInfo[]; left: number } {
  const range = [
    '--no-merges',
    ...(opts.since ? [`--since=${opts.since}`] : []),
    '--end-of-options',
    opts.from ? `${opts.from}..HEAD` : 'HEAD',
    '--'
  ];
  const rows = gitOut(['-C', repo, 'log', LOG_FORMAT, `--max-count=${opts.max + 1}`, ...range]).split('\n').filter(Boolean);
  const commits = rows.slice(0, opts.max).map((row) => {
    const [commit, date, ...subject] = row.split('\x1f');
    return { commit, date, subject: subject.join('\x1f'), depth: 0 };
  });
  const left = rows.length > opts.max ? Number(gitOut(['-C', repo, 'rev-list', '--count', ...range]).trim()) - commits.length : 0;
  log('git', 'commitsInRange', { repo, from: opts.from, since: opts.since, commits: commits.length, left });
  return { commits, left };
}

/**
 * b333: the changes to lines `start..end` (1-based, of the HEAD version) of `file` in `since..HEAD`, merges left out:
 * `git log -L start,end:file`, which follows that range back through the history, and the + and - lines of its patches.
 * git failing throws.
 */
export function lineChangesSince(repo: string, since: string, file: string, lines: { start: number; end: number }): ChangeCount {
  const out = gitOut(['-C', repo, 'log', '--no-merges', '--format=%x1e%H', `-L${lines.start},${lines.end}:${file}`, `${since}..HEAD`]);
  const count: ChangeCount = { commits: 0, added: 0, deleted: 0 };
  for (const block of out.split('\x1e').slice(1)) {
    count.commits++;
    let inHunk = false;   // the + and - lines after an @@ line; a `diff --git` header starts over
    for (const row of block.split('\n').slice(1)) {
      if (row.startsWith('diff --git ')) inHunk = false;
      else if (row.startsWith('@@')) inHunk = true;
      else if (!inHunk) continue;
      else if (row.startsWith('+')) count.added++;
      else if (row.startsWith('-')) count.deleted++;
    }
  }
  log('git', 'lineChangesSince', { repo, since: since.slice(0, 7), file, lines, ...count });
  return count;
}

/** b1166: what commitFiles did: a new commit, nothing to commit (the files equal HEAD), or why no commit was made. */
export type CommitFilesResult =
  | { state: 'committed'; sha: string }
  | { state: 'nothing'; reason: string }
  | { state: 'failed'; reason: string };

/** The last non-empty lines of a git stderr (a hook may print many), joined with `; `. */
function gitReason(stderr: string | null | undefined, fallback: string): string {
  const lines = (stderr ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 ? lines.slice(-3).join('; ') : fallback;
}

/**
 * b1166: stage exactly `files` (absolute paths in ONE folder) and commit only them with `message`: `git add -- <files>`,
 * then `git commit --only -- <files>`, so other files (changed or already staged) stay as they were, uncommitted.
 * Git hooks run (no --no-verify); nothing is pushed. `nothing` = the files equal HEAD; `failed` = git missing, not a
 * work tree, an ignored file, or add / commit refused (a hook too; the files are then unstaged again). Never throws.
 */
export function commitFiles(files: string[], message: string): CommitFilesResult {
  const cwd = path.dirname(files[0]);
  const rel = files.map((f) => path.relative(cwd, f));
  const run = (args: string[]) => spawnSync(gitBin(), ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const top = run(['rev-parse', '--show-toplevel']);
  if (top.error) return { state: 'failed', reason: `git could not run (${top.error.message})` };
  if (top.status !== 0) return { state: 'failed', reason: `not a git work tree: ${cwd}` };
  const add = run(['add', '--', ...rel]);
  if (add.status !== 0) return { state: 'failed', reason: `git add failed: ${gitReason(add.stderr, 'no message')}` };
  if (run(['diff', '--cached', '--quiet', '--', ...rel]).status === 0) return { state: 'nothing', reason: 'the board file already equals the last commit' };
  const commit = run(['commit', '-q', '-m', message, '--only', '--', ...rel]);
  if (commit.status !== 0) {
    run(['reset', '-q', '--', ...rel]);   // leave the index as it was (a fresh repo has no HEAD: then this fails, harmless)
    return { state: 'failed', reason: `git commit failed: ${gitReason(commit.stderr || commit.stdout, `exit ${commit.status}`)}` };
  }
  const sha = run(['rev-parse', 'HEAD']).stdout.trim();
  log('git', 'commitFiles', { cwd, files: rel, sha: sha.slice(0, 7) });
  return { state: 'committed', sha };
}
