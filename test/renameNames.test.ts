import * as fs from 'fs';
import * as path from 'path';
import { runCodeRename } from '../src/services/codeRename';
import type { WriteReport } from '../src/services/planState';
import { makeRepo, writeSource } from './helpers/planEditHarness';

// b1300: `edit rename` for top-level values, classes and types, in process, on temp repos (the real scan).
const CLI = { languages: ['typescript', 'python', 'php'] };
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });

interface Scene { run: (target: string, newName: string, allMatches?: boolean) => WriteReport; text: (rel: string) => string; plan: () => string }

/** A temp repo with `files` (lines); `plan` gives the body of component Core from the link path of a file. */
function scene(files: Record<string, string[]>, plan?: (link: (rel: string) => string) => string[]): Scene {
  const { root, planDir } = makeRepo('c4mp-names-', {});
  roots.push(root);
  const links: Record<string, string> = {};
  for (const [rel, lines] of Object.entries(files)) links[rel] = writeSource(root, planDir, rel, lines.join('\n') + '\n');
  const file = path.join(planDir, 'app.c4');
  if (plan) fs.writeFileSync(file, ['model {', "  app = system 'App' {", "    api = container 'Api' {", "      core = component 'Core' {", ...plan((r) => links[r]), '      }', '    }', '  }', '}', ''].join('\n'));
  return {
    run: (target, newName, allMatches = false) => runCodeRename(root, CLI, { target, newName, allMatches }, { yes: true }),
    text: (rel) => fs.readFileSync(path.join(root, rel), 'utf8').trimEnd(),
    plan: () => fs.readFileSync(file, 'utf8'),
  };
}
const done = { ok: true, written: true };

describe('edit rename: values, classes and types in TypeScript (b1300)', () => {
  it('renames through imports, re-exports, namespaces and object shorthands; an alias keeps its name', () => {
    const s = scene({
      'src/lib.ts': ['export const LIMIT = 1;', 'export const all = { LIMIT };', 'export type L = typeof LIMIT;'],
      'src/index.ts': ["export { LIMIT } from './lib';", "export { LIMIT as TOP } from './lib';"],
      'src/star.ts': ["export * from './lib';"],
      'src/a.ts': ["import { LIMIT } from './index';", "import { LIMIT as own, TOP } from './index';", "import * as ns from './star';", 'export const s = LIMIT + own + TOP + ns.LIMIT;'],
    });
    const r = s.run('src/lib.ts#LIMIT', 'MAX');
    expect(r).toMatchObject(done);
    expect(s.text('src/lib.ts')).toBe('export const MAX = 1;\nexport const all = { LIMIT: MAX };\nexport type L = typeof MAX;');
    expect(s.text('src/index.ts')).toBe("export { MAX } from './lib';\nexport { MAX as TOP } from './lib';");
    expect(s.text('src/a.ts')).toBe("import { MAX } from './index';\nimport { MAX as own, TOP } from './index';\nimport * as ns from './star';\nexport const s = MAX + own + TOP + ns.MAX;");
    expect(r.notes.join('\n')).toMatch(/keep their own text .*src\/a\.ts:2, src\/a\.ts:4/);
    expect(r.notes.join('\n')).toMatch(/src\/index\.ts can offer this name to other projects/);
    expect(r.renamed!.map((x) => x.kind)).toEqual(expect.arrayContaining(['definition', 'import', 'use', 'type', 'export']));
  });

  it('a class: plan links of it and of its methods follow, and the c-item', () => {
    const s = scene({ 'src/box.ts': ['export class Box {', '  add() { return Box.name; }', '}'], 'src/b.ts': ["import { Box } from './box';", 'export const b: Box = new Box();'] }, (link) => [
      "        Box = class 'Box' {", `          link ${link('src/box.ts')}#Box`, '        }', "        add = function 'add' {", `          link ${link('src/box.ts')}#Box.add`, '        }',
    ]);
    expect(s.run('src/box.ts#Box', 'Crate')).toMatchObject(done);
    expect(s.text('src/box.ts')).toBe('export class Crate {\n  add() { return Crate.name; }\n}');
    expect(s.text('src/b.ts')).toBe("import { Crate } from './box';\nexport const b: Crate = new Crate();");
    expect(s.plan()).toContain('src/box.ts#Crate\n');
    expect(s.plan()).toContain('src/box.ts#Crate.add\n');
    expect(s.plan()).toContain("Crate = class 'Crate'");
  });

  it('a merged declaration is one name: interface + namespace, type + value', () => {
    const s = scene({ 'src/a.ts': ['export interface Pair { a: 1 }', 'export interface Pair { b: 2 }', 'export const Size = 1;', 'export type Size = number;', 'export class Bag {}', 'export namespace Bag { export const n = 1; }', 'export const k = Bag.n;'] });
    expect(s.run('src/a.ts#Pair', 'Two')).toMatchObject(done);
    expect(s.run('src/a.ts#Size', 'Width')).toMatchObject(done);
    expect(s.run('src/a.ts#Bag', 'Sack')).toMatchObject(done);
    expect(s.text('src/a.ts')).not.toMatch(/Pair|Size|Bag/);
  });

  it('a CommonJS export renames its key with the name, for functions too', () => {
    const s = scene({
      'm.js': ['const LIM = 2;', 'class Car {}', 'function add() { return 1; }', 'module.exports = { LIM, add, Car: Car };'],
      'b.js': ["const { LIM, add } = require('./m');", 'exports.LIM = LIM;', 'exports.add = add;'],
      'a.js': ["const { LIM } = require('./b');", "const m = require('./m');", 'console.log(LIM, m.LIM, m.add(), new m.Car());'],
    });
    for (const [from, to] of [['LIM', 'TOP'], ['add', 'sum'], ['Car', 'Auto']]) expect(s.run(`m.js#${from}`, to)).toMatchObject(done);
    expect(s.text('m.js').split('\n')[3]).toBe('module.exports = { TOP, sum, Auto: Auto };');
    expect(s.text('b.js')).toBe("const { TOP, sum } = require('./m');\nexports.TOP = TOP;\nexports.add = sum;");   // b's importers of add are not traced
    expect(s.text('a.js')).toBe("const { TOP } = require('./b');\nconst m = require('./m');\nconsole.log(TOP, m.TOP, m.sum(), new m.Auto());");
  });

  it('says which places in code it cannot prove; --all-matches takes an import that does not resolve', () => {
    const s = scene({
      'src/a.ts': ['export const V = 1;   // V is a value'],
      'src/b.ts': ["export * as ns from './a';", "export const l = import('./a').then((m) => m.V);", "import * as a from './a';", "export const k = a['V'];"],
      'src/c.ts': ["import { V } from './gone';", 'export const c = V;'],
    });
    const r = s.run('src/a.ts#V', 'W');
    expect(r.notes.join('\n')).toMatch(/check by hand: 'V' is still in code at src\/b\.ts:2, src\/b\.ts:4;/);
    expect(r.unproven!.map((u) => `${u.file}:${u.line}`)).toEqual(['src/c.ts:1', 'src/c.ts:2']);
    expect(s.text('src/c.ts')).toContain('{ V }');
    expect(s.run('src/a.ts#W', 'V')).toMatchObject(done);
    expect(s.run('src/a.ts#V', 'W', true)).toMatchObject(done);
    expect(s.text('src/c.ts')).toBe("import { W } from './gone';\nexport const c = W;");
  });

  it('a function: typeof in a type position is renamed as well', () => {
    const s = scene({ 'src/a.ts': ['export function fn() {}', 'export type F = typeof fn;'], 'src/b.ts': ["import { fn } from './a';", "import * as a from './a';", 'export type G = typeof fn | typeof a.fn;'] });
    expect(s.run('src/a.ts#fn', 'go')).toMatchObject(done);
    expect(s.text('src/a.ts')).toBe('export function go() {}\nexport type F = typeof go;');
    expect(s.text('src/b.ts').split('\n')[2]).toBe('export type G = typeof go | typeof a.go;');
  });
});

describe('edit rename: values and classes in Python (b1300)', () => {
  it('follows __init__.py, a submodule import, a quoted annotation and global; members of a test class keep their plan cases', () => {
    const s = scene({
      'pkg/__init__.py': ['from .mod import LIMIT, Box as Crate'],
      'pkg/mod.py': ['LIMIT = 3', 'class Box:', '    pass', 'def go(x: "Box"):', '    global LIMIT', '    LIMIT = 4'],
      'app.py': ['from pkg import mod, LIMIT', 'def f():', '    from pkg.mod import Box', '    return Box(), mod.Box(), mod.LIMIT, LIMIT'],
      'test/test_a.py': ['class TestBox:', '    def test_x(self):', '        pass'],
    }, () => ["        test 'T' { case 'test/test_a.py#TestBox.test_x' }"]);
    expect(s.run('pkg/mod.py#LIMIT', 'TOP')).toMatchObject(done);
    const r = s.run('pkg/mod.py#Box', 'Case');
    expect(r).toMatchObject(done);
    expect(r.notes.join('\n')).not.toMatch(/check by hand/);
    expect(s.text('pkg/__init__.py')).toBe('from .mod import TOP, Case as Crate');
    expect(s.text('pkg/mod.py')).toBe('TOP = 3\nclass Case:\n    pass\ndef go(x: "Case"):\n    global TOP\n    TOP = 4');
    expect(s.text('app.py')).toBe('from pkg import mod, TOP\ndef f():\n    from pkg.mod import Case\n    return Case(), mod.Case(), mod.TOP, TOP');
    expect(s.run('test/test_a.py#TestBox', 'TestCase')).toMatchObject(done);
    expect(s.plan()).toContain("case 'test/test_a.py#TestCase.test_x'");
  });

  it('names `__all__` and `import *` as places to check', () => {
    const s = scene({ 'm.py': ['LIMIT = 3', "__all__ = ['LIMIT']"], 'a.py': ['from m import *', 'print(LIMIT)'] });
    expect(s.run('m.py#LIMIT', 'TOP').notes.join('\n')).toMatch(/check by hand: 'LIMIT' is still in code at a\.py:2, m\.py:2;/);
  });
});

describe('edit rename: refusals for values, classes and types (nothing written)', () => {
  const A = ['export const V = 1;', 'export class K { x = 1; }', 'export enum Color { Red }'];
  const REFUSE: [string, Record<string, string[]>, string, string, RegExp][] = [
    ['a name the file has', { 'a.ts': A }, 'a.ts#V', 'K', /^K is already a class \(a\.ts:2\)/],
    ['a name a file that imports it has', { 'a.ts': A, 'b.ts': ["import { V } from './a';", 'const W = V;'] }, 'a.ts#V', 'W', /^W is already a value \(b\.ts:2\)/],
    ['a package import of that name', { 'a.ts': A, 'b.ts': ["import { W } from 'lib';", "import { V } from './a';", 'f(V, W);'] }, 'a.ts#V', 'W', /^W is already declared or imported in b\.ts/],
    ['two names behind one barrel', { 'a.ts': A, 'b.ts': ['export const W = 1;'], 'all.ts': ["export * from './a';", "export * from './b';"] }, 'a.ts#V', 'W', /all\.ts has both names/],
    ['a parameter that would hide a use', { 'a.ts': A, 'b.ts': ["import { V } from './a';", 'export function q(W: number) { return V + W; }'] }, 'a.ts#V', 'W', /^W means another name at b\.ts:2/],
    ['a local in a Python function', { 'a.py': ['V = 1', 'def f(xs):', '    for w in xs:', '        print(V, w)'] }, 'a.py#V', 'w', /^w means another name at a\.py:4/],
    ['a global the file uses', { 'a.ts': [...A, 'export const m = new Map([[V, 1]]);'] }, 'a.ts#V', 'Map', /^Map is already used at a\.ts:4/],
    ['a function and a type of one name', { 'a.ts': ['export function Two() {}', 'export interface Two { a: 1 }'] }, 'a.ts#Two', 'Q', /^Two is a function and a type in a\.ts \(lines 1 and 2\)/],
    ['an enum member', { 'a.ts': A }, 'a.ts#Color.Red', 'Blue', /Color is there, but class fields, enum members and local variables cannot be renamed/],
    ['a class field', { 'a.ts': A }, 'a.ts#K.x', 'y', /class fields, enum members and local variables cannot/],
    ['a class inside a class', { 'a.py': ['class A:', '    class B:', '        pass'] }, 'a.py#A.B', 'C', /^A\.B is a class inside another one/],
    ['a name Python reads itself', { 'a.py': ["__all__ = ['x']"] }, 'a.py#__all__', 'names', /^__all__ is a special name/],
    ['a language without name references', { 'a.php': ['<?php', 'class C {}'] }, 'a.php#C', 'D', /^rename of a class is not supported for php yet/],
    ['a keyword', { 'a.py': ['V = 1'] }, 'a.py#V', 'class', /not a valid Python name/],
  ];
  it.each(REFUSE)('%s', (_what, files, target, newName, message) => {
    const s = scene(files);
    const r = s.run(target, newName);
    expect(r).toMatchObject({ ok: false, written: false });
    expect(r.error?.message).toMatch(message);
    for (const [rel, lines] of Object.entries(files)) expect(s.text(rel)).toBe(lines.join('\n'));
  });
});
