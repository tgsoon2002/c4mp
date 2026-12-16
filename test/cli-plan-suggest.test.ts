import * as fs from 'fs';
import * as path from 'path';
import { runPlanCli, makeRepo, writeSource } from './helpers/planEditHarness';
import { parseApplyOps, isCmdError } from '../src/services/planOps';
import { runCheck } from '../src/query/check';
import { buildTools } from '../src/mcp/tools';
import type { ToolDef } from '../src/mcp/server';

// b332 (SUG-2): `c4mp plan suggest [element]`, in-process on tmp repos: text, --json, --ops, the round trip through
// plan apply, the element filter and --min-score.
const PLAN = [
  'model {',
  "  app = system 'App' {",
  "    api = container 'Api' {",
  "      auth = component 'Auth'",
  "      billing = component 'Billing'",
  "      linked = component 'Linked' {",
  '        link ../../../../src/linked/',
  '      }',
  '    }',
  '  }',
  '}',
  '',
].join('\n');

let repo: ReturnType<typeof makeRepo>;
beforeEach(() => {
  repo = makeRepo('c4mp-suggest-', { 'a.c4': PLAN });
  writeSource(repo.root, repo.planDir, 'src/auth/login.ts', "import { pay } from '../billing/pay';\nexport function login(): void { pay(); }\n");
  writeSource(repo.root, repo.planDir, 'src/auth/logout.ts', 'export function logout(): void {}\n');
  writeSource(repo.root, repo.planDir, 'src/billing/pay.ts', 'export function pay(): void {}\n');
  writeSource(repo.root, repo.planDir, 'src/linked/x.ts', 'export function x(): void {}\n');
});
afterEach(() => { fs.rmSync(repo.root, { recursive: true, force: true }); });

const text = () => fs.readFileSync(repo.files['a.c4'], 'utf-8');
const suggest = (...args: string[]) => runPlanCli(['plan', 'suggest', ...args, '--repo', repo.root]);
const unownedFiles = (): string[] =>
  runCheck(repo.root, {}, {})!.findings.filter((f) => f.rule === 'unplanned-code' || f.rule === 'unassigned-code').map((f) => f.id).sort();

describe('c4mp plan suggest', () => {
  it('text: each unlinked element with its candidates, score and reasons, then the accept line; writes nothing', async () => {
    const r = await suggest();
    expect([r.code, r.stderr]).toEqual([0, '']);
    const lines = r.stdout.split('\n');
    expect(lines).toContain("app.api.auth  component  'Auth'");
    expect(lines).toContain("app.api.billing  component  'Billing'");
    expect(r.stdout).not.toContain('app.api.linked');
    const at = lines.indexOf("app.api.auth  component  'Auth'");
    expect(lines[at + 1]).toMatch(/^ {2}\d\.\d\d {2}src\/auth\/$/);
    expect(lines[at + 2]).toMatch(/^ {8}.*name match: auth/);
    expect(lines).toContain("app.api  container  'Api'");
    expect(r.stdout).toContain('3 elements without links; 3 with a best candidate.');
    expect(r.stdout).toContain(`c4mp plan suggest --ops --repo ${repo.root} > links.json && c4mp plan apply links.json --repo ${repo.root} --yes`);
    expect(r.stdout).toContain(`| c4mp plan apply - --repo ${repo.root} --yes`);
    expect(text()).toBe(PLAN);
  });

  it('--json: every candidate with score and reasons; --ops: an ops file parseApplyOps accepts', async () => {
    const j = await suggest('--json');
    expect(j.code).toBe(0);
    const parsed = JSON.parse(j.stdout);
    expect(parsed.minScore).toBe(0);
    expect(parsed.suggestions.map((s: { id: string }) => s.id)).toEqual(['app.api', 'app.api.auth', 'app.api.billing']);
    expect(parsed.suggestions[1].candidates[0]).toMatchObject({ path: 'src/auth/', score: expect.any(Number), reasons: expect.any(Array) });
    expect(parsed.suggestions[1].candidates.length).toBeLessThanOrEqual(3);

    const o = await suggest('--ops');
    expect([o.code, o.stderr]).toEqual([0, '']);
    const ops = parseApplyOps(o.stdout);
    expect(isCmdError(ops)).toBe(false);
    const file = JSON.parse(o.stdout);
    expect(file.schemaVersion).toBe(1);
    expect(file.ops.map((op: { target: string }) => op.target)).toEqual(['app.api', 'app.api.auth', 'app.api.billing']);
    expect(file.ops.slice(1)).toEqual([
      { op: 'link', target: 'app.api.auth', path: 'src/auth/' }, { op: 'link', target: 'app.api.billing', path: 'src/billing/' },
    ]);
    // the best candidate of each element = the first candidate of --json
    expect(file.ops.map((op: { path: string }) => op.path)).toEqual(parsed.suggestions.map((s: { candidates: { path: string }[] }) => s.candidates[0].path));
    const both = await suggest('--ops', '--json');
    expect(both.code).toBe(1);
  });

  it('round trip: suggest --ops, then plan apply --yes links the element; check has one fewer unowned file', async () => {
    const before = unownedFiles();
    expect(before).toEqual(expect.arrayContaining(['src/billing/pay.ts']));
    const o = await suggest('billing', '--ops');
    const file = path.join(repo.root, 'links.json');
    fs.writeFileSync(file, o.stdout);
    const a = await runPlanCli(['plan', 'apply', file, '--repo', repo.root, '--yes']);
    expect([a.code, a.stderr]).toEqual([0, '']);
    expect(text()).toContain('link ../../../../src/billing/');
    expect(unownedFiles()).toEqual(before.filter((f) => f !== 'src/billing/pay.ts'));
    const again = await suggest();
    expect(again.stdout).not.toContain('app.api.billing');
    expect(again.stdout).toContain('2 elements without links');
  });

  it('element filter: one element by local id (also a linked one); an unknown element is not-found', async () => {
    const r = await suggest('billing', '--json');
    expect(JSON.parse(r.stdout).suggestions.map((s: { id: string }) => s.id)).toEqual(['app.api.billing']);
    const l = await suggest('linked', '--json');
    expect(JSON.parse(l.stdout).suggestions.map((s: { id: string }) => s.id)).toEqual(['app.api.linked']);
    const bad = await suggest('nope');
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("no element matches 'nope'");
  });

  it('--min-score drops weak candidates from the list and the ops; --top limits the candidates; bad values are refused', async () => {
    const all = JSON.parse((await suggest('--json', '--top', '5')).stdout);
    const scores: number[] = all.suggestions.flatMap((s: { candidates: { score: number }[] }) => s.candidates.map((c) => c.score));
    const cut = [...new Set(scores)].sort((a, b) => a - b)[1];
    const some = JSON.parse((await suggest('--json', '--top', '5', '--min-score', String(cut))).stdout);
    for (const s of some.suggestions) for (const c of s.candidates) expect(c.score).toBeGreaterThanOrEqual(cut);
    expect(some.suggestions.flatMap((s: { candidates: unknown[] }) => s.candidates).length).toBeLessThan(scores.length);
    const none = await suggest('--ops', '--min-score', '1');
    const kept = JSON.parse(none.stdout).ops;
    expect(kept.length).toBeLessThan(3);
    const noneText = await suggest('--min-score', '1');
    if (kept.length < 3) expect(noneText.stdout).toContain('no candidate at or above 1');
    const one = JSON.parse((await suggest('--json', '--top', '1')).stdout);
    for (const s of one.suggestions) expect(s.candidates.length).toBeLessThanOrEqual(1);
    expect((await suggest('--min-score', '2')).code).toBe(1);
    expect((await suggest('--top', '0')).code).toBe(1);
  });
});

// b1170: MCP plan_suggest_links = `plan suggest [element] --json` (or `--ops` with ops: true) on the same repo, through
// planSuggestService over the server context's scan session. Read-only.
describe('MCP plan_suggest_links (b1170)', () => {
  interface ToolResult { content: { type: string; text: string }[]; isError?: boolean }
  const call = async (tools: ToolDef[], args: Record<string, unknown>): Promise<ToolResult> =>
    (await tools.find((t) => t.name === 'plan_suggest_links')!.handler(args)) as ToolResult;
  const body = (r: ToolResult): unknown => JSON.parse(r.content[0].text);

  it('no args = plan suggest --json; ops: true = plan suggest --ops; the plan is not written', async () => {
    const tools = buildTools(repo.root, {});
    const j = await call(tools, {});
    expect(j.isError).toBeUndefined();
    expect(body(j)).toEqual(JSON.parse((await suggest('--json')).stdout));
    const o = await call(tools, { ops: true });
    expect(body(o)).toEqual(JSON.parse((await suggest('--ops')).stdout));
    expect(text()).toBe(PLAN);
  });

  it('element, top and min_score = the CLI with the same options', async () => {
    const tools = buildTools(repo.root, {});
    expect(body(await call(tools, { element: 'billing', top: 1 }))).toEqual(JSON.parse((await suggest('billing', '--json', '--top', '1')).stdout));
    expect(body(await call(tools, { element: 'linked' }))).toEqual(JSON.parse((await suggest('linked', '--json')).stdout));
    expect(body(await call(tools, { min_score: 0.5, ops: true }))).toEqual(JSON.parse((await suggest('--ops', '--min-score', '0.5')).stdout));
    expect(body(await call(tools, { top: 5, min_score: 0.3 }))).toEqual(JSON.parse((await suggest('--json', '--top', '5', '--min-score', '0.3')).stdout));
  });

  it('an unknown element is the CLI --json refusal with isError; bad top / min_score / ops are invalid', async () => {
    const tools = buildTools(repo.root, {});
    const bad = await call(tools, { element: 'nope' });
    expect(bad.isError).toBe(true);
    expect(body(bad)).toEqual(JSON.parse((await suggest('nope', '--json')).stdout));
    expect(body(bad)).toMatchObject({ ok: false, command: 'suggest', error: { code: 'not-found' } });
    for (const args of [{ top: 0 }, { top: 1.5 }, { min_score: 2 }, { min_score: 'x' }, { ops: 'yes' }, { element: 3 }]) {
      const r = await call(tools, args);
      expect(r.isError).toBe(true);
      expect((body(r) as { error: { code: string } }).error.code).toBe('invalid');
    }
  });

  it('a repo without .c4 files: the CLI no-plan objects', async () => {
    fs.rmSync(repo.files['a.c4']);
    const tools = buildTools(repo.root, {});
    expect(body(await call(tools, {}))).toEqual(JSON.parse((await suggest('--json')).stdout));
    expect(body(await call(tools, { ops: true }))).toEqual({ schemaVersion: 1, ops: [] });
  });

  it('a code change between calls is seen: the server context (and its scan session) is rebuilt, as for every MCP tool', async () => {
    const tools = buildTools(repo.root, {});
    await call(tools, {});
    fs.writeFileSync(path.join(repo.root, 'src', 'billing', 'pay.ts'), 'export function pay(): void {}\nexport function refund(): void {}\n');
    // a code change is seen (the context rebuilds on the fingerprint), as every MCP tool does
    const after = body(await call(tools, { element: 'billing', top: 5 })) as { suggestions: { candidates: { path: string }[] }[] };
    expect(after).toEqual(JSON.parse((await suggest('billing', '--json', '--top', '5')).stdout));
  });
});
