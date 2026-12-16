import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { isAcknowledged, runCheck } from '../src/query/check';
import { commitsSince, gitHistoryState, lineChangesSince } from '../src/history/git';
import { LINK_DRIFT_LINES } from '../src/c4/linkDrift';
import { runCli } from './helpers/runCli';
import { markerAboveTmp } from './helpers/anchor';
import { buildTools } from '../src/mcp/tools';
import type { ToolDef } from '../src/mcp/server';

// A temp folder under a git work tree (TMPDIR inside a checkout) cannot be "no git": those checks are skipped then.
const itNoGit = markerAboveTmp() ? it.skip : it;

// b333 (DRIFT-1, K7): link drift from git, opt-in `check --link-drift`. A fixture repo with real commits: the plan sets
// the links (commit 1), then the linked code changes (commit 2, 3) above or below the threshold.

const PLAN = `specification {
  element system
  element component
}

model {
  shop = system 'Shop' {
    orders = component 'Orders' {
      description 'Takes orders'
      link ./orders.ts
      metadata {
        status 'done'
        owner 'K'
      }
    }
    create = component 'Create' {
      link ./orders.ts#createOrder
      metadata {
        status 'done'
        owner 'K'
      }
    }
    small = component 'Small' {
      link ./small.ts
      metadata {
        status 'done'
        owner 'K'
      }
    }
    later = component 'Later' {
      link ./orders.ts
      metadata {
        status 'planned'
      }
    }
  }
}
`;

const CREATE = ['export function createOrder(id: string): string {', '  return id;', '}', ''].join('\n');
const filler = (name: string, n: number): string =>
  [`export function ${name}(): number {`, ...Array.from({ length: n }, (_, i) => `  const v${i} = ${i};`), '  return 0;', '}', ''].join('\n');

const git = (repo: string, ...args: string[]): string =>
  execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function commitAll(repo: string, msg: string): void {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', msg);
}

/** Commit 1: plan + code; commit 2: orders.ts grows by `grow` lines (createOrder untouched), small.ts by 7. */
function makeRepo(grow: number): string {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-drift-')));
  fs.mkdirSync(path.join(repo, '.c4mp'));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'package.json'), '{ "name": "drift-fixture", "version": "1.0.0" }\n');
  fs.writeFileSync(path.join(repo, 'src', 'architecture.c4'), PLAN);
  fs.writeFileSync(path.join(repo, 'src', 'orders.ts'), CREATE);
  fs.writeFileSync(path.join(repo, 'src', 'small.ts'), filler('small', 1));
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'commit.gpgsign', 'false');
  commitAll(repo, 'plan and code');
  fs.appendFileSync(path.join(repo, 'src', 'orders.ts'), filler('other', grow - 3));
  fs.writeFileSync(path.join(repo, 'src', 'small.ts'), filler('small', 8));
  commitAll(repo, 'code grows');
  return repo;
}

const drift = (repo: string, cli = {}) =>
  (runCheck(repo, cli, { linkDrift: true })?.findings ?? []).filter((f) => f.rule === 'link-drift');

describe('link drift (b333, check --link-drift)', () => {
  const repos: string[] = [];
  const repo = (grow: number): string => { const r = makeRepo(grow); repos.push(r); return r; };
  afterAll(() => { for (const r of repos) fs.rmSync(r, { recursive: true, force: true }); });

  it('a linked file changed past the threshold gives one info finding; below it, a planned element and an untouched function give none', () => {
    const r = repo(LINK_DRIFT_LINES + 20);
    const found = drift(r);
    expect(found.map((f) => [f.severity, f.id])).toEqual([['info', 'shop.orders']]);
    expect(found[0].message).toMatch(/^Orders links src\/orders\.ts: 120 lines changed \(\+120 -0\) in 1 commit since the link was set \([0-9a-f]{7}, \d{4}-\d\d-\d\d\)/);
    const result = runCheck(r, {}, { linkDrift: true });
    expect(result?.linkDrift).toMatchObject({ checked: 3, findings: 1, note: null });
  });

  it('below the threshold: no finding', () => {
    expect(drift(repo(LINK_DRIFT_LINES - 10))).toEqual([]);
  });

  it('the threshold comes from config linkDrift.lines', () => {
    const r = repo(20);
    fs.writeFileSync(path.join(r, '.c4mprc.json'), JSON.stringify({ linkDrift: { lines: 5 } }));
    expect(drift(r).map((f) => f.id)).toEqual(['shop.orders', 'shop.small']);
    fs.writeFileSync(path.join(r, '.c4mprc.json'), JSON.stringify({ linkDrift: { lines: 0 } }));
    expect(() => drift(r)).toThrow('linkDrift.lines must be a whole number >= 1');
  });

  it('a path#name link counts the function lines only (git log -L)', () => {
    const r = repo(LINK_DRIFT_LINES + 20);
    fs.writeFileSync(path.join(r, '.c4mprc.json'), JSON.stringify({ linkDrift: { lines: 10 } }));
    expect(drift(r).map((f) => f.id)).toEqual(['shop.orders']);
    const body = fs.readFileSync(path.join(r, 'src', 'orders.ts'), 'utf8');
    const bigger = ['export function createOrder(id: string): string {', ...Array.from({ length: 12 }, (_, i) => `  const c${i} = ${i};`), '  return id;', '}'].join('\n');
    fs.writeFileSync(path.join(r, 'src', 'orders.ts'), body.replace(CREATE.trimEnd(), bigger));
    commitAll(r, 'createOrder grows');
    const found = drift(r).find((f) => f.id === 'shop.create');
    expect(found?.message).toMatch(/^Create links src\/orders\.ts#createOrder: 12 lines changed \(\+12 -0\) in 1 commit/);
  });

  it('a committed description edit marks the element reviewed; an uncommitted link line is not measured yet', () => {
    const r = repo(LINK_DRIFT_LINES + 20);
    const planFile = path.join(r, 'src', 'architecture.c4');
    fs.writeFileSync(planFile, PLAN.replace("description 'Takes orders'", "description 'Takes and checks orders'"));
    expect(drift(r)).toEqual([]);   // not committed: just reviewed
    commitAll(r, 'review orders');
    expect(drift(r)).toEqual([]);
  });

  it('an ack entry silences it like any finding', () => {
    const r = repo(LINK_DRIFT_LINES + 20);
    const dir = path.join(r, '.c4mp', 'projects', 'drift-fixture');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'acknowledged.json'), JSON.stringify({
      schemaVersion: 1, entries: [{ rule: 'link-drift', id: 'shop.orders', reason: 'reviewed', added: '2026-12-08' }],
    }));
    const result = runCheck(r, {}, { linkDrift: true });
    expect(result?.findings.filter((f) => f.rule === 'link-drift').map(isAcknowledged)).toEqual([true]);
    expect(result?.acks?.stale).toEqual([]);
  });

  it('without the flag nothing runs: no finding, no linkDrift result', () => {
    const r = repo(LINK_DRIFT_LINES + 20);
    const result = runCheck(r, {}, {});
    expect(result?.findings.some((f) => f.rule === 'link-drift')).toBe(false);
    expect(result?.linkDrift).toBeUndefined();
  });

  itNoGit('a shallow clone and a folder without git give one note and no finding', () => {
    const r = repo(LINK_DRIFT_LINES + 20);
    const shallow = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-drift-shallow-')));
    const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-drift-plain-')));
    repos.push(shallow, plain);
    execFileSync('git', ['clone', '-q', '--depth', '1', `file://${r}`, shallow], { stdio: 'ignore' });
    fs.mkdirSync(path.join(shallow, '.c4mp'));
    expect(gitHistoryState(shallow)).toEqual({ ok: false, reason: expect.stringContaining('shallow') });
    const s = runCheck(shallow, {}, { linkDrift: true });
    expect(s?.linkDrift).toMatchObject({ checked: 0, findings: 0, note: expect.stringMatching(/^link drift not checked: the clone is shallow/) });

    fs.cpSync(r, plain, { recursive: true, filter: (src) => path.basename(src) !== '.git' });
    expect(gitHistoryState(plain).ok).toBe(false);
    const p = runCheck(plain, {}, { linkDrift: true });
    expect(p?.findings.some((f) => f.rule === 'link-drift')).toBe(false);
    expect(p?.linkDrift?.note).toMatch(/not in a git work tree/);
  });

  it('commitsSince walks the parent map; lineChangesSince counts the + and - lines of a range', () => {
    const parents = new Map([['d', ['b', 'c']], ['c', ['a']], ['b', ['a']], ['a', []]]);
    expect([...commitsSince(parents, 'b')].sort()).toEqual(['c', 'd']);
    expect([...commitsSince(parents, 'a')].sort()).toEqual(['b', 'c', 'd']);
    const r = repo(LINK_DRIFT_LINES + 20);
    const first = git(r, 'rev-list', '--max-parents=0', 'HEAD').trim();
    expect(lineChangesSince(r, first, 'src/orders.ts', { start: 1, end: 3 })).toEqual({ commits: 0, added: 0, deleted: 0 });
  });

  itNoGit('CLI: --link-drift --all lists the finding; the note goes to stderr; the default JSON has no link-drift', () => {
    const r = repo(LINK_DRIFT_LINES + 20);
    const text = runCli(['check', '--repo', r, '--link-drift', '--all']);
    expect(text.stdout).toMatch(/^info {5}link-drift {6}shop\.orders {2}Orders links src\/orders\.ts: 120 lines changed/m);
    expect(runCli(['check', '--repo', r, '--format', 'json']).stdout).not.toContain('link-drift');
    const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-drift-cli-')));
    repos.push(plain);
    fs.cpSync(r, plain, { recursive: true, filter: (src) => path.basename(src) !== '.git' });
    const noGit = runCli(['check', '--repo', plain, '--link-drift', '--format', 'json']);
    expect(noGit.status).toBe(0);
    expect(noGit.stderr).toMatch(/^link drift not checked: .* is not in a git work tree$/m);
    expect(JSON.parse(noGit.stdout).some((f: { rule: string }) => f.rule === 'link-drift')).toBe(false);
  });

  it('CLI: git not found (empty PATH) gives the note, exit 0, and the other findings', () => {
    const r = repo(LINK_DRIFT_LINES + 20);
    const res = runCli(['check', '--repo', r, '--link-drift', '--format', 'json'], { env: { ...process.env, PATH: '' } });
    expect(res.status).toBe(0);
    expect(res.stderr).toContain('link drift not checked: git was not found');
    const rules = (JSON.parse(res.stdout) as { rule: string }[]).map((f) => f.rule);
    expect(rules).not.toContain('link-drift');
    expect(rules).toContain('split-file');
  });
});

// b1170: config linkDrift.followMoves (blame -w -M -C): a link block moved, re-indented, into another .c4 file after the
// code changed keeps the commit that set it, so the drift before the move still counts. Off (default): the move is the anchor.
describe('link drift follows plan moves (b1170, linkDrift.followMoves)', () => {
  const repos: string[] = [];
  afterAll(() => { for (const r of repos) fs.rmSync(r, { recursive: true, force: true }); });
  const ORDERS = PLAN.slice(PLAN.indexOf('    orders = component'), PLAN.indexOf('    create = component'));
  const moved = (): string => {
    const r = makeRepo(LINK_DRIFT_LINES + 20);
    repos.push(r);
    fs.writeFileSync(path.join(r, 'src', 'architecture.c4'), PLAN.replace(ORDERS, ''));
    const indented = ORDERS.split('\n').map((l) => (l ? `    ${l}` : l)).join('\n');
    fs.writeFileSync(path.join(r, 'src', 'orders.c4'), `model {\n  extend shop {\n    core = container 'Core' {\n${indented}    }\n  }\n}\n`);
    commitAll(r, 'move Orders into core in orders.c4');
    return r;
  };

  it('off (default): the move commit is the anchor, no finding; on: the first commit, the finding', () => {
    const r = moved();
    expect(runCheck(r, {}, {})!.findings.filter((f) => f.rule === 'dead-link' || f.rule === 'parse-error')).toEqual([]);
    expect(drift(r)).toEqual([]);
    fs.writeFileSync(path.join(r, '.c4mprc.json'), JSON.stringify({ linkDrift: { followMoves: true } }));
    const found = drift(r);
    expect(found.map((f) => f.id)).toEqual(['shop.core.orders']);
    expect(found[0].message).toMatch(/120 lines changed \(\+120 -0\) in 1 commit since the link was set/);
  });

  it('followMoves must be true or false', () => {
    const r = moved();
    fs.writeFileSync(path.join(r, '.c4mprc.json'), JSON.stringify({ linkDrift: { followMoves: 'yes' } }));
    expect(() => drift(r)).toThrow('linkDrift.followMoves must be true or false');
  });
});

// b1171: an ack of the opt-in rule link-drift is "not checked" in a run without --link-drift, never stale; with the flag
// it is stale when it matches no drift; ack add and ack list count it with the rule run.
describe('link-drift acks (b1171, opt-in rule not run = not checked)', () => {
  const repos: string[] = [];
  afterAll(() => { for (const r of repos) fs.rmSync(r, { recursive: true, force: true }); });
  const ackDir = (r: string): string => path.join(r, '.c4mp', 'projects', 'drift-fixture');
  const withAcks = (entries: { rule: string; id: string }[]): string => {
    const r = makeRepo(LINK_DRIFT_LINES + 20);
    repos.push(r);
    fs.mkdirSync(ackDir(r), { recursive: true });
    fs.writeFileSync(path.join(ackDir(r), 'acknowledged.json'), JSON.stringify({
      schemaVersion: 1, entries: entries.map((e) => ({ ...e, reason: 'reviewed', added: '2026-12-08' })),
    }));
    return r;
  };

  it('without the flag: no stale-ack finding, the entry is not checked, the ack line does not call it stale', () => {
    const r = withAcks([{ rule: 'link-drift', id: 'shop.orders' }]);
    const result = runCheck(r, {}, {});
    expect(result?.findings.some((f) => f.rule === 'stale-ack')).toBe(false);
    expect(result?.acks?.stale).toEqual([]);
    expect(result?.acks?.notChecked.map((a) => a.id)).toEqual(['shop.orders']);
    expect(result?.acks?.optInRan).toEqual([]);
    const text = runCli(['check', '--repo', r]).stdout;
    expect(text).not.toMatch(/stale/);
    expect(text).toContain('0 acknowledged in acknowledged.json; 1 not checked in this run (link-drift: check --link-drift)');
  });

  it('with the flag: an entry that matches no drift is a stale-ack; one that matches is acknowledged', () => {
    const r = withAcks([{ rule: 'link-drift', id: 'shop.orders' }, { rule: 'link-drift', id: 'shop.small' }]);
    const result = runCheck(r, {}, { linkDrift: true });
    expect(result?.acks?.optInRan).toEqual(['link-drift']);
    expect(result?.acks?.notChecked).toEqual([]);
    expect(result?.acks?.stale.map((a) => a.id)).toEqual(['shop.small']);
    expect(result?.findings.filter((f) => f.rule === 'stale-ack').map((f) => f.id)).toEqual(['acknowledged.json#link-drift:shop.small']);
    expect(result?.findings.filter((f) => f.rule === 'link-drift').map(isAcknowledged)).toEqual([true]);
    expect(runCli(['check', '--repo', r, '--link-drift']).stdout).toContain('1 acknowledged in acknowledged.json; 1 stale ack matches nothing: link-drift id shop.small');
  });

  it('with the flag but no git history (git not found): not checked, not stale', () => {
    const r = withAcks([{ rule: 'link-drift', id: 'shop.orders' }]);
    const res = runCli(['check', '--repo', r, '--link-drift', '--format', 'json'], { env: { ...process.env, PATH: '' } });
    expect(res.status).toBe(0);
    expect(res.stdout).not.toContain('stale-ack');
  });

  it('ack add link-drift counts the drift findings it covers (runs the rule) and says it is opt-in', () => {
    const r = withAcks([]);
    const add = runCli(['ack', 'add', 'link-drift', '--id', 'shop.orders', '--reason', 'reviewed', '--repo', r]);
    expect(add.status).toBe(0);
    expect(add.stdout).toContain('+ link-drift id shop.orders  "reviewed"  added');
    expect(add.stdout).toContain('covers 1 finding (0 critical, 0 warning, 1 info)');
    expect(add.stdout).toContain('note: link-drift is opt-in: counted with c4mp check --link-drift (git)');
    const none = runCli(['ack', 'add', 'link-drift', '--id', 'shop.small', '--reason', 'reviewed', '--repo', r]);
    expect(none.stdout).toContain('covers 0 findings');
    expect(none.stdout).toContain('c4mp check --link-drift reports it as a stale ack');
  });

  it('ack list counts a link-drift entry with the rule run: covers 1, not stale; a no-drift entry is stale', () => {
    const r = withAcks([{ rule: 'link-drift', id: 'shop.orders' }, { rule: 'link-drift', id: 'shop.small' }]);
    const out = JSON.parse(runCli(['ack', 'list', '--repo', r, '--json']).stdout) as { entries: { id: string; covers: number | null; notChecked?: string }[]; stale: number };
    expect(out.entries.map((e) => [e.id, e.covers, e.notChecked])).toEqual([['shop.orders', 1, undefined], ['shop.small', 0, undefined]]);
    expect(out.stale).toBe(1);
    const text = runCli(['ack', 'list', '--repo', r]).stdout;
    expect(text).toMatch(/link-drift {2}id shop\.orders {2}covers 1/);
    expect(text).toMatch(/link-drift {2}id shop\.small {2}stale: covers nothing/);
  });

  it('ack list without git history: the link-drift entry is not checked, not stale', () => {
    const r = withAcks([{ rule: 'link-drift', id: 'shop.orders' }]);
    const res = runCli(['ack', 'list', '--repo', r], { env: { ...process.env, PATH: '' } });
    expect(res.stdout).toMatch(/link-drift {2}id shop\.orders {2}not checked: link-drift is opt-in and did not run \(link drift not checked: git was not found/);
    expect(res.stdout).not.toMatch(/stale/);
  });
});

// b1170: MCP check link_drift (default false: the output stays the plain check's). With true the tool runs the rule as
// check --link-drift and tells collectFindings, so a link-drift ack is checked (covers or stale), never "not checked".
describe('MCP check link_drift (b1170)', () => {
  const repos: string[] = [];
  afterAll(() => { for (const r of repos) fs.rmSync(r, { recursive: true, force: true }); });
  interface ToolResult { content: { type: string; text: string }[]; isError?: boolean }
  const call = async (tools: ToolDef[], args: Record<string, unknown>): Promise<ToolResult> =>
    (await tools.find((t) => t.name === 'check')!.handler(args)) as ToolResult;
  const withAcks = (): string => {
    const r = makeRepo(LINK_DRIFT_LINES + 20);
    repos.push(r);
    const dir = path.join(r, '.c4mp', 'projects', 'drift-fixture');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'acknowledged.json'), JSON.stringify({
      schemaVersion: 1,
      entries: [
        { rule: 'link-drift', id: 'shop.orders', reason: 'reviewed', added: '2026-12-08' },
        { rule: 'link-drift', id: 'shop.small', reason: 'reviewed', added: '2026-12-08' },
      ],
    }));
    return r;
  };

  it('default and link_drift: false = the plain check, byte for byte (no link-drift, no stale-ack for its acks)', async () => {
    const r = withAcks();
    const tools = buildTools(r, {});
    const plain = (await call(tools, {})).content[0].text;
    expect(plain).toBe(JSON.stringify(runCheck(r, {}, {})!.findings));
    expect((await call(tools, { link_drift: false })).content[0].text).toBe(plain);
    expect(plain).not.toContain('link-drift');
    expect(plain).not.toContain('stale-ack');
  });

  it('link_drift: true = check --link-drift --format json: the drift finding acked, the no-drift ack stale', async () => {
    const r = withAcks();
    const res = await call(buildTools(r, {}), { link_drift: true });
    expect(res.isError).toBeUndefined();
    const findings = JSON.parse(res.content[0].text) as { rule: string; id: string; acknowledged?: boolean }[];
    expect(findings).toEqual(JSON.parse(runCli(['check', '--repo', r, '--link-drift', '--format', 'json']).stdout));
    expect(findings.filter((f) => f.rule === 'link-drift').map((f) => [f.id, f.acknowledged])).toEqual([['shop.orders', true]]);
    expect(findings.filter((f) => f.rule === 'stale-ack').map((f) => f.id)).toEqual(['acknowledged.json#link-drift:shop.small']);
  });

  it('group: true adds linkDrift only when asked; staleAcks then holds the no-drift entry', async () => {
    const r = withAcks();
    const tools = buildTools(r, {});
    const off = JSON.parse((await call(tools, { group: true })).content[0].text) as Record<string, unknown>;
    expect(Object.keys(off)).toEqual(['rows', 'hidden', 'acknowledged', 'staleAcks']);
    expect(off.staleAcks).toEqual([]);
    const on = JSON.parse((await call(tools, { group: true, link_drift: true })).content[0].text) as {
      staleAcks: { id: string }[]; linkDrift: { checked: number; findings: number; note: string | null };
    };
    expect(on.staleAcks.map((a) => a.id)).toEqual(['shop.small']);
    expect(on.linkDrift).toMatchObject({ checked: 3, findings: 1, note: null });
  });

  it('a non-boolean link_drift is invalid', async () => {
    const r = withAcks();
    const res = await call(buildTools(r, {}), { link_drift: 'yes' });
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0].text).error.code).toBe('invalid');
  });
});
