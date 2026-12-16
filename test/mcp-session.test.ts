import * as fs from 'fs';
import * as path from 'path';
import { tmpDir } from './helpers/tmp';
import { copyFixtureInto } from './helpers/fixtures';

// SCAN-4 (b322): readMeta runs once per scan core, so its call count is the number of code scans.
jest.mock('../src/history/meta', () => {
  const actual = jest.requireActual('../src/history/meta');
  return { ...actual, readMeta: jest.fn(actual.readMeta) };
});

import { readMeta } from '../src/history/meta';
import { buildTools } from '../src/mcp/tools';
import { runCheck } from '../src/query/check';
import { runStatus } from '../src/query/status';
import { formatJson } from '../src/query/format';
import type { ToolDef } from '../src/mcp/server';

// SCAN-4 (b322): MCP check and status take the snapshot from the QueryContext's scan session (rule 2: scan once).

interface ToolResult { content: { type: string; text: string }[]; isError?: boolean }

async function call(tools: ToolDef[], name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return (await tool.handler(args)) as ToolResult;
}

const scans = (): number => (readMeta as jest.Mock).mock.calls.length;
const ids = (r: ToolResult, rule: string): string[] =>
  (JSON.parse(r.content[0].text) as { rule: string; id: string }[]).filter((f) => f.rule === rule).map((f) => f.id);

describe('MCP check reuses the context scan session', () => {
  let repo: string;
  beforeEach(() => {
    repo = copyFixtureInto('phofast', path.join(tmpDir('c4mp-b322-'), 'phofast'));
    (readMeta as jest.Mock).mockClear();
  });

  it('two checks with no change scan once; the text is the one runCheck gives without a session', async () => {
    const tools = buildTools(repo, {});
    const a = await call(tools, 'check');
    const b = await call(tools, 'check', { min_severity: 'warning' });
    const c = await call(tools, 'check');
    expect(scans()).toBe(1);
    expect(c.content[0].text).toBe(a.content[0].text);
    expect(a.content[0].text).toBe(formatJson(runCheck(repo, {}, {})!.findings));
    expect(b.content[0].text).toBe(formatJson(runCheck(repo, {}, { minSeverity: 'warning' })!.findings));
  }, 120000);

  it('a code edit between two checks scans again and the new finding shows', async () => {
    const tools = buildTools(repo, {});
    expect(ids(await call(tools, 'check'), 'unplanned-code')).not.toContain('src/api/zz/extra.ts');
    fs.mkdirSync(path.join(repo, 'src', 'api', 'zz'));
    fs.writeFileSync(path.join(repo, 'src', 'api', 'zz', 'extra.ts'), 'export function extra(): number {\n  return 1;\n}\n');
    expect(ids(await call(tools, 'check'), 'unplanned-code')).toContain('src/api/zz/extra.ts');
    expect(scans()).toBe(2);
  }, 120000);

  it('a plan (.c4) edit gives the new plan findings without scanning the code again', async () => {
    const tools = buildTools(repo, {});
    expect(ids(await call(tools, 'check'), 'missing-code')).not.toContain('phofast.api.notify');
    const c4 = path.join(repo, 'src', 'api', 'notify', 'notify.c4');
    fs.writeFileSync(c4, fs.readFileSync(c4, 'utf8').replace("status   'planned'", "status   'done'"));
    const after = await call(tools, 'check');
    expect(ids(after, 'missing-code')).toContain('phofast.api.notify');
    expect(scans()).toBe(1);
    // the query tools see the new plan too (same rebuilt context)
    expect(JSON.parse((await call(tools, 'plan_show', { target: 'phofast.api.notify' })).content[0].text).meta.status).toBe('done');
    expect(after.content[0].text).toBe(formatJson(runCheck(repo, {}, {})!.findings));
  }, 120000);

  it('status takes the same session and gives the JSON of runStatus', async () => {
    const tools = buildTools(repo, {});
    await call(tools, 'check');
    const r = await call(tools, 'status');
    expect(scans()).toBe(1);
    expect(r.content[0].text).toBe(formatJson(runStatus(repo, {})));
  }, 120000);
});
