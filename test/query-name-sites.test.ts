import { loadQueryContext } from '../src/query/context';
import { QueryError } from '../src/query/errors';
import { formatRefs } from '../src/query/format';
import { nameSitesOf, nameTargets, type NameSite } from '../src/query/nameSites';
import { refsOf } from '../src/query/refs';
import { tmpDir, makeTree } from './helpers/tmp';

// b1298: refs for top-level values, classes and types, through imports, aliases, namespaces and re-exports.

const contextOf = (files: Record<string, string[]>, opts?: Parameters<typeof loadQueryContext>[1]) =>
  loadQueryContext(makeTree(tmpDir('c4mp-names-'), Object.fromEntries(Object.entries(files).map(([f, lines]) => [f, lines.join('\n') + '\n']))), opts);

const show = (s: NameSite): string => [
  `${s.file}:${s.line}${s.column === undefined ? '' : `:${s.column}`}`, s.kind, s.renameable ? '' : 'fixed', s.shorthand ? 'shorthand' : '', s.as ? `as ${s.as}` : '',
].filter(Boolean).join(' ');

function sites(ctx: ReturnType<typeof contextOf>, name: string): string[] {
  return nameSitesOf(ctx, nameTargets(ctx, name)[0]).sites.map(show);
}

function errorOf(fn: () => unknown): QueryError {
  try { fn(); } catch (e) { return e as QueryError; }
  throw new Error('expected an error');
}

describe('nameSitesOf, TypeScript', () => {
  it('lists own places, imports, aliases, a namespace and what a rename must keep', () => {
    const ctx = contextOf({
      'lib.ts': ['export class Box {}', 'export const made = { Box };', 'export { Box as Crate };', 'let b: Box = new Box();'],
      'a.ts': ["import { Box, Box as Kiste, Crate } from './lib';", "import * as lib from './lib';", 'new Box();', 'new Kiste();', 'let c: lib.Box, d: typeof Crate;', 'function f(Box: number) { return Box; }'],
      'other.ts': ['export class Box {}', 'new Box();'],
    });
    expect(sites(ctx, 'lib.ts#Box')).toEqual([
      'a.ts:1:10 import', 'a.ts:1:15 import as Kiste', 'a.ts:1:29 import fixed', 'a.ts:3:5 use', 'a.ts:4:5 use fixed', 'a.ts:5:12 type', 'a.ts:5:27 type fixed',
      'lib.ts:1:14 definition', 'lib.ts:2:23 use shorthand', 'lib.ts:3:10 export as Crate', 'lib.ts:4:8 type', 'lib.ts:4:18 use',
    ]);
  });

  it('follows re-exports over several files, keeps the text behind a renaming one, and ends a cycle', () => {
    const ctx = contextOf({
      'lib.ts': ['export interface Slot { a: 1 }'],
      'one.ts': ["export * from './lib';", "export * from './two';"],
      'two.ts': ["export { Slot, Slot as Place } from './one';"],
      'app.ts': ["import { Slot, Place } from './two';", 'let a: Slot, b: Place;'],
    });
    expect(sites(ctx, 'Slot')).toEqual([
      'app.ts:1:10 import', 'app.ts:1:16 import fixed', 'app.ts:2:8 type', 'app.ts:2:17 type fixed',
      'lib.ts:1:18 definition', 'two.ts:1:10 export', 'two.ts:1:16 export as Place',
    ]);
  });

  it('does not follow a file that gives the name to something else', () => {
    const ctx = contextOf({
      'lib.ts': ['export const K = 1;'],
      'named.ts': ["export { J } from './lib';"],                             // no star: K is not offered
      'own.ts': ["export * from './lib';", 'export const K = 2;'],
      'swap.ts': ["import { K } from './lib';", 'const L = K;', 'export { L as K };'],
      'app.ts': ["import { K } from './named';", "import { K as K2 } from './own';", "import { K as K3 } from './swap';", 'f(K, K2, K3);'],
    });
    expect(sites(ctx, 'lib.ts#K')).toEqual(['lib.ts:1:14 definition', 'swap.ts:1:10 import', 'swap.ts:2:11 use']);
  });

  it('lists a default import by its line, and both declarations of a merged interface', () => {
    const ctx = contextOf({
      'lib.ts': ['export default class Def {}', 'export interface M { a: 1 }', 'export interface M { b: 1 }'],
      'app.ts': ["import Any from './lib';", 'new Any();'],
    });
    expect(sites(ctx, 'Def')).toEqual(['app.ts:1 import fixed as Any', 'app.ts:2:5 use fixed', 'lib.ts:1:22 definition as default']);
    expect(sites(ctx, 'M')).toEqual(['lib.ts:2:18 definition', 'lib.ts:3:18 definition']);
  });

  it('puts an import from a file that was not found under unproven', () => {
    const ctx = contextOf({ 'lib.ts': ['export const K = 1;'], 'app.ts': ["import { K } from './gone';", "import { K as P } from 'pkg';", 'f(K, P);'] });
    expect(nameSitesOf(ctx, nameTargets(ctx, 'K')[0]).unproven.map(show)).toEqual(['app.ts:1:10 import', 'app.ts:3:3 use']);
  });
});

describe('nameSitesOf, Python', () => {
  it('follows __init__.py, a module import and an import in a function', () => {
    const ctx = contextOf({
      'pkg/__init__.py': ['from .core import Box, LIMIT as MAX'],
      'pkg/core.py': ['LIMIT = 3', 'class Box:', '    pass', 'b = Box()'],
      'app.py': ['from pkg import Box, MAX', 'import pkg.core', 'def f(x: Box):', '    from pkg.core import LIMIT', '    return pkg.core.Box(LIMIT, MAX)'],
    }, { cli: { languages: ['python'] } });
    expect(sites(ctx, 'Box')).toEqual(['app.py:1:17 import', 'app.py:3:10 type', 'app.py:5:21 use', 'pkg/__init__.py:1:19 import', 'pkg/core.py:2:7 definition', 'pkg/core.py:4:5 use']);
    expect(sites(ctx, 'LIMIT')).toEqual(['app.py:1:22 import fixed', 'app.py:4:26 import', 'app.py:5:25 use', 'app.py:5:32 use fixed', 'pkg/__init__.py:1:24 import as MAX', 'pkg/core.py:1:1 definition']);
  });
});

describe('refsOf for values, classes and types', () => {
  const ctx = contextOf({
    'lib.ts': ['export const Size = 1;', 'export type Size = number;', 'export interface Pair { a: Size }', 'export const solo = 2;'],
    'app.ts': ["import { Size } from './lib';", 'f(Size);'],
    'other.ts': ['export function solo() {}', 'export class C { solo2() {} }', 'export const solo2 = 1;'],
  });

  it('names both kinds of a name in the header and counts by kind', () => {
    const r = refsOf(ctx, 'Size');
    expect(r.target).toEqual({ name: 'Size', file: 'lib.ts', line: 1, kinds: ['type', 'value'] });
    expect(formatRefs(r).split('\n')[0]).toBe('lib.ts:1  Size  (type, value)');
    expect(refsOf(ctx, 'Size', { kind: 'type' })).toMatchObject({ total: 1, files: 1, refs: [{ file: 'lib.ts', line: 3, column: 28, kind: 'type' }] });
  });

  it('joins a function and a class of one name; a call stays a call', () => {
    const py = contextOf({ 'lib.py': ['def Pair(): pass', 'class Pair: pass', 'x: Pair = Pair()'] }, { cli: { languages: ['python'] } });
    const r = refsOf(py, 'Pair');
    expect(r.target.kinds).toEqual(['function', 'class']);
    expect(r.refs.map((s) => `${s.line} ${s.kind}`)).toEqual(['1 definition', '2 definition', '3 type', '3 call']);
  });

  it('asks for path#name when two files declare the name, and prefers an exact name to a method', () => {
    const e = errorOf(() => refsOf(ctx, 'solo'));
    expect([e.code, e.candidates]).toEqual(['ambiguous', ['lib.ts#solo', 'other.ts#solo']]);
    expect(refsOf(ctx, 'solo2').target.kinds).toEqual(['value']);
    expect(errorOf(() => refsOf(ctx, 'nothing')).code).toBe('not-found');
  });

  it('says so for a language that does not record names, and still answers for its functions', () => {
    const rust = contextOf({ 'a.rs': ['pub struct Slot { a: i32 }', 'pub fn make() {}', 'pub fn go() { make(); }'] }, { cli: { languages: ['rust'] } });
    const e = errorOf(() => refsOf(rust, 'Slot'));
    expect([e.code, e.message]).toEqual(['invalid', expect.stringMatching(/^refs for a (class|type) is not supported for rust yet$/)]);
    expect(refsOf(rust, 'make').total).toBe(2);
  });
});
