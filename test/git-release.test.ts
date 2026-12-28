// b1401 (R2): the git readers of the release view (tags, nearest tag, the commit that added a heading, commits after
// the cut), against real temp repos.

import * as path from 'path';
import { commitAddingLine, commitsInRange, gitTags, nearestTag } from '../src/history/git';
import { tmpDir, makeTree } from './helpers/tmp';
import { git, gitInit, gitCommit } from './helpers/gitRepo';

const day = (n: number): string => `2026-01-${String(n).padStart(2, '0')}T10:00:00+00:00`;

/** A new repo on branch `main` with one commit per [message, day]; returns the dir and the shas in order. */
function repoOf(...commits: [string, number][]): { dir: string; shas: string[] } {
  const dir = gitInit(tmpDir('c4mp-rel-'));
  git(dir, ['checkout', '-q', '-b', 'main']);
  const shas = commits.map(([message, n], i) => {
    makeTree(dir, { [`f${i}.txt`]: message });
    return gitCommit(dir, message, { date: day(n) });
  });
  return { dir, shas };
}

describe('gitTags', () => {
  it('lists light and annotated tags, with and without v, with the tagged commit and its date', () => {
    const { dir, shas } = repoOf(['one', 1], ['two', 2]);
    git(dir, ['tag', '0.1.0', shas[0]]);
    git(dir, ['tag', '-a', '-m', 'release', 'v0.2.0', shas[1]]);
    git(dir, ['tag', 'a-tree', `${shas[0]}^{tree}`]);   // names no commit: not a release
    const tags = gitTags(dir).sort((a, b) => a.name.localeCompare(b.name));
    expect(tags.map((t) => [t.name, t.commit])).toEqual([['0.1.0', shas[0]], ['v0.2.0', shas[1]]]);
    expect(tags.map((t) => Date.parse(t.date))).toEqual([Date.parse(day(1)), Date.parse(day(2))]);
  });

  it('a repo with no tags is an empty list; a folder that is no repo throws', () => {
    expect(gitTags(repoOf(['one', 1]).dir)).toEqual([]);
    expect(() => gitTags(tmpDir('c4mp-norepo-'))).toThrow(/not a git repository/i);
  });
});

describe('nearestTag', () => {
  it('the newest matching tag HEAD contains; a tag of another branch is not found', () => {
    const { dir, shas } = repoOf(['one', 1], ['two', 2]);
    git(dir, ['tag', 'v0.1.0', shas[0]]);
    git(dir, ['tag', 'nightly', shas[1]]);
    git(dir, ['checkout', '-q', '-b', 'other']);
    makeTree(dir, { 'o.txt': 'o' });
    gitCommit(dir, 'on other', { date: day(3) });
    git(dir, ['tag', 'v0.2.0']);
    git(dir, ['checkout', '-q', 'main']);
    expect(nearestTag(dir, 'v*')).toBe('v0.1.0');
    expect(nearestTag(dir, 'release-*')).toBeNull();
    git(dir, ['checkout', '-q', 'other']);
    expect(nearestTag(dir, 'v*')).toBe('v0.2.0');
  });

  it('no tags at all is null; a folder that is no repo throws', () => {
    expect(nearestTag(repoOf(['one', 1]).dir, 'v*')).toBeNull();
    expect(() => nearestTag(tmpDir('c4mp-norepo-'), 'v*')).toThrow(/not a git repository/i);
  });
});

describe('commitAddingLine', () => {
  const NOTES = 'Project/CHANGELOG.md';
  const HEADING = '## 0.2.0 (2026-01-02)';

  it('finds the commit that added the heading to a notes file in a subfolder', () => {
    const dir = gitInit(tmpDir('c4mp-rel-'));
    makeTree(dir, { [NOTES]: '# Changes\n\n## 0.1.0 (2026-01-01)\n' });
    gitCommit(dir, 'first', { date: day(1) });
    makeTree(dir, { [NOTES]: `# Changes\n\n${HEADING}\n\n## 0.1.0 (2026-01-01)\n` });
    const added = gitCommit(dir, 'release 0.2.0', { date: day(2) });
    makeTree(dir, { [NOTES]: `# Changes\n\n## Unreleased\n\n- x\n\n${HEADING}\n\n## 0.1.0 (2026-01-01)\n` });
    gitCommit(dir, 'later edit', { date: day(3) });
    expect(commitAddingLine(dir, NOTES, HEADING)).toBe(added);
    // the same file named from the folder that holds it
    expect(commitAddingLine(path.join(dir, 'Project'), 'CHANGELOG.md', HEADING)).toBe(added);
  });

  it('a line no commit holds is null', () => {
    const { dir } = repoOf(['one', 1]);
    expect(commitAddingLine(dir, 'f0.txt', HEADING)).toBeNull();
  });
});

describe('commitsInRange', () => {
  it('the commits after a cut commit, newest first, without merges, in a repo with no tags', () => {
    const { dir, shas } = repoOf(['cut', 1], ['b1 one', 2]);
    git(dir, ['checkout', '-q', '-b', 'side']);
    makeTree(dir, { 's.txt': 's' });
    gitCommit(dir, 'side work', { date: day(3) });
    git(dir, ['checkout', '-q', 'main']);
    makeTree(dir, { 'm.txt': 'm' });
    gitCommit(dir, 'main work', { date: day(4) });
    git(dir, ['merge', '-q', '--no-ff', '-m', 'merge side', 'side'], { GIT_AUTHOR_DATE: day(5), GIT_COMMITTER_DATE: day(5) });
    const got = commitsInRange(dir, { from: shas[0], max: 500 });
    expect(got.commits.map((c) => c.subject)).toEqual(['main work', 'side work', 'b1 one']);
    expect(got.left).toBe(0);
    expect(got.commits[2]).toEqual({ commit: shas[1], date: expect.any(String), subject: 'b1 one', depth: 0 });
    expect(Date.parse(got.commits[2].date)).toBe(Date.parse(day(2)));
  });

  it('after a date; the cap keeps the newest and counts the rest', () => {
    const { dir } = repoOf(['one', 1], ['two', 2], ['three', 3], ['four', 4]);
    const since = '2026-01-01T23:59:59Z';
    expect(commitsInRange(dir, { since, max: 500 }).commits.map((c) => c.subject)).toEqual(['four', 'three', 'two']);
    const capped = commitsInRange(dir, { since, max: 2 });
    expect(capped.commits.map((c) => c.subject)).toEqual(['four', 'three']);
    expect(capped.left).toBe(1);
  });

  it('a cut that is HEAD is empty; an unknown cut and an option-like cut throw', () => {
    const { dir, shas } = repoOf(['one', 1]);
    expect(commitsInRange(dir, { from: shas[0], max: 500 })).toEqual({ commits: [], left: 0 });
    expect(() => commitsInRange(dir, { from: 'v9.9.9', max: 500 })).toThrow();
    expect(() => commitsInRange(dir, { from: '--output=x', max: 500 })).toThrow();
  });
});
