import * as fs from 'fs';
import * as path from 'path';
import { runPlanCli, makeRepo, writeSource } from './helpers/planEditHarness';

jest.mock('../src/history/meta', () => {
  const actual = jest.requireActual('../src/history/meta');
  return { ...actual, readMeta: jest.fn(actual.readMeta) };
});
jest.mock('../src/c4/check', () => {
  const actual = jest.requireActual('../src/c4/check');
  return { ...actual, checkPlan: jest.fn(actual.checkPlan) };
});

import { readMeta } from '../src/history/meta';
import { checkPlan } from '../src/c4/check';
import { loadPlanState } from '../src/services/planState';
import { applyOpsEdit, parseApplyOps } from '../src/services/planOps';
import { removeElement } from '../src/services/planFileEdits';
import { UID_RE } from '../src/util/uid';

// b325 (PLANOPS-2b): `c4mp plan apply <file>`, in-process on tmp repos.
const UID_AUTH = '00000000-0000-4000-8000-000000000002';
const PLAN = [
  'model {',
  "  app = system 'App' {",
  "    api = container 'Api' {",
  "      auth = component 'Auth' {",
  `        metadata { uid '${UID_AUTH}' }`,
  '      }',
  "      other = component 'Other' {",
  "        old_fn = function 'oldFn' {",
  "          metadata { status 'planned' signature 'oldFn(): void' }",
  '        }',
  '      }',
  "      billing = component 'Billing'",
  '    }',
  '  }',
  '}',
  '',
].join('\n');

let repo: ReturnType<typeof makeRepo>;
let opsFile: string;
beforeEach(() => {
  repo = makeRepo('c4mp-apply-', { 'a.c4': PLAN });
  writeSource(repo.root, repo.planDir, 'src/auth/login.ts', 'export function login(): void {}\n');
  writeSource(repo.root, repo.planDir, 'src/billing/pay.ts', 'export function pay(): void {}\n');
  opsFile = path.join(repo.root, 'ops.json');
  (readMeta as jest.Mock).mockClear();
  (checkPlan as jest.Mock).mockClear();
});
afterEach(() => { fs.rmSync(repo.root, { recursive: true, force: true }); });

const text = () => fs.readFileSync(repo.files['a.c4'], 'utf-8');
const writeOps = (ops: unknown[], file = opsFile) => fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, ops }));
const apply = (...args: string[]) => runPlanCli(['plan', 'apply', opsFile, ...args, '--repo', repo.root]);

describe('c4mp plan apply', () => {
  it('dry run by default: prints the diff of all ops, writes nothing; --yes writes them', async () => {
    writeOps([
      { op: 'link', target: 'auth', path: 'src/auth/login.ts' },
      { op: 'set', target: 'auth', pairs: ['status=in-progress', 'owner=K'] },
      { op: 'relate', from: 'billing', to: 'auth', label: 'checks login' },
    ]);
    const dry = await apply();
    expect([dry.code, dry.stderr]).toEqual([0, '']);
    expect(dry.stdout).toContain('3 ops: 3 to apply, 0 already done');
    expect(dry.stdout).toContain('dry run: nothing written');
    expect(text()).toBe(PLAN);
    const r = await apply('--yes');
    expect([r.code, r.stderr]).toEqual([0, '']);
    expect(text()).toContain("link ../../../../src/auth/login.ts");
    expect(text()).toContain("status 'in-progress'");
    expect(text()).toContain("-> app.api.auth 'checks login'");
  });

  it('50 link ops: one scan core and at most 2 checkPlan', async () => {
    const lines = PLAN.split('\n');
    const at = lines.indexOf("      billing = component 'Billing'");
    const comps = Array.from({ length: 50 }, (_, i) => `      c${i} = component 'C${i}'`);
    fs.writeFileSync(repo.files['a.c4'], [...lines.slice(0, at + 1), ...comps, ...lines.slice(at + 1)].join('\n'));
    for (let i = 0; i < 50; i++) writeSource(repo.root, repo.planDir, `src/m/f${i}.ts`, `export function f${i}(): void {}\n`);
    writeOps(Array.from({ length: 50 }, (_, i) => ({ op: 'link', target: `c${i}`, path: `src/m/f${i}.ts` })));
    const r = await apply('--yes');
    expect([r.code, r.stderr]).toEqual([0, '']);
    expect(readMeta).toHaveBeenCalledTimes(1);
    expect(checkPlan).toHaveBeenCalledTimes(2);   // the gate: the plan before and after, once each
    for (let i = 0; i < 50; i++) expect(text()).toContain(`src/m/f${i}.ts`);
  });

  it('a bad op i refuses the whole batch as ops[i]: ..., nothing written', async () => {
    writeOps([
      { op: 'link', target: 'auth', path: 'src/auth/login.ts' },
      { op: 'set', target: 'auth', pairs: ['status=in-progress'] },
      { op: 'link', target: 'nobody', path: 'src/billing/pay.ts' },
    ]);
    const r = await apply('--yes');
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/ops\[2\]: no element matches 'nobody'/);
    expect(text()).toBe(PLAN);

    writeOps([{ op: 'link', target: 'auth', path: 'src/missing.ts' }]);
    const missing = await apply('--yes');
    expect(missing.stderr).toMatch(/ops\[0\]: link target does not exist: src\/missing\.ts/);
    expect(text()).toBe(PLAN);

    writeOps([{ op: 'set', target: 'auth', pairs: ['status=done'] }, { op: 'link', target: 'auth', paht: 'src/x.ts' }]);
    const field = await apply('--yes');
    expect(field.stderr).toMatch(/ops\[1\]: link has no field 'paht' \(fields: target, path, title\)/);
    expect(text()).toBe(PLAN);
  });

  it('a file that is not an ops file is refused before the plan is read', async () => {
    fs.writeFileSync(opsFile, '{ "ops": [] }');
    expect((await apply()).stderr).toMatch(/schemaVersion must be 1/);
    fs.writeFileSync(opsFile, 'not json');
    expect((await apply()).stderr).toMatch(/the ops file is not JSON/);
    writeOps([{ op: 'link', target: 'auth', path: 'src/auth/login.ts', yes: true }]);
    expect((await apply()).stderr).toMatch(/ops\[0\]: 'yes' is an option of plan apply itself/);
    writeOps([{ op: 'move', target: 'auth' }]);
    expect((await apply()).stderr).toMatch(/ops\[0\]: op must be link, unlink, set, add, relate or remove, got 'move'/);
  });

  it('a re-run skips every op already done and writes nothing', async () => {
    writeOps([
      { op: 'add', kind: 'component', name: 'Orders', parent: 'api' },
      { op: 'link', target: 'orders', path: 'src/billing/pay.ts' },
      { op: 'set', target: 'auth', pairs: ['owner=K'] },
      { op: 'relate', from: 'orders', to: 'auth' },
      { op: 'remove', target: 'other' },
      { op: 'unlink', target: 'orders', path: 'src/billing/pay.ts' },
      { op: 'link', target: 'billing', path: 'src/billing/pay.ts' },
    ]);
    const first = await apply('--yes');
    expect([first.code, first.stderr]).toEqual([0, '']);
    const after = text();
    expect(after).toContain("Orders = component 'Orders'");
    expect(after).not.toContain('other =');
    const second = await apply('--yes');
    expect([second.code, second.stderr]).toEqual([0, '']);
    // link orders then unlink it again is not a state that is "done": both run again and cancel out (no change)
    expect(second.stdout).toContain('7 ops: 2 to apply, 5 already done');
    expect(second.stdout).toContain('note: no change');
    expect(second.stdout).not.toContain('written:');
    expect(text()).toBe(after);

    writeOps([
      { op: 'add', kind: 'component', name: 'Orders', parent: 'api' },
      { op: 'set', target: 'auth', pairs: ['owner=K'] },
      { op: 'link', target: 'billing', path: 'src/billing/pay.ts' },
      { op: 'unlink', target: 'orders', path: 'src/billing/pay.ts' },
      { op: 'add', kind: 'test', name: 'pays', parent: 'billing' },
    ]);
    expect((await apply('--yes')).code).toBe(0);
    const third = text();
    const again = await apply('--yes');
    expect([again.code, again.stderr]).toEqual([0, '']);
    expect(again.stdout).toContain('5 ops: 0 to apply, 5 already done');
    expect(text()).toBe(third);
  });

  it('remove in a batch: the gate lets exactly the removed elements go', async () => {
    writeOps([
      { op: 'remove', target: 'other' },
      { op: 'add', kind: 'component', name: 'Ledger', parent: 'api' },
    ]);
    const r = await apply('--yes');
    expect([r.code, r.stderr]).toEqual([0, '']);
    expect(text()).not.toContain("other = component 'Other'");
    expect(text()).not.toContain('old_fn');
    expect(text()).toContain("Ledger = component 'Ledger'");

    const state = loadPlanState(repo.root)!;
    const ops = parseApplyOps(JSON.stringify({ schemaVersion: 1, ops: [{ op: 'remove', target: 'billing' }, { op: 'set', target: 'auth', pairs: ['owner=K'] }] }));
    const fold = applyOpsEdit(state, ops as Exclude<typeof ops, { code: string }>);
    expect(fold.ok && fold.lost).toEqual(['app.api.billing']);
  });

  it('with --check, a remove that leaves a relation dangling is refused (relations: true takes it along)', async () => {
    fs.writeFileSync(repo.files['a.c4'], PLAN.replace("      billing = component 'Billing'", "      billing = component 'Billing' {\n        -> app.api.other\n      }"));
    const before = text();
    writeOps([{ op: 'remove', target: 'other' }]);
    const r = await apply('--yes', '--check');
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/would make the plan worse/);
    expect(text()).toBe(before);
    writeOps([{ op: 'remove', target: 'other', relations: true }]);
    const ok = await apply('--yes', '--check');
    expect([ok.code, ok.stderr]).toEqual([0, '']);
    expect(text()).not.toContain('app.api.other');
  });

  it('b1169: the dry run shows the same new uids --yes writes; a later op names the added element by fqn', async () => {
    writeOps([
      { op: 'add', kind: 'component', name: 'Orders', parent: 'api' },
      { op: 'add', kind: 'component', name: 'Ledger', parent: 'app.api' },
      { op: 'link', target: 'app.api.Orders', path: 'src/billing/pay.ts' },
      { op: 'set', target: 'app.api.Orders', pairs: ['owner=K'] },
      { op: 'relate', from: 'app.api.Ledger', to: 'app.api.Orders', label: 'reads' },
    ]);
    const uids = (s: string) => [...s.matchAll(/uid '([0-9a-f-]{36})'/g)].map(m => m[1]).filter(u => u !== UID_AUTH);
    const dry = await apply();
    expect([dry.code, dry.stderr]).toEqual([0, '']);
    const shown = uids(dry.stdout);
    expect(shown).toHaveLength(2);
    expect(new Set(shown).size).toBe(2);
    for (const u of shown) expect(u).toMatch(UID_RE);
    expect(uids((await apply()).stdout)).toEqual(shown);
    expect(text()).toBe(PLAN);

    const r = await apply('--yes');
    expect([r.code, r.stderr]).toEqual([0, '']);
    expect(uids(text())).toEqual(shown);
    const plan = loadPlanState(repo.root)!.plan;
    const orders = plan.elements.find(e => e.id === 'app.api.Orders')!;
    expect(orders.metadata.uid).toBe(shown[0]);
    expect(orders.metadata.owner).toBe('K');
    expect(orders.links?.length).toBe(1);
    expect(plan.relations.some(rel => rel.from === 'app.api.Ledger' && rel.to === 'app.api.Orders')).toBe(true);
    // a second file can name the new element by the uid the dry run printed
    writeOps([{ op: 'set', target: shown[0], pairs: ['priority=high'] }]);
    const second = await apply('--yes');
    expect([second.code, second.stderr]).toEqual([0, '']);
    expect(loadPlanState(repo.root)!.plan.elements.find(e => e.id === 'app.api.Orders')!.metadata.priority).toBe('high');
  });

  it('b1169: the derived uid depends on the plan and the op index; b1098: plan add derives one too', async () => {
    const state = loadPlanState(repo.root)!;
    const fold = (ops: unknown[], s = state) => {
      const parsed = parseApplyOps(JSON.stringify({ schemaVersion: 1, ops }));
      const f = applyOpsEdit(s, parsed as Exclude<typeof parsed, { code: string }>);
      if (!f.ok) throw new Error(f.error.message);
      return f.after.elements.find(e => e.id === 'app.api.Orders')!.metadata.uid;
    };
    const add = { op: 'add', kind: 'component', name: 'Orders', parent: 'api' };
    const a = fold([add]);
    expect(fold([add])).toBe(a);
    expect(fold([{ op: 'set', target: 'auth', pairs: ['owner=K'] }, add])).not.toBe(a);
    fs.writeFileSync(repo.files['a.c4'], PLAN.replace("'Billing'", "'Billing2'"));
    expect(fold([add], loadPlanState(repo.root)!)).not.toBe(a);
    fs.writeFileSync(repo.files['a.c4'], PLAN);
    const one = await runPlanCli(['plan', 'add', 'component', 'Orders', '--parent', 'api', '--repo', repo.root]);
    const two = await runPlanCli(['plan', 'add', 'component', 'Orders', '--parent', 'api', '--repo', repo.root]);
    const uidOf = (s: string) => /uid '([0-9a-f-]{36})'/.exec(s.replace(`uid '${UID_AUTH}'`, ''))?.[1];
    expect(uidOf(one.stdout)).toMatch(UID_RE);
    expect(uidOf(one.stdout)).toBe(uidOf(two.stdout));
    const yes = await runPlanCli(['plan', 'add', 'component', 'Orders', '--parent', 'api', '--repo', repo.root, '--yes']);
    expect([yes.code, yes.stderr]).toEqual([0, '']);
    expect(uidOf(yes.stdout)).toBe(uidOf(one.stdout));
    expect(loadPlanState(repo.root)!.plan.elements.find(e => e.id === 'app.api.Orders')!.metadata.uid).toBe(uidOf(one.stdout));
  });
});

describe('a single command = plan apply with one op (identical plan files)', () => {
  const single = async (args: string[], op: Record<string, unknown>, normalize: (s: string) => string = s => s) => {
    const one = makeRepo('c4mp-apply-one-', { 'a.c4': PLAN });
    const two = makeRepo('c4mp-apply-two-', { 'a.c4': PLAN });
    try {
      for (const r of [one, two]) {
        writeSource(r.root, r.planDir, 'src/auth/login.ts', 'export function login(): void {}\n');
        writeSource(r.root, r.planDir, 'src/billing/pay.ts', 'export function pay(): void {}\n');
      }
      const a = await runPlanCli(['plan', ...args, '--yes', '--repo', one.root]);
      expect([a.code, a.stderr]).toEqual([0, '']);
      writeOps([op], path.join(two.root, 'ops.json'));
      const b = await runPlanCli(['plan', 'apply', path.join(two.root, 'ops.json'), '--yes', '--repo', two.root]);
      expect([b.code, b.stderr]).toEqual([0, '']);
      const ta = fs.readFileSync(one.files['a.c4'], 'utf-8');
      expect(ta).not.toBe(PLAN);
      expect(normalize(fs.readFileSync(two.files['a.c4'], 'utf-8'))).toBe(normalize(ta));
    } finally {
      for (const r of [one, two]) fs.rmSync(r.root, { recursive: true, force: true });
    }
  };

  it('link', () => single(['link', 'auth', 'src/auth/login.ts', '--title', 'entry'], { op: 'link', target: 'auth', path: 'src/auth/login.ts', title: 'entry' }));
  it('set', () => single(['set', 'auth', 'priority=high', 'owner=K', '--unset', 'sprint'], { op: 'set', target: 'auth', pairs: ['priority=high', 'owner=K'], unset: 'sprint' }));
  it('relate', () => single(['relate', 'billing', 'auth', '--label', 'uses'], { op: 'relate', from: 'billing', to: 'auth', label: 'uses' }));
  it('add (the new uid aside)', () => single(
    ['add', 'component', 'Orders', '--parent', 'api', '--description', 'orders', '--meta', 'role=foundation'],
    { op: 'add', kind: 'component', name: 'Orders', parent: 'api', description: 'orders', meta: ['role=foundation'] },
    s => s.replace(/uid '[0-9a-f-]{36}'/g, "uid 'X'"),
  ));
  it('add test', () => single(['add', 'test', 'logs in', '--parent', 'auth'], { op: 'add', kind: 'test', name: 'logs in', parent: 'auth' }));

  it('unlink', async () => {
    // billing claims src/ as a folder, so the file stays owned once auth lets go of it
    const base = PLAN.replace("      billing = component 'Billing'", "      billing = component 'Billing' {\n        link ../../../../src/\n      }");
    const withLink = base.replace(`        metadata { uid '${UID_AUTH}' }`, `        link ../../../../src/auth/login.ts\n        metadata { uid '${UID_AUTH}' }`);
    fs.writeFileSync(repo.files['a.c4'], withLink);
    const u = await runPlanCli(['plan', 'unlink', 'auth', 'src/auth/login.ts', '--yes', '--repo', repo.root]);
    expect([u.code, u.stderr]).toEqual([0, '']);
    const viaUnlink = text();
    fs.writeFileSync(repo.files['a.c4'], withLink);
    writeOps([{ op: 'unlink', target: 'auth', path: 'src/auth/login.ts' }]);
    expect((await apply('--yes')).code).toBe(0);
    expect(text()).toBe(viaUnlink);
    expect(text()).toBe(base);
  });

  it('remove (as plan remove writes it)', async () => {
    const found = removeElement(repo.root, 'other');
    expect(found.kind).toBe('remove');
    if (found.kind === 'remove') expect(found.write()).toBe(true);
    const viaRemove = text();
    fs.writeFileSync(repo.files['a.c4'], PLAN);
    writeOps([{ op: 'remove', target: 'other' }]);
    const r = await apply('--yes');
    expect([r.code, r.stderr]).toEqual([0, '']);
    expect(text()).toBe(viaRemove);
  });
});
