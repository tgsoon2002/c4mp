import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { tryResolveProject } from '../src/outputs';
import { boardFileFor } from '../src/board/load';
import { CLI_JS } from './helpers/runCli';

// FIND-2 (b323, K2(g)): `c4mp check` text hides info behind one summary line, --all shows it; --format json, --format
// github and the exit code (--fail-on) do not change with --all. Real CLI, like cli-board-check.test.ts.

const projectRoot = path.resolve(__dirname, '..');
const check = (repo: string, extra: string[] = []) =>
  spawnSync(process.execPath, [CLI_JS, 'check', '--repo', repo, ...extra], { cwd: projectRoot, encoding: 'utf8' });

/** A valid plan with an anchor and a board: one warning (board-dead-link) and one info (board-overdue). */
function buildRepo(): string {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-find2-'));
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(path.join(repo, '.c4pm'));
  fs.writeFileSync(path.join(repo, 'src', 'architecture.c4'), `specification {
  element system
  element container
}

model {
  app = system 'App' {
    api = container 'API' { technology 'Node' }
  }
}
`);
  const file = boardFileFor(tryResolveProject(repo)!);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const item = { id: 'b1', title: 'T', kind: 'task', status: 'planned', dependsOn: [], tags: [], links: ['x'], due: '2000-01-01' };
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, boards: [{ id: 'main', name: 'Main', items: [item] }] }));
  return repo;
}

describe('c4mp check text: info hidden, --all (FIND-2)', () => {
  let repo: string;
  beforeAll(() => { repo = buildRepo(); });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('default: the warning shows, the info finding is one summary line', () => {
    const r = check(repo);
    expect(r.stdout).toMatch(/^warning\s+board-dead-link/m);
    expect(r.stdout).not.toMatch(/^info\s/m);
    expect(r.stdout).toMatch(/^\d+ info hidden: .*board-overdue x1.* - use --all to show$/m);
  });

  it('--all shows the info finding and no summary line', () => {
    const r = check(repo, ['--all']);
    expect(r.stdout).toMatch(/^info\s+board-overdue\s+b1/m);
    expect(r.stdout).not.toContain('hidden');
  });

  it('--format json and github are the same with and without --all; --fail-on is unchanged', () => {
    const json = check(repo, ['--format', 'json']).stdout;
    expect(check(repo, ['--format', 'json', '--all']).stdout).toBe(json);
    expect(JSON.parse(json).map((f: { rule: string }) => f.rule)).toContain('board-overdue');
    expect(check(repo, ['--format', 'github', '--all']).stdout).toBe(check(repo, ['--format', 'github']).stdout);
    expect(check(repo, ['--fail-on', 'warning']).status).toBe(1);
    expect(check(repo, ['--fail-on', 'critical']).status).toBe(0);
  });
});
