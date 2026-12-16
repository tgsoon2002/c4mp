import { loadQueryContext } from '../src/query/context';
import { resolveCallTarget } from '../src/query/calls';
import { renameSitesOf } from '../src/query/renameSites';
import type { RenameSite } from '../src/types';
import { tmpDir, makeTree } from './helpers/tmp';

// ED-4 slice 4: proven and unproven rename sites, per language, read from the call graph.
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

const PY: Files = {
  'mod.py': `def old():
    return 1


class K:
    def m(self):
        return self.old2()

    @classmethod
    def c(cls):
        return cls.old2()

    def old2(self):
        return 1
`,
  'app.py': `from mod import old, K
import mod


@old
def deco():
    pass


def run():
    old()
    mod.old()
    old(old=1)
    k = K()
    k.old2()
    K.old2(k)
`,
  'x.ts': `export function z(o: any) { return o.old(); }
`,
};

const repoOf = (files: Files): string => makeTree(tmpDir('c4pm-rensites-'), files);

/** `file:line:column` of `needle` (+ offset) in the fixture text, so expected positions are not counted by hand. */
function at(files: Files, file: string, needle: string, off = 0): string {
  const idx = files[file].indexOf(needle);
  if (idx < 0) throw new Error(`${needle} not in ${file}`);
  const before = files[file].slice(0, idx + off);
  return `${file}:${before.split('\n').length}:${before.length - (before.lastIndexOf('\n') + 1) + 1}`;
}
const show = (l: RenameSite[]): string[] => l.map((s) => `${s.file}:${s.line}:${s.column} ${s.kind}`);

describe('renameSitesOf: TypeScript', () => {
  const ctx = loadQueryContext(repoOf(TS));
  const sites = (t: string, allMatches = false) => renameSitesOf(ctx, resolveCallTarget(ctx, t), { allMatches });
  const e = (file: string, needle: string, off: number, kind: string) => `${at(TS, file, needle, off)} ${kind}`;

  it('a top-level function: same-file call, specifiers, namespace call, value uses, shorthand; shadowing and another file untouched', () => {
    const r = sites('lib.ts#fn');
    expect(show(r.proven).sort()).toEqual([
      e('app.ts', 'import { fn,', 9, 'import'),
      e('app.ts', 'fn as al', 0, 'import'),
      e('app.ts', '  fn();', 2, 'call'),
      e('app.ts', 'al();', 0, 'call'),             // aliased call: listed, the service drops it (text differs)
      e('app.ts', 'ns.fn();', 3, 'call'),
      e('app.ts', 'map(fn)', 4, 'use'),
      e('app.ts', 'return ns.fn', 10, 'use'),      // chain use: column of the last segment
      e('lib.ts', 'return fn()', 7, 'call'),
      e('lib.ts', 'export { fn }', 9, 'use'),
      e('lib.ts', 'map(fn)', 4, 'use'),
      e('lib.ts', 'sh = { fn }', 7, 'use'),
      e('req.js', '{ fn: f2 }', 2, 'import'),
      e('req.js', 'f2();', 0, 'call'),
    ].sort());
    expect(r.proven.find((s) => s.kind === 'call' && s.file === 'lib.ts')!.caller).toBe('same');
    expect(r.sites.every((s) => s.old === 'fn')).toBe(true);
    expect(r.sites).toHaveLength(r.proven.length);
    expect(r.sites.some((s) => s.file === 'other.ts' || s.file === 'third.ts')).toBe(false);
    expect(r.proven.some((s) => s.file === 'lib.ts' && s.line === 5)).toBe(false);   // shadowing parameter
  });

  it('a same-name call it cannot resolve is listed as unproven and not edited', () => {
    const r = sites('lib.ts#fn');
    expect(show(r.unproven)).toEqual([e('app.ts', 'items.fn()', 6, 'call'), e('third.ts', 'x.fn()', 2, 'call')]);
    expect(r.unproven[0].caller).toBe('run');
    expect(r.sites.some((s) => s.line === r.unproven[0].line && s.file === 'app.ts' && s.column === r.unproven[0].column)).toBe(false);
  });

  it('--all-matches also edits the unproven call, and the unaliased specifier of a file holding one', () => {
    const r = sites('lib.ts#fn', true);
    const keys = r.sites.map((s) => `${s.file}:${s.line}:${s.column}`);
    expect(keys).toContain(at(TS, 'app.ts', 'items.fn()', 6));
    // + app.ts items.fn(), third.ts x.fn() and third.ts's unaliased `import { fn }` (app.ts specifiers are already proven)
    expect(r.sites.length).toBe(sites('lib.ts#fn').sites.length + 3);
    expect(show(r.unproven)).toContain(e('third.ts', 'import { fn }', 9, 'import'));
    const third = sites('other.ts#fn', true);                             // third.ts: edge fn() stays, x.fn() unproven
    expect(show(third.unproven)).toContain(e('third.ts', 'x.fn()', 2, 'call'));   // third.ts's specifier is already proven for other.ts#fn
    expect(third.sites.map((s) => s.file)).toContain('third.ts');
  });

  it('methods: this.m(), instance x.m() and static C.m() are proven; no import specifier', () => {
    expect(show(sites('lib.ts#C.n').proven)).toEqual([e('app.ts', 'c.n()', 2, 'call'), e('lib.ts', 'this.n()', 5, 'call')]);
    expect(show(sites('lib.ts#C.s').proven)).toEqual([e('app.ts', 'C.s()', 2, 'call')]);
  });

  it('a function of another file with the same name has its own sites', () => {
    expect(show(sites('other.ts#fn').proven)).toEqual([e('other.ts', 'return fn()', 7, 'call'), e('third.ts', 'return fn()', 7, 'call'), e('third.ts', 'import { fn }', 9, 'import')].sort());
  });
});

describe('renameSitesOf: Python (never reaches TypeScript files)', () => {
  const ctx = loadQueryContext(repoOf(PY), { cli: { languages: ['typescript', 'python'] } });
  const sites = (t: string, allMatches = false) => renameSitesOf(ctx, resolveCallTarget(ctx, t), { allMatches });
  const e = (file: string, needle: string, off: number, kind: string) => `${at(PY, file, needle, off)} ${kind}`;

  it('from-import, module.attr call, decorator use; the keyword argument stays; a TS file call is not listed', () => {
    const r = sites('mod.py#old');
    expect(show(r.proven).sort()).toEqual([
      e('app.py', 'import old', 7, 'import'),
      e('app.py', '@old', 1, 'use'),
      e('app.py', '    old()', 4, 'call'),
      e('app.py', 'mod.old()', 4, 'call'),
      e('app.py', 'old(old=1)', 0, 'call'),    // the call is renamed, the keyword `old=` is not
    ].sort());
    expect(r.sites.some((s) => s.file === 'app.py' && s.line === 13 && s.column === 9)).toBe(false);
    expect(r.unproven).toEqual([]);          // x.ts `o.old()` is TypeScript, `old(old=1)`'s keyword is no call
    expect(r.sites.some((s) => s.file === 'x.ts')).toBe(false);
  });

  it('self.m(), cls.m(), instance and class-qualified calls of a method', () => {
    expect(show(sites('mod.py#K.old2').proven).sort()).toEqual([
      e('app.py', 'k.old2()', 2, 'call'),
      e('app.py', 'K.old2(k)', 2, 'call'),
      e('mod.py', 'self.old2()', 5, 'call'),
      e('mod.py', 'cls.old2()', 4, 'call'),
    ].sort());
  });
});
