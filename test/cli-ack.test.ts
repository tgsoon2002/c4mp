import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCli } from './helpers/runCli';

// FIND-3 (b326, K2(b-d)): `c4mp ack add|list|remove` and how `c4mp check` / `status` treat acknowledged findings.
// Real CLI on a copy of the transitive-shared fixture: 3 critical + 2 warning unassigned/parse findings, 2 shared-auto info.

const FIX = path.join(__dirname, 'fixtures', 'transitive-shared');

function copyRepo(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-ack-')));
  fs.cpSync(FIX, dir, { recursive: true });
  fs.mkdirSync(path.join(dir, '.c4mp'));
  return dir;
}

const ackFile = (repo: string) => path.join(repo, '.c4mp', 'projects', 'transitive-shared', 'acknowledged.json');

describe('c4mp ack + check (FIND-3)', () => {
  let repo: string;
  let jsonBefore: string;
  beforeAll(() => {
    repo = copyRepo();
    jsonBefore = runCli(['check', '--repo', repo, '--format', 'json']).stdout;
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('without an ack file the JSON has no acknowledged key', () => {
    expect(jsonBefore).not.toContain('acknowledged');
    expect(JSON.parse(jsonBefore).filter((x: { rule: string }) => x.rule === 'shared-auto')).toHaveLength(2);
  });

  it('ack add is a dry run without --yes and says what the entry covers', () => {
    const r = runCli(['ack', 'add', 'shared-auto', '--glob', 'src/**', '--reason', 'shared on purpose', '--repo', repo]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('covers 2 findings (0 critical, 0 warning, 2 info)');
    expect(r.stdout).toContain('dry run: nothing written');
    expect(fs.existsSync(ackFile(repo))).toBe(false);
  });

  it('acking the shared-auto glob leaves one summary line in the text check', () => {
    expect(runCli(['ack', 'add', 'shared-auto', '--glob', 'src/**', '--reason', 'shared on purpose', '--repo', repo, '--yes']).status).toBe(0);
    const text = runCli(['check', '--repo', repo, '--all']).stdout;
    expect(text).not.toMatch(/shared-auto/);
    expect(text.split('\n').filter((l) => l.includes('acknowledged'))).toEqual(['2 acknowledged in acknowledged.json']);
    expect(text.split('\n')[0]).toMatch(/· 5 findings \(3 critical, 2 warning, 0 info\)$/);
    const json = JSON.parse(runCli(['check', '--repo', repo, '--format', 'json']).stdout) as { rule: string; acknowledged?: boolean }[];
    expect(json.filter((x) => x.rule === 'shared-auto').map((x) => x.acknowledged)).toEqual([true, true]);
    expect(runCli(['check', '--repo', repo, '--format', 'github']).stdout).not.toContain('shared-auto');
  });

  it('a duplicate entry is refused', () => {
    const r = runCli(['ack', 'add', 'shared-auto', '--glob', 'src/**', '--reason', 'again', '--repo', repo, '--yes']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('already acknowledged');
  });

  it('acking a critical finding is refused without --force', () => {
    const r = runCli(['ack', 'add', 'unassigned-code', '--id', 'src/lonely.ts#lonely', '--reason', 'x', '--repo', repo, '--yes']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/covers 1 critical finding; acknowledging a critical finding needs --force/);
    expect(fs.readFileSync(ackFile(repo), 'utf8')).not.toContain('lonely');
  });

  it('--fail-on ignores acknowledged findings (critical acked with --force)', () => {
    expect(runCli(['check', '--repo', repo, '--fail-on', 'critical']).status).toBe(1);
    const r = runCli(['ack', 'add', 'unassigned-code', '--glob', 'src/**', '--reason', 'legacy', '--force', '--repo', repo, '--yes']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('--force: 3 critical findings are acknowledged');
    expect(runCli(['check', '--repo', repo, '--fail-on', 'critical']).status).toBe(0);
    expect(runCli(['check', '--repo', repo, '--fail-on', 'warning']).status).toBe(1);   // the code-parse-error warning
    expect(runCli(['status', '--repo', repo]).stdout).toContain('Plan: 1 .c4 files, 0 critical, 1 warning, 0 info, 6 acknowledged');
  });

  it('a stale entry is reported as an info finding and on the ack line; list marks it; remove drops it', () => {
    expect(runCli(['ack', 'add', 'planned-not-built', '--id', 'app.gone', '--reason', 'later', '--repo', repo, '--yes']).status).toBe(0);
    const json = JSON.parse(runCli(['check', '--repo', repo, '--format', 'json']).stdout) as { severity: string; rule: string; id: string }[];
    expect(json.filter((x) => x.rule === 'stale-ack')).toEqual([expect.objectContaining({ severity: 'info', id: 'acknowledged.json#planned-not-built:app.gone' })]);
    expect(runCli(['check', '--repo', repo]).stdout).toContain('1 stale ack matches nothing: planned-not-built id app.gone');
    expect(runCli(['check', '--repo', repo, '--fail-on', 'info']).status).toBe(1);
    expect(runCli(['ack', 'list', '--repo', repo]).stdout).toMatch(/planned-not-built {2}id app\.gone {2}stale: covers nothing/);
    const listed = JSON.parse(runCli(['ack', 'list', '--repo', repo, '--json']).stdout);
    expect(listed.stale).toBe(1);
    expect(listed.entries.map((e: { covers: number }) => e.covers)).toEqual([2, 4, 0]);
    const rm = runCli(['ack', 'remove', 'planned-not-built', '--id', 'app.gone', '--repo', repo, '--yes']);
    expect(rm.status).toBe(0);
    expect(runCli(['check', '--repo', repo, '--format', 'json']).stdout).not.toContain('stale-ack');
  });

  it('removing every entry gives the JSON of a repo with no ack file back', () => {
    runCli(['ack', 'remove', 'shared-auto', '--glob', 'src/**', '--repo', repo, '--yes']);
    runCli(['ack', 'remove', 'unassigned-code', '--glob', 'src/**', '--repo', repo, '--yes']);
    expect(runCli(['check', '--repo', repo, '--format', 'json']).stdout).toBe(jsonBefore);
  });

  it('an invalid ack file is a warning finding of check and refuses ack add', () => {
    fs.writeFileSync(ackFile(repo), '{"schemaVersion":1}');
    const json = JSON.parse(runCli(['check', '--repo', repo, '--format', 'json']).stdout) as { rule: string; severity: string }[];
    expect(json.filter((x) => x.rule === 'ack-file-invalid').map((x) => x.severity)).toEqual(['warning']);
    const r = runCli(['ack', 'add', 'shared-auto', '--glob', 'src/**', '--reason', 'x', '--repo', repo]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('acknowledged.json is invalid');
  });
});
