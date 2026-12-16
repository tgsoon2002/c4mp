import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildTools } from '../src/mcp/tools';
import { runCli } from './helpers/runCli';

// b911: `plan show` lists every metadata key = value (text) and returns `metadata` next to `meta` (json, MCP).
// b902a: `plan show` finds a function element by fqn and by bare name; a shared bare name is ambiguous.

const PLAN = [
  'model {',
  "  app = system 'App' {",
  "    api = container 'Api' {",
  "      core = component 'Core' {",
  "        metadata { owner 'K'  role 'foundation'  sprint '3' }",
  "        helper = function 'helper' { metadata { signature 'helper(a: number): number'  status 'planned' } }",
  "        dup = function 'dup' { }",
  '      }',
  "      second = component 'Second' {",
  "        dup = function 'dup' { }",
  '      }',
  "      third = component 'Third' { metadata { owner 'Z'  status 'planned' } }",
  '    }',
  '  }',
  '}',
  '',
].join('\n');

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-showmeta-'));
  fs.mkdirSync(path.join(tmp, '.git'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"name":"x"}');
  fs.mkdirSync(path.join(tmp, 'c4'));
  fs.writeFileSync(path.join(tmp, 'c4', 'arch.c4'), PLAN);
});
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const show = (target: string, ...extra: string[]) => runCli(['plan', 'show', target, '--repo', tmp, ...extra]);

describe('plan show metadata (b911)', () => {
  it("a component's metadata block is listed, every key = value, in file order", () => {
    const r = show('app.api.core');
    expect(r.status).toBe(0);
    const at = r.stdout.indexOf('metadata:');
    expect(at).toBeGreaterThan(-1);
    const rest = r.stdout.slice(at);
    const order = ['  role = foundation', '  sprint = 3'].map((l) => rest.indexOf(l));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // owner keeps its own row and is not repeated in the section.
    expect(r.stdout).toMatch(/^owner:\s+K$/m);
    expect(r.stdout).not.toContain('  owner = ');
  });

  it('an element with only uid/status/owner prints no metadata section', () => {
    const r = show('app.api.third');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^status:\s+planned$/m);
    expect(r.stdout).not.toMatch(/^metadata:/m);
  });

  it('json and MCP: metadata object next to meta', async () => {
    const r = show('app.api.core', '--json');
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.metadata).toEqual({ owner: 'K', role: 'foundation', sprint: '3' });
    expect(j.meta).toEqual(j.metadata);
    const tool = buildTools(tmp, {}).find((t) => t.name === 'plan_show')!;
    const res = (await tool.handler({ target: 'app.api.core' })) as { content: { text: string }[] };
    expect(JSON.parse(res.content[0].text).metadata).toEqual(j.metadata);
  });

  it('an element with no metadata prints no metadata section', () => {
    const r = show('app.api.second');
    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/^metadata:/m);
  });
});

describe('plan show <function> (b902a)', () => {
  it('a function is found by its fqn and by its bare name', () => {
    const byFqn = show('app.api.core.helper');
    expect(byFqn.status).toBe(0);
    expect(byFqn.stdout).toContain('function  helper');
    expect(byFqn.stdout).toContain('  signature = helper(a: number): number');
    const byName = show('helper');
    expect(byName.status).toBe(0);
    expect(byName.stdout).toBe(byFqn.stdout);
  });

  it('a bare name two functions share is ambiguous with both candidates', () => {
    const r = show('dup');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('matches 2 elements');
    expect(r.stdout).toContain('app.api.core.dup');
    expect(r.stdout).toContain('app.api.second.dup');
  });
});
