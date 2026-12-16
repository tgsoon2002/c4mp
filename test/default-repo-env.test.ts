import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';
import { defaultRepoRoot, isSameOrInside, repoDefault } from '../src/paths';

// b1164: the --repo default is C4MP_REPO (legacy C4PM_REPO) when set, else the walk-up from the working folder.
// Precedence: explicit --repo > C4MP_REPO > walk-up.

function tempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** A repo (with .git) holding one board item titled `title`. */
function boardRepo(prefix: string, title: string): string {
  const repo = tempDir(prefix);
  fs.mkdirSync(path.join(repo, '.git'));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
  const r = runCli(['board', 'add', '--repo', repo, '--title', title, '--kind', 'task', '--yes']);
  if (r.status !== 0) throw new Error(r.stderr);
  return repo;
}

/** The env of a child: the suite's env without any repo variable, plus `extra`. */
function envWith(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.C4MP_REPO;
  delete env.C4PM_REPO;
  return { ...env, ...extra };
}

/** The titles `board list --json` prints. */
function titles(stdout: string): string[] {
  const out = JSON.parse(stdout) as { items?: { title: string }[]; boards?: { items: { title: string }[] }[] };
  const items = out.items ?? (out.boards ?? []).flatMap((b) => b.items);
  return items.map((i) => i.title);
}

describe('repoDefault (b1164)', () => {
  const cwd = tempDir('c4mp-b1164-unit-');

  it('no variable -> the walk-up from the working folder (unchanged behaviour)', () => {
    expect(repoDefault({}, cwd)).toEqual({ repo: defaultRepoRoot(cwd), source: 'walk' });
  });

  it('an empty C4MP_REPO counts as unset', () => {
    expect(repoDefault({ C4MP_REPO: '' }, cwd).source).toBe('walk');
  });

  it('C4MP_REPO -> that path, resolved against the working folder', () => {
    expect(repoDefault({ C4MP_REPO: '/x/y' }, cwd)).toEqual({ repo: path.resolve('/x/y'), source: 'env', name: 'C4MP_REPO' });
    expect(repoDefault({ C4MP_REPO: 'sub' }, cwd).repo).toBe(path.join(cwd, 'sub'));
  });

  it('the legacy C4PM_REPO is read too; C4MP_REPO wins over it', () => {
    expect(repoDefault({ C4PM_REPO: '/old' }, cwd)).toEqual({ repo: path.resolve('/old'), source: 'env', name: 'C4PM_REPO' });
    expect(repoDefault({ C4MP_REPO: '/new', C4PM_REPO: '/old' }, cwd)).toEqual({ repo: path.resolve('/new'), source: 'env', name: 'C4MP_REPO' });
  });

  it('isSameOrInside', () => {
    expect(isSameOrInside('/a/b', '/a/b')).toBe(true);
    expect(isSameOrInside('/a/b', '/a/b/c')).toBe(true);
    expect(isSameOrInside('/a/b', '/a/bc')).toBe(false);
    expect(isSameOrInside('/a/b', '/a')).toBe(false);
  });
});

describe('C4MP_REPO through the real CLI (b1164)', () => {
  let a = '';
  let b = '';
  beforeAll(() => {
    a = boardRepo('c4mp-b1164-a-', 'Item of A');
    b = boardRepo('c4mp-b1164-b-', 'Item of B');
  });

  it('no variable: the walk-up from the working folder, no note (unchanged)', () => {
    const r = runCli(['board', 'list', '--json'], { cwd: path.join(b, 'src'), env: envWith({ C4MP_NO_NOTES: '' }) });
    expect(r.status).toBe(0);
    expect(titles(r.stdout)).toEqual(['Item of B']);
    expect(r.stderr).toBe('');
  }, SPAWN_TIMEOUT_MS);

  it('C4MP_REPO beats the walk-up', () => {
    const r = runCli(['board', 'list', '--json'], { cwd: b, env: envWith({ C4MP_REPO: a }) });
    expect(r.status).toBe(0);
    expect(titles(r.stdout)).toEqual(['Item of A']);
  }, SPAWN_TIMEOUT_MS);

  it('the legacy C4PM_REPO works the same way', () => {
    const r = runCli(['board', 'list', '--json'], { cwd: b, env: envWith({ C4PM_REPO: a }) });
    expect(r.status).toBe(0);
    expect(titles(r.stdout)).toEqual(['Item of A']);
  }, SPAWN_TIMEOUT_MS);

  it('an explicit --repo beats C4MP_REPO (and prints no note)', () => {
    const r = runCli(['board', 'list', '--json', '--repo', b], { cwd: b, env: envWith({ C4MP_REPO: a, C4MP_NO_NOTES: '' }) });
    expect(r.status).toBe(0);
    expect(titles(r.stdout)).toEqual(['Item of B']);
    expect(r.stderr).toBe('');
  }, SPAWN_TIMEOUT_MS);

  it('C4MP_REPO naming another repo than the working folder: one stderr note naming the variable', () => {
    const r = runCli(['board', 'list'], { cwd: b, env: envWith({ C4MP_REPO: a, C4MP_NO_NOTES: '' }) });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Item of A');
    expect(r.stderr).toBe(`note: using C4MP_REPO=${a} (the working folder belongs to ${b}); give --repo to override\n`);
  }, SPAWN_TIMEOUT_MS);

  it('C4MP_REPO naming the repo the working folder is in: no note', () => {
    const r = runCli(['board', 'list'], { cwd: path.join(a, 'src'), env: envWith({ C4MP_REPO: a, C4MP_NO_NOTES: '' }) });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Item of A');
    expect(r.stderr).toBe('');
  }, SPAWN_TIMEOUT_MS);

  it('a C4MP_REPO that is not a folder: exit 1, the error names C4MP_REPO, nothing created', () => {
    const missing = path.join(a, 'no-such-folder');
    const r = runCli(['board', 'add', '--title', 'T', '--kind', 'task', '--yes'], { cwd: b, env: envWith({ C4MP_REPO: missing }) });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`error: invalid: C4MP_REPO is not a directory: ${missing} (unset it or give --repo)\n`);
    expect(fs.existsSync(missing)).toBe(false);
  }, SPAWN_TIMEOUT_MS);

  it('a bad C4MP_REPO with --json: one JSON error object on stdout naming C4MP_REPO', () => {
    const missing = path.join(a, 'gone');
    const r = runCli(['board', 'list', '--json'], { cwd: b, env: envWith({ C4MP_REPO: missing }) });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe('');
    expect(JSON.parse(r.stdout)).toEqual({
      ok: false,
      command: 'board list',
      error: { code: 'invalid', message: `C4MP_REPO is not a directory: ${missing} (unset it or give --repo)` },
    });
  }, SPAWN_TIMEOUT_MS);

  it('a bad C4MP_REPO does not matter when --repo is given', () => {
    const r = runCli(['board', 'list', '--json', '--repo', b], { cwd: b, env: envWith({ C4MP_REPO: path.join(a, 'gone') }) });
    expect(r.status).toBe(0);
    expect(titles(r.stdout)).toEqual(['Item of B']);
  }, SPAWN_TIMEOUT_MS);
});

describe('the MCP server takes its repo from C4MP_REPO too (b1164)', () => {
  it('c4mp mcp without --repo answers for the C4MP_REPO repo, stdout pure JSON', () => {
    const a = boardRepo('c4mp-b1164-mcp-', 'Item');
    fs.writeFileSync(path.join(a, 'src', 'only_in_a.ts'), 'export function onlyInA(): number { return 1; }\n');
    const other = tempDir('c4mp-b1164-cwd-');
    fs.mkdirSync(path.join(other, '.git'));
    const input =
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) + '\n' +
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'find', arguments: { query: 'onlyInA' } } }) + '\n';
    const r = runCli(['mcp'], { cwd: other, input, env: envWith({ C4MP_REPO: a }) });
    expect(r.status).toBe(0);
    const msgs = r.stdout.split('\n').filter((l) => l !== '').map((l) => JSON.parse(l));
    expect(msgs[1].result.content[0].text).toContain('onlyInA');
  }, SPAWN_TIMEOUT_MS);
});
