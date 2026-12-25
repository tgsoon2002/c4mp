import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import { loadQueryContext } from '../src/query/context';
import { formatCallers } from '../src/query/format';
import { callersAndUses, refsOf } from '../src/query/refs';
import type { RefSite } from '../src/query/refs';
import { runCodeRename } from '../src/services/codeRename';
import { makeRepo, writeSource } from './helpers/planEditHarness';
import { tmpDir, makeTree } from './helpers/tmp';

// b1383: a function behind `export { f } from`, `export { f as g } from` and `export * from`. The two projects are the
// repros of the 0.14.0 proof (Document/Test Runs/2026-12-26-Release-0.14.0/features, 01-refs and 02-refs-barrel).
type Files = Record<string, string>;

const PRICE: Files = {
  'src/price.ts': 'export function adPrice(n: number): number {\n  return n * 2;\n}\n',
  'src/index.ts': "export { adPrice as publicPrice } from './price';\n",
  'src/cart.ts': [
    "import { adPrice } from './price';",
    "import { adPrice as cost } from './price';",
    "import { publicPrice } from './index';",
    '',
    'export function total(): number {',
    '  const a = adPrice(1);',
    '  const b = cost(2);',
    '  const c = publicPrice(3);',
    '  const d = [4, 5].map(adPrice);',
    '  return a + b + c + d[0];',
    '}',
    '',
  ].join('\n'),
};

const BARREL: Files = {
  'src/lib.ts': [
    'export function fnA(n: number) { return n; }',
    'export function fnB(n: number) { return n; }',
    'export function fnC(n: number) { return n; }',
    'export const VAL = 3;',
    'export class Box { size = 1; }',
    '',
  ].join('\n'),
  'src/barrel.ts': "export { fnA, VAL, Box } from './lib';\nexport { fnB as renamedB } from './lib';\nexport * from './lib';\n",
  'src/use.ts': [
    "import { fnA, renamedB, fnC, VAL, Box } from './barrel';",
    "import * as ns from './lib';",
    'console.log(fnA(1), renamedB(2), fnC(3), ns.fnA(4), VAL, new Box().size);',
    '',
  ].join('\n'),
};

const show = (l: RefSite[]): string[] => l.map((s) => `${s.file}:${s.line}${s.column !== undefined ? `:${s.column}` : ''} ${s.kind}${s.caller ? ` ${s.caller}` : ''}`);

/** The type errors of the .ts files of `root` (strict, CommonJS), as `file(line): TSxxxx`. */
function typeErrors(root: string, files: Files): string[] {
  const program = ts.createProgram(Object.keys(files).map((f) => path.join(root, f)), { noEmit: true, strict: true, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS });
  return ts.getPreEmitDiagnostics(program).map((d) => `${d.file ? path.relative(root, d.file.fileName) : '?'}(${d.file ? d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1 : 0}): TS${d.code}`);
}

describe('refs and callers of a function through re-exports (b1383)', () => {
  const price = loadQueryContext(makeTree(tmpDir('c4mp-b1383-'), PRICE));
  const barrel = loadQueryContext(makeTree(tmpDir('c4mp-b1383-'), BARREL));

  it('export { f as g } from: the re-export, the import of g and the call of g are proven', () => {
    const r = refsOf(price, 'adPrice');
    expect(show(r.refs)).toEqual([
      'src/cart.ts:1:10 import', 'src/cart.ts:2:10 import', 'src/cart.ts:3:10 import',
      'src/cart.ts:6:13 call total', 'src/cart.ts:7:13 call total', 'src/cart.ts:8:13 call total', 'src/cart.ts:9:24 use',
      'src/index.ts:1:10 export', 'src/price.ts:1 definition',
    ]);
    expect(r.unproven).toEqual([]);
    const c = callersAndUses(price, 'adPrice');
    expect(c.callers.map((x) => `${x.file}#${x.name} ${x.sites!.map((s) => `${s.line}:${s.column}`).join(' ')}`)).toEqual(['src/cart.ts#total 6:13 7:13 8:13']);
    expect(c.unresolved).toBe(0);
  });

  it('export { f } from and export * from: the importers and their calls are proven, not "same name"', () => {
    expect(show(refsOf(barrel, 'fnA').refs)).toEqual(['src/barrel.ts:1:10 export', 'src/lib.ts:1 definition', 'src/use.ts:1:10 import', 'src/use.ts:3:13 call <module>', 'src/use.ts:3:45 call <module>']);
    expect(show(refsOf(barrel, 'fnB').refs)).toEqual(['src/barrel.ts:2:10 export', 'src/lib.ts:2 definition', 'src/use.ts:1:15 import', 'src/use.ts:3:21 call <module>']);
    expect(show(refsOf(barrel, 'fnC').refs)).toEqual(['src/lib.ts:3 definition', 'src/use.ts:1:25 import', 'src/use.ts:3:34 call <module>']);
    for (const fn of ['fnA', 'fnB', 'fnC']) expect(refsOf(barrel, fn).unproven).toEqual([]);
    const c = callersAndUses(barrel, 'fnA');
    expect(c.callers.map((x) => x.sites!.map((s) => `${x.file}:${s.line}:${s.column}`).join(' '))).toEqual(['src/use.ts:3:13 src/use.ts:3:45']);
    expect(formatCallers(c)).toMatch(/\nunresolved: 0/);
  });
});

describe('edit rename of a function through re-exports (b1383)', () => {
  const roots: string[] = [];
  afterAll(() => { for (const r of roots) fs.rmSync(r, { recursive: true, force: true }); });

  function scene(files: Files): { root: string; text: (rel: string) => string } {
    const { root, planDir } = makeRepo('c4mp-b1383-rename-', {});
    roots.push(root);
    for (const [rel, text] of Object.entries(files)) writeSource(root, planDir, rel, text);
    return { root, text: (rel) => fs.readFileSync(path.join(root, rel), 'utf8') };
  }
  const rename = (root: string, target: string, newName: string) => runCodeRename(root, { languages: ['typescript'] }, { target, newName }, { yes: true });

  it('export { f } from: the re-export and the importer follow; the project still compiles', () => {
    const s = scene(BARREL);
    expect(rename(s.root, 'src/lib.ts#fnA', 'fnA2')).toMatchObject({ ok: true, written: true });
    expect(s.text('src/barrel.ts').split('\n')[0]).toBe("export { fnA2, VAL, Box } from './lib';");
    expect(s.text('src/use.ts')).toBe(BARREL['src/use.ts'].replace('{ fnA,', '{ fnA2,').replace('(fnA(1)', '(fnA2(1)').replace('ns.fnA(4)', 'ns.fnA2(4)'));
    expect(typeErrors(s.root, BARREL)).toEqual([]);
  });

  it('export { f as g } from: the re-export renames f and keeps g; importers of g keep their text', () => {
    const s = scene(BARREL);
    expect(rename(s.root, 'src/lib.ts#fnB', 'fnB2')).toMatchObject({ ok: true, written: true });
    expect(s.text('src/barrel.ts').split('\n')[1]).toBe("export { fnB2 as renamedB } from './lib';");
    expect(s.text('src/use.ts')).toBe(BARREL['src/use.ts']);
    expect(typeErrors(s.root, BARREL)).toEqual([]);
  });

  it('export * from: the importer of the barrel follows; the project still compiles (was TS2724)', () => {
    const s = scene(BARREL);
    const r = rename(s.root, 'src/lib.ts#fnC', 'fnC2');
    expect(r).toMatchObject({ ok: true, written: true });
    expect(r.notes.join('\n')).not.toMatch(/not traced/);
    expect(s.text('src/use.ts').split('\n')[0]).toBe("import { fnA, renamedB, fnC2, VAL, Box } from './barrel';");
    expect(s.text('src/use.ts')).toContain('fnC2(3)');
    expect(typeErrors(s.root, BARREL)).toEqual([]);
  });

  it('an aliased re-export and aliased imports: only the texts that name the function change', () => {
    const s = scene(PRICE);
    expect(rename(s.root, 'src/price.ts#adPrice', 'basePrice')).toMatchObject({ ok: true, written: true });
    expect(s.text('src/index.ts')).toBe("export { basePrice as publicPrice } from './price';\n");
    expect(s.text('src/cart.ts')).toBe(PRICE['src/cart.ts'].replace(/adPrice/g, 'basePrice'));
    expect(typeErrors(s.root, PRICE)).toEqual([]);
  });

  it.each([
    ['export * as ns from', { 'src/a.ts': 'export function f() { return 1; }\n', 'src/all.ts': "export * as ns from './a';\n", 'src/b.ts': "import { ns } from './all';\nexport const x = ns.f();\n" }, /src\/all\.ts:1/],
    ['a re-export of a module it cannot resolve', { 'src/a.ts': 'export function f() { return 1; }\n', 'src/all.ts': "export { f } from '~/src/a';\n" }, /src\/all\.ts:1/],
  ])('%s: refused with the list of sites, nothing written', (_label, files: Files, where) => {
    const s = scene(files);
    const r = rename(s.root, 'src/a.ts#f', 'g');
    expect(r).toMatchObject({ ok: false, written: false });
    expect(r.error?.message).toMatch(/^f is re-exported \(/);
    expect(r.error?.message).toMatch(where);
    for (const [rel, text] of Object.entries(files)) expect(s.text(rel)).toBe(text);
  });
});
