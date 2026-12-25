import { loadQueryContext } from '../src/query/context';
import { QueryError } from '../src/query/errors';
import { callersOf } from '../src/query/calls';
import { formatCallers, formatRefs } from '../src/query/format';
import { callersAndUses, refsOf } from '../src/query/refs';
import type { RefSite } from '../src/query/refs';
import { buildTools } from '../src/mcp/tools';
import { runCli } from './helpers/runCli';
import { tmpDir, makeTree } from './helpers/tmp';

type Files = Record<string, string>;

const TS: Files = {
  'lib.ts': `export function fn() { return 1; }
export function same() { return fn(); }
export { fn };
export const t = [1].map(fn);
export function shadow(fn: number) { return fn; }
export const sh = { fn };
export class C { m() { return this.n(); } n() { return 1; } static s() { return 1; } }
`,
  'other.ts': `export function fn() { return 2; }
export function g() { return fn(); }
`,
  'app.ts': `import { fn, fn as al } from './lib';
import * as ns from './lib';
import { C } from './lib';
export function run(items: number[]) {
  fn();
  al();
  ns.fn();
  items.map(fn);
  const c = new C();
  c.n();
  C.s();
  items.fn();
  return ns.fn;
}
`,
  'req.js': `const { fn: f2 } = require('./lib');
f2();
`,
  'third.ts': `import { fn } from './other';
export function h(x: any) { x.fn(); return fn(); }
`,
};

const repoOf = (files: Files): string => makeTree(tmpDir('c4pm-refs-'), files);

function at(files: Files, file: string, needle: string, off = 0): string {
  const idx = files[file].indexOf(needle);
  if (idx < 0) throw new Error(`${needle} not in ${file}`);
  const before = files[file].slice(0, idx + off);
  return `${file}:${before.split('\n').length}:${before.length - (before.lastIndexOf('\n') + 1) + 1}`;
}

const show = (l: RefSite[]): string[] =>
  l.map((s) => `${s.file}:${s.line}${s.column !== undefined ? `:${s.column}` : ''} ${s.kind}`);
const byText = (xs: string[]): string[] => [...xs].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

describe('refsOf', () => {
  const repo = repoOf(TS);
  const ctx = loadQueryContext(repo);
  const e = (file: string, needle: string, off: number, kind: string) => `${at(TS, file, needle, off)} ${kind}`;

  it('lists the definition, imports, calls and a function passed as a value', () => {
    const r = refsOf(ctx, 'lib.ts#fn');
    expect(byText(show(r.refs))).toEqual(
      byText([
        e('app.ts', 'import { fn,', 9, 'import'),
        e('app.ts', 'fn as al', 0, 'import'),
        e('app.ts', '  fn();', 2, 'call'),
        e('app.ts', 'al();', 0, 'call'),
        e('app.ts', 'ns.fn();', 3, 'call'),
        e('app.ts', 'map(fn)', 4, 'use'),
        e('app.ts', 'return ns.fn', 10, 'use'),
        'lib.ts:1 definition',
        e('lib.ts', 'return fn()', 7, 'call'),
        e('lib.ts', 'export { fn }', 9, 'use'),
        e('lib.ts', 'map(fn)', 4, 'use'),
        e('lib.ts', 'sh = { fn }', 7, 'use'),
        e('req.js', '{ fn: f2 }', 2, 'import'),
        e('req.js', 'f2();', 0, 'call'),
      ]),
    );
    expect(r.refs.find((s) => s.kind === 'call' && s.file === 'lib.ts')!.caller).toBe('same');
    expect(r.total).toBe(r.refs.length);
    expect(r.files).toBe(new Set(r.refs.map((s) => s.file)).size);
    expect(r.refs.some((s) => s.file === 'other.ts' || s.file === 'third.ts')).toBe(false);
    expect(r.unproven.some((s) => s.file === 'lib.ts' && s.kind === 'definition')).toBe(false);
  });

  it('keeps an aliased import in the list', () => {
    const r = refsOf(ctx, 'lib.ts#fn');
    expect(show(r.refs)).toContain(e('app.ts', 'fn as al', 0, 'import'));
    expect(show(r.refs)).toContain(e('app.ts', 'al();', 0, 'call'));
  });

  it('lists method call sites and the definition; no import specifier', () => {
    const r = refsOf(ctx, 'lib.ts#C.n');
    expect(byText(show(r.refs))).toEqual(byText([e('app.ts', 'c.n()', 2, 'call'), e('lib.ts', 'this.n()', 5, 'call'), 'lib.ts:7 definition']));
    expect(r.refs.some((s) => s.kind === 'import')).toBe(false);
  });

  it('puts an untraced same-name call in unproven and not in total', () => {
    const r = refsOf(ctx, 'lib.ts#fn');
    expect(show(r.unproven)).toContain(e('app.ts', 'items.fn()', 6, 'call'));
    expect(show(r.unproven)).toContain(e('third.ts', 'x.fn()', 2, 'call'));
    expect(r.unproven[0].caller).toBe('run');
    expect(r.refs.some((s) => s.file === 'app.ts' && s.line === r.unproven[0].line && s.column === r.unproven[0].column)).toBe(false);
    expect(r.total).toBe(r.refs.length);
    expect(r.total).not.toBe(r.refs.length + r.unproven.length);
  });

  it('filters by kind and recounts total and files', () => {
    const uses = refsOf(ctx, 'lib.ts#fn', { kind: 'use' });
    expect(uses.refs.every((s) => s.kind === 'use')).toBe(true);
    expect(uses.total).toBe(uses.refs.length);
    expect(uses.files).toBe(new Set(uses.refs.map((s) => s.file)).size);
    expect(uses.unproven.every((s) => s.kind === 'use')).toBe(true);
    const defs = refsOf(ctx, 'lib.ts#fn', { kind: 'definition' });
    expect(show(defs.refs)).toEqual(['lib.ts:1 definition']);
    expect(defs.total).toBe(1);
    expect(defs.files).toBe(1);
    expect(defs.unproven).toEqual([]);
  });

  it('lists a class, and refuses a kind it does not know', () => {
    expect(show(refsOf(ctx, 'C').refs)).toEqual([e('app.ts', '{ C }', 2, 'import'), e('app.ts', 'new C()', 4, 'use'), e('app.ts', 'C.s()', 0, 'use'), e('lib.ts', 'class C', 6, 'definition')]);
    expect(() => refsOf(ctx, 'C', { kind: 'link' })).toThrow(QueryError);
  });

  it('text groups proven sites by file and lists unproven separately', () => {
    const text = formatRefs(refsOf(ctx, 'lib.ts#fn'));
    const lines = text.split('\n');
    expect(lines[0]).toBe('lib.ts:1  fn');
    expect(lines).toContain('lib.ts (5)');
    expect(lines.some((l) => l.includes(' definition'))).toBe(true);
    expect(text).toMatch(/^total: \d+ in \d+ files$/m);
    expect(text).toMatch(/^same name, not proven \(\d+\):$/m);
    expect(text).toContain(`  ${at(TS, 'app.ts', 'items.fn()', 6)} call run`);
  });

  it('callers counts the uses that are no calls, and says so only when there are some (b1299)', () => {
    const r = callersAndUses(ctx, 'lib.ts#fn');
    const { otherUses, ...callers } = r;
    expect(callers).toEqual(callersOf(ctx, 'lib.ts#fn'));
    expect(otherUses).toBe(refsOf(ctx, 'lib.ts#fn', { kind: 'use' }).total);
    expect(formatCallers(r)).toMatch(/\nunresolved: 2\nalso used without a call: 5 \(passed as a value or exported; see c4mp refs\)$/);
    const none = callersAndUses(ctx, 'lib.ts#C.n');
    expect(none.otherUses).toBe(0);
    expect(formatCallers(none)).toMatch(/\nunresolved: 0$/);
  });

  it.each(['refs', 'callers'])('CLI %s --json equals the MCP reply', async (cmd) => {
    const cli = runCli([cmd, 'lib.ts#fn', '--repo', repo, '--json']);
    expect(cli.status).toBe(0);
    const tool = buildTools(repo, {}).find((t) => t.name === cmd)!;
    const res = (await tool.handler({ function: 'lib.ts#fn' })) as { content: { text: string }[] };
    expect(res.content[0].text).toBe(cli.stdout.trimEnd());
  });
});
