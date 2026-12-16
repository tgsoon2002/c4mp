import * as fs from 'fs';
import * as path from 'path';
import { listCommits, exportCommit, currentBranch, commitInfo } from '../src/history/git';
import { tmpDir } from './helpers/tmp';
import { git, gitInit, gitCommit } from './helpers/gitRepo';

/** Writes `a.txt` = text and commits it with message `text` (at `date` when given). */
const commitA = (repo: string, text: string, date?: string): string => {
  fs.writeFileSync(path.join(repo, 'a.txt'), text);
  return gitCommit(repo, text, { date, files: ['a.txt'] });
};

describe('git', () => {
  it('commitInfo: HEAD equals the newest listCommits entry; an unknown ref (no ORIG_HEAD yet) is null; no repo throws', () => {
    const tempRepo = gitInit(tmpDir('c4pm-git-'));
    const noRepo = tmpDir('c4pm-nogit-');
    expect(commitInfo(tempRepo, 'HEAD')).toBeNull(); // no commit yet
    for (const v of ['v1', 'v2']) commitA(tempRepo, v);
    const commits = listCommits(tempRepo);
    expect(commitInfo(tempRepo, 'HEAD')).toEqual(commits[commits.length - 1]);
    expect(commitInfo(tempRepo, commits[0].commit)).toEqual(commits[0]);
    expect(commitInfo(tempRepo, 'ORIG_HEAD')).toBeNull();
    expect(commitInfo(tempRepo, 'no-such-branch')).toBeNull();
    expect(() => commitInfo(noRepo, 'HEAD')).toThrow('Not a git repository');
  });

  it('listCommits: creates temp git repo with 2 commits, returns oldest first', () => {
    const tempRepo = gitInit(tmpDir('c4pm-git-'));
    // Two commits with fixed, different dates
    commitA(tempRepo, 'v1', '2026-01-01T10:00:00Z');
    commitA(tempRepo, 'v2', '2026-01-02T10:00:00Z');

    // Test listCommits
    const commits = listCommits(tempRepo);
    expect(commits).toHaveLength(2);

    // Oldest first
    expect(commits[0].subject).toBe('v1');
    expect(commits[1].subject).toBe('v2');

    // Dates are correct (both should start with date)
    expect(commits[0].date).toMatch(/^2026-01-01T/);
    expect(commits[1].date).toMatch(/^2026-01-02T/);

    // Depths increase
    expect(commits[0].depth).toBe(1);
    expect(commits[1].depth).toBe(2);
  });

  /** Every path under dir (relative, '/'-separated, sorted): the export must leave exactly the commit's tree. */
  const treeOf = (dir: string): string[] =>
    (fs.readdirSync(dir, { recursive: true }) as string[]).map((p) => p.split(path.sep).join('/')).sort();

  it('exportCommit: exports first commit to another temp dir, repo unchanged, no tar file left (b637)', () => {
    const tempRepo = gitInit(tmpDir('c4pm-git-'));
    // A private parent, so "nothing else next to the export dir" can be checked exactly.
    const parent = tmpDir('c4pm-git-parent-');
    const tempExport = fs.mkdtempSync(path.join(parent, 'c4pm-export-'));

    // First commit with fixed date: a file at the root and one in a sub dir
    fs.mkdirSync(path.join(tempRepo, 'sub'));
    fs.writeFileSync(path.join(tempRepo, 'sub', 'b.txt'), 'b1');
    fs.writeFileSync(path.join(tempRepo, 'a.txt'), 'v1');
    gitCommit(tempRepo, 'v1', { date: '2026-01-01T10:00:00Z', files: ['a.txt', 'sub/b.txt'] });
    // Second commit with different content
    commitA(tempRepo, 'v2', '2026-01-02T10:00:00Z');

    // Get the first commit
    const commits = listCommits(tempRepo);
    const firstCommit = commits[0].commit;

    // Export the first commit
    exportCommit(tempRepo, firstCommit, tempExport);

    // Verify exported content is "v1", the commit's files only: no tar in the dest, nothing next to it
    const exportedContent = fs.readFileSync(path.join(tempExport, 'a.txt'), 'utf8');
    expect(exportedContent).toBe('v1');
    expect(fs.readFileSync(path.join(tempExport, 'sub', 'b.txt'), 'utf8')).toBe('b1');
    expect(treeOf(tempExport)).toEqual(['a.txt', 'sub', 'sub/b.txt']);
    expect(fs.readdirSync(parent)).toEqual([path.basename(tempExport)]);

    // Verify repo's working tree is still "v2"
    const repoContent = fs.readFileSync(path.join(tempRepo, 'a.txt'), 'utf8');
    expect(repoContent).toBe('v2');

    // Verify repo has no uncommitted changes
    expect(git(tempRepo, ['status', '--porcelain'])).toBe('');
  });

  it('exportCommit: a bad commit or a non-repo throws and leaves no tar file (b637)', () => {
    const tempRepo = gitInit(tmpDir('c4pm-git-'));
    const noRepo = tmpDir('c4pm-nogit-');
    const parent = tmpDir('c4pm-git-parent-');
    const tempExport = fs.mkdtempSync(path.join(parent, 'c4pm-export-'));
    commitA(tempRepo, 'v1');

    expect(() => exportCommit(tempRepo, 'no-such-commit', tempExport)).toThrow(/read-tree no-such-commit/);
    expect(() => exportCommit(noRepo, 'HEAD', tempExport)).toThrow(`Not a git repository: ${noRepo}`);
    expect(treeOf(tempExport)).toEqual([]);
    expect(fs.readdirSync(parent)).toEqual([path.basename(tempExport)]);
  });
  it('b1124: exportCommit keeps export-ignore files and leaves export-subst text as committed; the repo index is untouched', () => {
    const tempRepo = gitInit(tmpDir('c4pm-git-'));
    const tempExport = tmpDir('c4pm-export-');
    fs.mkdirSync(path.join(tempRepo, 'src'));
    fs.writeFileSync(path.join(tempRepo, '.gitattributes'), 'src/secret.ts export-ignore\nsrc/v.ts export-subst\n');
    fs.writeFileSync(path.join(tempRepo, 'src', 'a.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(tempRepo, 'src', 'secret.ts'), 'export const s = 1;\n');
    fs.writeFileSync(path.join(tempRepo, 'src', 'v.ts'), 'export const v = "$Format:%H$";\n');
    gitCommit(tempRepo, 'v1', { files: ['.gitattributes', 'src/a.ts', 'src/secret.ts', 'src/v.ts'] });
    fs.writeFileSync(path.join(tempRepo, 'src', 'a.ts'), 'export const a = 2;\n');
    git(tempRepo, ['add', 'src/a.ts']);   // staged change: must survive the export

    exportCommit(tempRepo, 'HEAD', tempExport);
    expect(treeOf(tempExport)).toEqual(['.gitattributes', 'src', 'src/a.ts', 'src/secret.ts', 'src/v.ts']);
    expect(fs.readFileSync(path.join(tempExport, 'src', 'a.ts'), 'utf8')).toBe('export const a = 1;\n');
    expect(fs.readFileSync(path.join(tempExport, 'src', 'v.ts'), 'utf8')).toBe('export const v = "$Format:%H$";\n');
    expect(git(tempRepo, ['diff', '--cached', '--name-only'])).toBe('src/a.ts');
  });

  it('b1184: exportCommit runs no filter driver of the repo config: files hold the committed content', () => {
    const tempRepo = gitInit(tmpDir('c4pm-git-'));
    const tempExport = tmpDir('c4pm-export-');
    const marker = path.join(tmpDir('c4pm-marker-'), 'ran');
    fs.writeFileSync(path.join(tempRepo, '.gitattributes'), '*.txt filter=shout\n*.md filter=Proc.v2\n');
    fs.writeFileSync(path.join(tempRepo, 'a.txt'), 'hello\n');
    fs.writeFileSync(path.join(tempRepo, 'b.md'), '# title\n');
    gitCommit(tempRepo, 'v1', { files: ['.gitattributes', 'a.txt', 'b.md'] });
    // Configured after the commit, so the clean side never ran: the blobs are exactly what was written.
    git(tempRepo, ['config', 'filter.shout.smudge', `sh -c 'touch "${marker}"; tr a-z A-Z'`]);
    git(tempRepo, ['config', 'filter.shout.clean', 'cat']);
    git(tempRepo, ['config', 'filter.shout.required', 'true']);
    git(tempRepo, ['config', 'filter.Proc.v2.process', `sh -c 'touch "${marker}"; exit 1'`]);
    git(tempRepo, ['config', 'filter.Proc.v2.required', 'true']);

    exportCommit(tempRepo, 'HEAD', tempExport);
    expect(fs.readFileSync(path.join(tempExport, 'a.txt'), 'utf8')).toBe('hello\n');
    expect(fs.readFileSync(path.join(tempExport, 'b.md'), 'utf8')).toBe('# title\n');
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('listCommits: throws for non-git repo', () => {
    expect(() => listCommits(tmpDir('c4pm-nogit-'))).toThrow('Not a git repository');
  });

  it('listCommits: respects max option', () => {
    const tempRepo = gitInit(tmpDir('c4pm-git-'));
    // Create 3 commits
    for (let i = 0; i < 3; i++) commitA(tempRepo, `v${i + 1}`, `2026-01-0${i + 1}T10:00:00Z`);

    // Test max option - should return only the newest 1
    const commits = listCommits(tempRepo, { max: 1 });
    expect(commits).toHaveLength(1);
    expect(commits[0].subject).toBe('v3');
  });

  it('currentBranch: returns branch name or null for detached HEAD', () => {
    const tempRepo = gitInit(tmpDir('c4pm-git-'));
    // Create a commit on main
    commitA(tempRepo, 'v1', '2026-01-01T10:00:00Z');

    // Check branch name (should be master or main, but at least not null)
    const branch = currentBranch(tempRepo);
    expect(branch).not.toBeNull();
    expect(typeof branch).toBe('string');
    expect(branch).not.toBe('HEAD');
  });
});
