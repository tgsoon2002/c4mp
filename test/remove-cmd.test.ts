import * as fs from 'fs';
import * as path from 'path';
import { requireProject } from '../src/outputs';
import { runCli } from './helpers/runCli';
import { tmpDir, makeTree } from './helpers/tmp';

// P14-T22b: `c4mp plan remove`. Real CLI on a tmp repo with a hand-written plan that has uids.
const UID_AUTH = '00000000-0000-4000-8000-000000000003';
const UID_ORDERS = '00000000-0000-4000-8000-000000000004';
const UID_AUTH2 = '00000000-0000-4000-8000-000000000006';

const PLAN = [
  'model {',
  "  app = system 'Claim App' {",
  "    web = container 'Web' {",
  "      auth = component 'Auth' {",
  '        metadata {',
  `          uid '${UID_AUTH}'`,
  '        }',
  '      }',
  "      orders = component 'Orders' {",
  '        metadata {',
  `          uid '${UID_ORDERS}'`,
  '        }',
  '      }',
  '    }',
  "    api = container 'Api' {",
  "      auth2 = component 'Auth' {",
  '        metadata {',
  `          uid '${UID_AUTH2}'`,
  '        }',
  '      }',
  '    }',
  '  }',
  '  app.web.orders -> app.web.auth',
  '}',
  '',
].join('\n');

let tmp: string;
let planFile: string;

beforeEach(() => {
  tmp = tmpDir('c4mp-remove-');
  fs.mkdirSync(path.join(tmp, '.git'));
  planFile = path.join(makeTree(requireProject(tmp).planDir, { 'a.c4': PLAN }), 'a.c4');
});

describe('c4mp plan remove', () => {
  it('dry run leaves every file byte-identical and prints a diff; --yes removes exactly the block, check parses; unknown target exits 1', () => {
    const bytes = fs.readFileSync(planFile);
    const dry = runCli(['plan', 'remove', UID_ORDERS, '--repo', tmp]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain('-      orders = component');
    expect(dry.stdout).toContain('dry run: nothing written. Add --yes to apply.');
    expect(dry.stdout).toContain('kept');
    expect(fs.readFileSync(planFile).equals(bytes)).toBe(true);

    const yes = runCli(['plan', 'remove', UID_ORDERS, '--repo', tmp, '--yes']);
    expect(yes.status).toBe(0);
    expect(yes.stdout).toContain('removed app.web.orders');
    const after = fs.readFileSync(planFile, 'utf8');
    expect(after).toBe(PLAN.split('\n').filter((_, i) => i < 8 || i > 12).join('\n'));
    const check = runCli(['check', '--repo', tmp]);
    expect(check.stdout + check.stderr).not.toContain('parse-error');

    const unknown = runCli(['plan', 'remove', 'nothing-like-this', '--repo', tmp]);
    expect(unknown.status).toBe(1);
    expect(unknown.stdout).toContain("no plan element matches 'nothing-like-this'");
  });

  it('name matching two elements refuses and lists uids, even when one is an exact id', () => {
    const bytes = fs.readFileSync(planFile);
    const r = runCli(['plan', 'remove', 'Auth', '--repo', tmp, '--yes']);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("'Auth' matches 2 elements; use a uid:");
    expect(r.stdout).toContain(UID_AUTH);
    expect(r.stdout).toContain(UID_AUTH2);
    expect(fs.readFileSync(planFile).equals(bytes)).toBe(true);
  });

  it('--relations removes the relation line; without it the line stays and is listed', () => {
    const plain = runCli(['plan', 'remove', UID_AUTH, '--repo', tmp, '--yes']);
    expect(plain.status).toBe(0);
    expect(plain.stdout).toContain('app.web.orders -> app.web.auth');
    expect(fs.readFileSync(planFile, 'utf8')).toContain('app.web.orders -> app.web.auth');

    fs.writeFileSync(planFile, PLAN);
    const rel = runCli(['plan', 'remove', UID_AUTH, '--repo', tmp, '--yes', '--relations']);
    expect(rel.status).toBe(0);
    expect(fs.readFileSync(planFile, 'utf8')).not.toContain('app.web.orders -> app.web.auth');
  });

  // b1016: a planned function is found by plan remove (fqn or bare name), as plan show finds it; the board commands still do not reach it.
  describe('a planned function', () => {
    const UID_FN = '00000000-0000-4000-8000-000000000007';
    const FN_PLAN = PLAN.replace(
      `          uid '${UID_ORDERS}'\n        }\n`,
      `          uid '${UID_ORDERS}'\n        }\n        place = function 'placeOrder' {\n          metadata {\n            uid '${UID_FN}'\n          }\n        }\n`,
    );

    it.each([['fqn', 'app.web.orders.place'], ['bare name', 'placeOrder']])('is removed by %s, and only its block goes', (_n, target) => {
      fs.writeFileSync(planFile, FN_PLAN);
      expect(FN_PLAN).not.toBe(PLAN);
      const r = runCli(['plan', 'remove', target, '--repo', tmp, '--yes']);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('removed app.web.orders.place');
      expect(fs.readFileSync(planFile, 'utf8')).toBe(PLAN);
    });

    it('board add --link still refuses the function uid (board callers unchanged)', () => {
      fs.writeFileSync(planFile, FN_PLAN);
      const r = runCli(['board', 'add', '--title', 'T', '--kind', 'task', '--link', UID_FN, '--repo', tmp]);
      expect(r.status).toBe(1);
      expect(r.stdout + r.stderr).toContain(UID_FN);
    });
  });

  it('plan folder <repo>/c4 refuses without --force, works with --force', () => {
    fs.rmSync(path.dirname(planFile), { recursive: true, force: true });
    fs.mkdirSync(path.join(tmp, 'c4'));
    const legacy = path.join(tmp, 'c4', 'a.c4');
    fs.writeFileSync(legacy, PLAN);
    const refused = runCli(['plan', 'remove', UID_ORDERS, '--repo', tmp, '--yes']);
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain('refused: c4/a.c4 is outside .c4mp/ (use --force)');
    expect(fs.readFileSync(legacy, 'utf8')).toBe(PLAN);
    const forced = runCli(['plan', 'remove', UID_ORDERS, '--repo', tmp, '--yes', '--force']);
    expect(forced.status).toBe(0);
    expect(fs.readFileSync(legacy, 'utf8')).not.toContain('orders = component');
  });

  // b1092: --json prints exactly one JSON object (the D15 report of plan set/move) in all four cases; exit codes as the text form.
  describe('--json', () => {
    const json = (args: string[]) => {
      const r = runCli(['plan', 'remove', ...args, '--json']);
      return { status: r.status, out: JSON.parse(r.stdout) as Record<string, any> };
    };

    it('dry run: ok, dryRun, not written, target, diff and removed; nothing changes', () => {
      const bytes = fs.readFileSync(planFile);
      const { status, out } = json([UID_ORDERS, '--repo', tmp]);
      expect(status).toBe(0);
      expect(out).toMatchObject({ ok: true, command: 'remove', dryRun: true, written: false, error: null,
        target: { uid: UID_ORDERS, fqn: 'app.web.orders' }, removed: ['app.web.orders'] });
      expect(out.files[0].diff).toContain('-      orders = component');
      expect(out.relations).toEqual([expect.objectContaining({ from: 'app.web.orders', to: 'app.web.auth', status: 'kept' })]);
      expect(fs.readFileSync(planFile).equals(bytes)).toBe(true);
    });

    it('--yes: written, and the block is gone', () => {
      const { status, out } = json([UID_ORDERS, '--repo', tmp, '--yes']);
      expect(status).toBe(0);
      expect(out).toMatchObject({ ok: true, command: 'remove', dryRun: false, written: true, removed: ['app.web.orders'] });
      expect(fs.readFileSync(planFile, 'utf8')).not.toContain('orders = component');
    });

    it('not found: ok false, not-found with candidates, exit 1', () => {
      const { status, out } = json(['nothing-like-this', '--repo', tmp]);
      expect(status).toBe(1);
      expect(out).toMatchObject({ ok: false, command: 'remove', written: false, error: { code: 'not-found', message: "no plan element matches 'nothing-like-this'" } });
      expect(Array.isArray(out.error.candidates)).toBe(true);
    });

    it('no plan: ok false, no-plan, exit 1', () => {
      fs.rmSync(path.dirname(planFile), { recursive: true, force: true });
      const { status, out } = json(['anything', '--repo', tmp, '--yes']);
      expect(status).toBe(1);
      expect(out).toMatchObject({ ok: false, command: 'remove', error: { code: 'no-plan' } });
    });
  });
});
