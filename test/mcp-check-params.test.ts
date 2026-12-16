import * as fs from 'fs';
import * as path from 'path';
import { buildTools } from '../src/mcp/tools';
import { runCheck } from '../src/query/check';
import type { ToolDef } from '../src/mcp/server';
import { runCli } from './helpers/runCli';
import { copyFixture } from './helpers/fixtures';

// FIND-4 (b327, K2(e)): MCP check params group / include_acknowledged / all. The defaults keep the raw array of
// `c4mp check --format json` byte for byte. Copy of the transitive-shared fixture: 3 critical + 2 warning, 2 shared-auto
// info (acked here by a glob), and a stale ack entry, which adds one stale-ack info finding nothing acks. A second
// function in src/lonely.ts gives two findings of one severity + rule + file, which group: true puts on one row.

interface ToolResult { content: { type: string; text: string }[]; isError?: boolean }
interface Finding { severity: string; rule: string; id: string; acknowledged?: boolean }

async function call(tools: ToolDef[], args: Record<string, unknown>): Promise<ToolResult> {
  return (await tools.find((t) => t.name === 'check')!.handler(args)) as ToolResult;
}

describe('MCP check params (FIND-4)', () => {
  let repo: string;
  let tools: ToolDef[];
  let raw: Finding[];
  let defaultText: string;

  beforeAll(async () => {
    repo = copyFixture('transitive-shared', 'c4mp-mcp-check-');
    fs.appendFileSync(path.join(repo, 'src', 'lonely.ts'), 'export function lonelyToo() { return 4; }\n');
    const ackFile = path.join(repo, '.c4mp', 'projects', 'transitive-shared', 'acknowledged.json');
    fs.mkdirSync(path.dirname(ackFile), { recursive: true });
    fs.writeFileSync(ackFile, JSON.stringify({
      schemaVersion: 1,
      entries: [
        { rule: 'shared-auto', glob: 'src/**', reason: 'shared on purpose', added: '2026-12-08' },
        { rule: 'planned-not-built', id: 'app.gone', reason: 'gone', added: '2026-12-08' },
      ],
    }, null, 2));
    tools = buildTools(repo, {});
    const r = await call(tools, {});
    expect(r.isError).toBeUndefined();
    defaultText = r.content[0].text;
    raw = JSON.parse(defaultText) as Finding[];
  }, 300000);

  it('the fixture has acked info, unacked info and warning/critical findings', () => {
    expect(raw.filter((f) => f.acknowledged === true).map((f) => f.rule)).toEqual(['shared-auto', 'shared-auto']);
    expect(raw.filter((f) => f.severity === 'info' && f.acknowledged !== true).map((f) => f.rule)).toEqual(['stale-ack']);
    expect(raw.filter((f) => f.severity !== 'info').length).toBeGreaterThan(0);
  });

  it('default call = the raw array of runCheck, byte for byte, = c4mp check --format json', async () => {
    expect(defaultText).toBe(JSON.stringify(runCheck(repo, {}, {})!.findings));
    const cli = runCli(['check', '--repo', repo, '--format', 'json']);
    expect(raw).toEqual(JSON.parse(cli.stdout));
  }, 300000);

  it('explicit defaults give the same bytes', async () => {
    const r = await call(tools, { group: false, include_acknowledged: true, all: true });
    expect(r.content[0].text).toBe(defaultText);
  }, 300000);

  it('include_acknowledged: false drops the acked findings, nothing else', async () => {
    const r = JSON.parse((await call(tools, { include_acknowledged: false })).content[0].text) as Finding[];
    expect(r).toEqual(raw.filter((f) => f.acknowledged !== true));
  }, 300000);

  it('all: false drops the info findings (acked or not), nothing else', async () => {
    const r = JSON.parse((await call(tools, { all: false })).content[0].text) as Finding[];
    expect(r).toEqual(raw.filter((f) => f.severity !== 'info'));
    expect(r.length).toBeGreaterThan(0);
  }, 300000);

  it('group: true returns rows grouped by file, every finding kept by default', async () => {
    const g = JSON.parse((await call(tools, { group: true })).content[0].text) as {
      rows: { severity: string; rule: string; key: string; ids: string[]; count: number; findings: Finding[] }[];
      hidden: unknown[]; acknowledged: number; staleAcks: { rule: string; id?: string }[];
    };
    expect(Object.keys(g)).toEqual(['rows', 'hidden', 'acknowledged', 'staleAcks']);
    expect(g.rows.flatMap((r) => r.findings)).toEqual(expect.arrayContaining(raw));
    expect(g.rows.reduce((n, r) => n + r.count, 0)).toBe(raw.length);
    // the two findings of src/lonely.ts share one row; the acked findings keep their mark
    const lonely = g.rows.filter((r) => r.key === 'src/lonely.ts');
    expect(lonely).toHaveLength(1);
    expect(lonely[0]).toMatchObject({ count: 2, ids: ['src/lonely.ts#lonely', 'src/lonely.ts#lonelyToo'] });
    expect(g.rows.length).toBe(raw.length - 1);
    const shared = g.rows.filter((r) => r.rule === 'shared-auto').flatMap((r) => r.findings);
    expect(shared.map((f) => f.acknowledged)).toEqual([true, true]);
    expect(g.hidden).toEqual([]);
    expect(g.acknowledged).toBe(0);
    expect(g.staleAcks).toEqual([expect.objectContaining({ rule: 'planned-not-built', id: 'app.gone' })]);
  }, 300000);

  it('group + include_acknowledged: false + all: false = the text check view: counts of what was left out', async () => {
    const g = JSON.parse((await call(tools, { group: true, include_acknowledged: false, all: false })).content[0].text) as {
      rows: { severity: string; count: number }[]; hidden: { severity: string; rule: string; count: number }[]; acknowledged: number;
    };
    expect(g.rows.every((r) => r.severity !== 'info')).toBe(true);
    expect(g.rows.reduce((n, r) => n + r.count, 0)).toBe(raw.filter((f) => f.severity !== 'info').length);
    expect(g.hidden).toEqual([expect.objectContaining({ severity: 'info', rule: 'stale-ack', count: 1 })]);
    expect(g.acknowledged).toBe(2);
  }, 300000);

  it.each([{ group: 'yes' }, { include_acknowledged: 1 }, { all: null }])('%j -> invalid', async (args) => {
    const r = await call(tools, args);
    expect(r.isError).toBe(true);
    expect(JSON.parse(r.content[0].text).error.code).toBe('invalid');
  });

  it('a repo without .c4 files ignores the params: {plan:false, findings:[]}', async () => {
    const r = await call(buildTools(path.join(__dirname, 'fixtures', 'sample'), {}), { group: true, all: false });
    expect(JSON.parse(r.content[0].text)).toEqual({ plan: false, findings: [] });
  }, 120000);
});
