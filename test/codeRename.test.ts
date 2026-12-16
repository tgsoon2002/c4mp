import * as fs from 'fs';
import * as path from 'path';
import { commitCodeRename, planCodeRename, runCodeRename } from '../src/services/codeRename';
import type { RenameRequest } from '../src/services/codeRename';
import { cmdError, failedReport } from '../src/services/planState';
import type { WriteReport } from '../src/services/planState';
import { makeRepo, writeSource } from './helpers/planEditHarness';
import { phpHandler } from '../src/languages/php';
import { pythonHandler } from '../src/languages/python';

// b1004 (ED-4 slice 6): the rename service, in process, on temp repos (loadQueryContext is the real scan).
const CLI = { languages: ['typescript', 'python', 'php', 'cpp', 'swift'] };
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });

interface Scene { root: string; text: (rel: string) => string; planText: () => string }

/** A temp repo with `files`; `plan(link)` is the text of app.c4, `link(rel)` the link path from the plan folder to a file. */
function scene(files: Record<string, string>, plan?: (link: (rel: string) => string) => string): Scene {
  const { root, planDir } = makeRepo('c4mp-rename-', {});
  roots.push(root);
  const links: Record<string, string> = {};
  for (const [rel, text] of Object.entries(files)) links[rel] = writeSource(root, planDir, rel, text);
  const planFile = path.join(planDir, 'app.c4');
  if (plan) fs.writeFileSync(planFile, plan((rel) => links[rel]));
  return { root, text: (rel) => fs.readFileSync(path.join(root, rel), 'utf8'), planText: () => fs.readFileSync(planFile, 'utf8') };
}

const planOf = (head: string, body: (link: (rel: string) => string) => string[]) => (link: (rel: string) => string): string => [
  'model {', "  app = system 'App' {", "    api = container 'Api' {", `      core = component '${head}' {`, ...body(link), '      }', '    }', '  }', '}', '',
].join('\n');

const req = (target: string, newName: string, allMatches = false): RenameRequest => ({ target, newName, allMatches });
const error = (r: WriteReport): string => `${r.error?.code}: ${r.error?.message}`;

const LIB = [
  'export function add(a: number): number {',
  '  return a + 1;',
  '}',
  'export function twice(): number {',
  '  return add(add(1));',
  '}',
  'export const table = { add };',
  '',
].join('\n');
const FILES: Record<string, string> = {
  'src/lib.ts': LIB,
  'src/use.ts': "import { add } from './lib';\nexport const r = add(2) + add(3);\nexport const f = add;\n",
  'src/alias.ts': "import { add as al } from './lib';\nexport const r = al(1);\n",
  'src/ns.ts': "import * as lib from './lib';\nexport const r = lib.add(1);\nexport const k = lib.add;\n",
  'src/other.ts': 'function add(): number { return 0; }\nexport const z = add();\n',
  'src/unres.ts': 'export function g(o: any) { return o.add(1); }\n',
};
const FN_PLAN = planOf('Core', (link) => ["        add = function 'add' {", `          link ${link('src/lib.ts')}#add`, '        }']);

describe('planCodeRename / runCodeRename (TS): the traced sites', () => {
  it('dry run writes nothing and lists every edit; --yes rewrites code, link and c-item; an aliased call keeps its alias', () => {
    const s = scene(FILES, FN_PLAN);
    const before = Object.keys(FILES).map((f) => s.text(f));
    const dry = runCodeRename(s.root, CLI, req('src/lib.ts#add', 'sum'), {});
    expect(dry).toMatchObject({ ok: true, dryRun: true, written: false, error: null, headline: 'edit rename src/lib.ts#add -> sum' });
    expect(Object.keys(FILES).map((f) => s.text(f))).toEqual(before);
    expect(dry.files.map((f) => f.file).slice(0, 4)).toEqual(['src/alias.ts', 'src/lib.ts', 'src/ns.ts', 'src/use.ts']);
    expect(dry.renamed?.map((r) => `${r.file}:${r.line}:${r.column} ${r.kind}`)).toEqual(expect.arrayContaining([
      'src/lib.ts:1:17 definition', 'src/lib.ts:5:10 call', 'src/lib.ts:7:24 use', 'src/use.ts:1:10 import', 'src/use.ts:2:18 call', 'src/ns.ts:2:22 call', 'src/ns.ts:3:22 use', 'src/alias.ts:1:10 import',
    ]));
    expect(dry.renamed?.some((r) => r.file === 'src/alias.ts' && r.kind === 'call')).toBe(false);
    expect(dry.unproven?.map((u) => u.file)).toEqual(['src/unres.ts']);
    expect(dry.notes.join('\n')).toMatch(/other definition .*src\/other\.ts:1 \(add\)/);
    expect(dry.notes.join('\n')).toMatch(/the plan follows: 1 link, 0 test cases, c-item app\.api\.core\.add -> app\.api\.core\.sum/);

    const done = runCodeRename(s.root, CLI, req('src/lib.ts#add', 'sum'), { yes: true });
    expect(done).toMatchObject({ ok: true, dryRun: false, written: true, error: null });
    expect(s.text('src/lib.ts')).toBe(LIB.replace('function add', 'function sum').replace('add(add(1))', 'sum(sum(1))').replace('{ add }', '{ add: sum }'));
    expect(s.text('src/use.ts')).toBe("import { sum } from './lib';\nexport const r = sum(2) + sum(3);\nexport const f = sum;\n");
    expect(s.text('src/alias.ts')).toBe("import { sum as al } from './lib';\nexport const r = al(1);\n");
    expect(s.text('src/ns.ts')).toBe("import * as lib from './lib';\nexport const r = lib.sum(1);\nexport const k = lib.sum;\n");
    expect(s.text('src/other.ts')).toBe(FILES['src/other.ts']);
    expect(s.text('src/unres.ts')).toBe(FILES['src/unres.ts']);
    expect(s.planText()).toMatch(/sum = function 'sum'/);
    expect(s.planText()).toMatch(/#sum\n/);
    expect(s.planText()).not.toMatch(/#add/);
  });

  it('--all-matches also renames the unproven call; without a plan link nothing in the plan changes (code only)', () => {
    const s = scene(FILES);
    const r = runCodeRename(s.root, CLI, req('src/lib.ts#add', 'sum', true), { yes: true });
    expect(r).toMatchObject({ ok: true, written: true });
    expect(s.text('src/unres.ts')).toBe('export function g(o: any) { return o.sum(1); }\n');
    expect(r.renamed?.some((x) => x.file === 'src/unres.ts')).toBe(true);
    expect(s.text('src/other.ts')).toBe(FILES['src/other.ts']);
  });

  it('several c-items match (D3): one id is renamed, all get the new title, a note lists them; an unlinked c-item named add stays', () => {
    const s = scene(FILES, planOf('Core', (link) => [
      "        add = function 'add' {", `          link ${link('src/lib.ts')}#add`, '        }',
      "        again = function 'add' {", `          link ${link('src/lib.ts')}#add`, '        }',
      "        add_lone = function 'add'",
    ]));
    const dry = runCodeRename(s.root, CLI, req('src/lib.ts#add', 'sum'), { yes: true });
    expect(dry).toMatchObject({ ok: true, written: true });
    expect(dry.notes.join('\n')).toMatch(/2 c-items link src\/lib\.ts#add and carry its name \(app\.api\.core\.add, app\.api\.core\.again\); only app\.api\.core\.add gets a new id/);
    expect(s.planText()).toMatch(/sum = function 'sum'/);
    expect(s.planText()).toMatch(/again = function 'sum'/);
    expect(s.planText()).toMatch(/add_lone = function 'add'/);
  });

  it('methods and statics (this., instance, Box.), overloads, shorthand and export { fn }', () => {
    const s = scene({
      'src/box.ts': [
        'export class Box {', '  open(): number { return 1; }', '  run(): number { return this.open(); }', '  static make(): number { return 2; }', '}',
        'export function go(): number { const b = new Box(); return b.open() + Box.make(); }', '',
      ].join('\n'),
      'src/ov.ts': ['export function ov(a: string): void;', 'export function ov(a: number): void;', 'export function ov(a: any): void {}', 'const o = { ov: 1 };', ''].join('\n'),
      'src/ex.ts': 'function fn(): number { return 1; }\nexport { fn };\nexport const t = { fn };\n',
    });
    expect(runCodeRename(s.root, CLI, req('src/box.ts#Box.open', 'start'), { yes: true })).toMatchObject({ ok: true, written: true });
    expect(runCodeRename(s.root, CLI, req('src/box.ts#Box.make', 'build'), { yes: true })).toMatchObject({ ok: true, written: true });
    expect(s.text('src/box.ts')).toBe([
      'export class Box {', '  start(): number { return 1; }', '  run(): number { return this.start(); }', '  static build(): number { return 2; }', '}',
      'export function go(): number { const b = new Box(); return b.start() + Box.build(); }', '',
    ].join('\n'));
    expect(runCodeRename(s.root, CLI, req('src/ov.ts#ov', 'ovl'), { yes: true })).toMatchObject({ ok: true, written: true });
    expect(s.text('src/ov.ts')).toBe(['export function ovl(a: string): void;', 'export function ovl(a: number): void;', 'export function ovl(a: any): void {}', 'const o = { ov: 1 };', ''].join('\n'));
    expect(runCodeRename(s.root, CLI, req('src/ex.ts#fn', 'fun'), { yes: true })).toMatchObject({ ok: true, written: true });
    expect(s.text('src/ex.ts')).toBe('function fun(): number { return 1; }\nexport { fun };\nexport const t = { fn: fun };\n');
  });
});

describe('planCodeRename: refusals (nothing written)', () => {
  const REFUSE: [string, Record<string, string>, string, string, string, RegExp][] = [
    ['a class', { 'src/box.ts': 'export class Box {}\n' }, 'src/box.ts#Box', 'Crate', 'invalid', /^rename takes a function, method or test case \(Box is a class\)$/],
    ['a value (b1021)', { 'src/c.ts': 'export const LIMIT = 5;\n' }, 'src/c.ts#LIMIT', 'MAX', 'invalid', /^rename takes a function, method or test case \(LIMIT is a value\)$/],
    ['a describe block', { 'test/a.test.ts': "describe('suite', () => {\n  it('one', () => {});\n});\n" }, 'test/a.test.ts#suite', 'other', 'invalid', /\(suite is a describe block\)/],
    ['the second of a repeated name', { 'src/d.ts': 'function dup() {}\nfunction dup() {}\n' }, 'src/d.ts#dup#2', 'other', 'invalid', /^dup#2 is a repeated name; rename needs a unique name$/],
    ['the first of a repeated name (D4)', { 'src/d.ts': 'function dup() {}\nfunction dup() {}\n' }, 'src/d.ts#dup', 'other', 'invalid', /^dup is a repeated name \(dup#2 exists\); rename needs a unique name$/],
    ['a nested function', { 'src/n.ts': 'function outer() {\n  function inner() {}\n  inner();\n}\n' }, 'src/n.ts#outer.inner', 'x', 'invalid', /^outer\.inner is declared inside outer; its calls are not traced, rename it by hand$/],
    ['an accessor (D8)', { 'src/c.ts': 'export class C {\n  get v() { return 1; }\n}\n' }, 'src/c.ts#C.v', 'w', 'invalid', /constructor, accessor or special method/],
    ['a constructor (D8)', { 'src/c.ts': 'export class C {\n  constructor() {}\n}\n' }, 'src/c.ts#C.constructor', 'w', 'invalid', /constructor, accessor or special method/],
    ['a Python dunder (D8)', { 'src/c.py': 'class C:\n    def __init__(self):\n        pass\n' }, 'src/c.py#C.__init__', 'setup', 'invalid', /constructor, accessor or special method/],
    ['an unknown name', { 'src/a.ts': 'export function f() {}\n' }, 'src/a.ts#nope', 'g', 'not-found', /nope/],
    ['the current name', { 'src/a.ts': 'export function f() {}\n' }, 'src/a.ts#f', 'f', 'invalid', /^nothing to rename: f is the current name$/],
    ['a TS name that is no identifier', { 'src/a.ts': 'export function f() {}\n' }, 'src/a.ts#f', '1x', 'invalid', /not a valid TypeScript\/JavaScript name/],
    ['a Python keyword', { 'src/a.py': 'def f():\n    pass\n' }, 'src/a.py#f', 'class', 'invalid', /not a valid Python name/],
    // b594: C++ and Swift got calls and their own rename rules; every built-in language now reads call sites and has a rule, so the
    // refusals 'rename needs call sites' and the default (TypeScript/JavaScript) rule of a language without one have no built-in case left.
    ['a C++ keyword', { 'src/a.cpp': 'void f() {}\n' }, 'src/a.cpp#f', 'class', 'invalid', /^'class' is not a valid C\+\+ name$/],
    ['a Swift name that is no identifier', { 'src/a.swift': 'func f() {}\n' }, 'src/a.swift#f', '1x', 'invalid', /^'1x' is not a valid Swift name$/],
    ['a PHP name that is no identifier', { 'src/a.php': '<?php\nfunction f() {}\n' }, 'src/a.php#f', '1x', 'invalid', /^'1x' is not a valid PHP name$/],
    ['a PHP method: its name node is not found (rename reads functions only)', { 'src/a.php': '<?php\nclass C {\n  function __construct() {}\n}\n' }, 'src/a.php#C.__construct', 'setup', 'invalid', /^cannot find the name of C.__construct in src\/a.php$/],
    ['a name that exists in the file', { 'src/a.ts': 'export function f() {}\nexport function g() {}\n' }, 'src/a.ts#f', 'g', 'invalid', /^g is already a function \(src\/a\.ts:2\)$/],
    ['a parameter that would shadow a renamed call', { 'src/a.ts': 'export function f() {}\n', 'src/b.ts': "import { f } from './a';\nexport function h(plus: number) { return f() + plus; }\n" }, 'src/a.ts#f', 'plus', 'invalid', /^plus is already declared \(src\/b\.ts:2\)$/],
    ['a re-export (D1)', { 'src/a.ts': 'export function f() {}\n', 'src/barrel.ts': "export { f } from './a';\n" }, 'src/a.ts#f', 'g', 'invalid', /re-exported \(src\/barrel\.ts:1\)/],
    ['a new name that breaks the parse (D6)', { 'src/a.ts': 'export function f() {}\nexport const x = f();\n' }, 'src/a.ts#f', 'class', 'parse-worse', /adds \d+ parse errors? to src\/a\.ts/],
  ];
  it.each(REFUSE)('%s', (_label, files, target, newName, code, message) => {
    const s = scene(files);
    const r = runCodeRename(s.root, CLI, req(target, newName), { yes: true });
    expect(r).toMatchObject({ ok: false, written: false });
    expect(r.error?.code).toBe(code);
    expect(r.error?.message).toMatch(message);
    for (const [rel, text] of Object.entries(files)) expect(s.text(rel)).toBe(text);
  });
});

describe('test cases', () => {
  const A_TEST = ["describe('suite', () => {", "  it('first one', () => {", '    expect(1).toBe(1);', '  });', "  it('second', () => {});", '});', ''].join('\n');
  const CASE = (name: string) => `test/a.test.ts#suite › ${name}`;
  const plan = planOf('Core', (link) => [
    "        one = function 'one' {", `          link '${link('test/a.test.ts')}#suite › first one'`, '        }',
    `        test 'T' { case '${CASE('first one')}' }`,
  ]);

  it('the title literal, the plan case and the plan link follow; the quote stays', () => {
    const s = scene({ 'test/a.test.ts': A_TEST }, plan);
    const done = runCodeRename(s.root, CLI, req(CASE('first one'), "it's new"), { yes: true });
    expect(done).toMatchObject({ ok: true, written: true });
    expect(done.renamed).toEqual([{ file: 'test/a.test.ts', line: 2, column: 6, kind: 'title' }]);
    expect(s.text('test/a.test.ts')).toBe(A_TEST.replace("'first one'", "'it\\'s new'"));
    expect(s.planText()).toContain("case 'test/a.test.ts#suite › it\\'s new'");
    expect(s.planText()).toContain("#suite › it\\'s new'");
    expect(s.planText()).not.toContain('first one');
  });

  it.each<[string, string]>([['a name with the separator', 'a › b'], ['a name with ASCII >', 'a > b'], ['two spaces', 'a  b'], ['an empty name', '']])('%s is refused', (_label, newName) => {
    const s = scene({ 'test/a.test.ts': A_TEST }, plan);
    const r = runCodeRename(s.root, CLI, req(CASE('first one'), newName), {});
    expect(r.error?.code).toBe('invalid');
  });

  it('a template title with ${ is refused; a name that exists is refused', () => {
    const s = scene({ 'test/a.test.ts': "describe('suite', () => {\n  it(`t ${1}`, () => {});\n  it('second', () => {});\n});\n" });
    expect(runCodeRename(s.root, CLI, req('test/a.test.ts#suite › t ${1}', 'x'), {}).error?.message).toMatch(/\$\{/);
    const taken = scene({ 'test/a.test.ts': A_TEST });
    expect(runCodeRename(taken.root, CLI, req(CASE('first one'), 'second'), {}).error?.message).toBe('second is already a test case (test/a.test.ts:5)');
  });
});

describe('Python', () => {
  const M = 'def f(x):\n    return x + 1\n\n\nclass C:\n    def m(self):\n        return self.m2()\n\n    def m2(self):\n        return 1\n\n    @staticmethod\n    def st():\n        return 2\n';
  it('from m import f, import m; m.f(), self.m(), C.st() and a test case with its plan case', () => {
    const s = scene({
      'm.py': M,
      'u1.py': 'from m import f\n\nr = f(1)\n',
      'u2.py': 'import m\n\nr = m.f(1)\nk = m.C.st()\n',
      'test/test_a.py': 'def test_x():\n    assert True\n',
    }, planOf('Core', () => ["        test 'T' { case 'test/test_a.py#test_x' }"]));
    expect(runCodeRename(s.root, CLI, req('m.py#f', 'g'), { yes: true })).toMatchObject({ ok: true, written: true });
    expect(s.text('m.py')).toBe(M.replace('def f(', 'def g('));
    expect(s.text('u1.py')).toBe('from m import g\n\nr = g(1)\n');
    expect(s.text('u2.py')).toBe('import m\n\nr = m.g(1)\nk = m.C.st()\n');
    expect(runCodeRename(s.root, CLI, req('m.py#C.m2', 'm3'), { yes: true })).toMatchObject({ ok: true, written: true });
    expect(s.text('m.py')).toContain('return self.m3()');
    expect(s.text('m.py')).toContain('def m3(self)');
    expect(runCodeRename(s.root, CLI, req('test/test_a.py#test_x', 'test_y'), { yes: true })).toMatchObject({ ok: true, written: true });
    expect(s.text('test/test_a.py')).toBe('def test_y():\n    assert True\n');
    expect(s.planText()).toContain("case 'test/test_a.py#test_y'");
  });
});

describe('commitCodeRename: all or nothing', () => {
  it('a plan write that fails puts every code file back (rolled-back, both reasons)', () => {
    const s = scene(FILES, FN_PLAN);
    const planBefore = s.planText();
    const plan = planCodeRename(s.root, CLI, req('src/lib.ts#add', 'sum'));
    const r = commitCodeRename(plan, (spec) => failedReport(spec.command, spec.opts, cmdError('invalid', 'disk full')));
    expect(r).toMatchObject({ ok: false, written: false });
    expect(r.error?.code).toBe('rolled-back');
    expect(r.error?.message).toContain('invalid: disk full');
    expect(r.error?.message).toContain('were put back, nothing written');
    for (const [rel, text] of Object.entries(FILES)) expect(s.text(rel)).toBe(text);
    expect(s.planText()).toBe(planBefore);
  });

  it('a file changed between plan and commit: nothing is written (changed)', () => {
    const s = scene(FILES);
    const plan = planCodeRename(s.root, CLI, req('src/lib.ts#add', 'sum'));
    fs.writeFileSync(path.join(s.root, 'src/use.ts'), "// edited\nimport { add } from './lib';\n");
    const r = commitCodeRename(plan);
    expect(r).toMatchObject({ ok: false, written: false });
    expect(r.error?.code).toBe('changed');
    expect(s.text('src/lib.ts')).toBe(LIB);
  });
});

// LP-3b (b1055): the rename rules come from the language descriptor; a descriptor without them keeps the defaults.
describe('rename rules in the language descriptor', () => {
  it('python declares its identifier rule and dotted test names; php its identifier rule only', () => {
    expect(pythonHandler.testCaseNames).toBe('dotted');
    expect(pythonHandler.identifier).toMatchObject({ label: 'Python' });
    expect(pythonHandler.identifier?.keywords).toContain('lambda');
    expect(pythonHandler.identifier?.implicit?.test('__init__')).toBe(true);
    expect(phpHandler.identifier).toMatchObject({ label: 'PHP' });   // b594: PHP reads calls, so rename is on and needs its rule
    expect(phpHandler.identifier?.implicit?.test('__construct')).toBe(true);
    expect(phpHandler.testCaseNames).toBeUndefined();
  });
});
