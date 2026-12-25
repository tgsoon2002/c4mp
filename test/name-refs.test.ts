import { pythonHandler } from '../src/languages/python';
import { cppHandler } from '../src/languages/cpp';
import { typescriptHandler } from '../src/languages/typescript';
import type { FileCalls, LanguageHandler, NameRef } from '../src/types';

// b1297: FileCalls.nameRefs, the places a file's own values, classes and types and its imported names are written.

function callsOf(handler: LanguageHandler, file: string, lines: string[]): FileCalls {
  const code = lines.join('\n');
  const tree = handler.parse(code, file);
  return handler.calls!(tree, handler.outline(tree, file, code));
}

/** The refs as `line:column name at` plus the set fields; every position must hold the name. */
function refs(handler: LanguageHandler, file: string, lines: string[]): string[] {
  return callsOf(handler, file, lines).nameRefs!.map((r: NameRef) => {
    expect(lines[r.line - 1].slice(r.column - 1, r.column - 1 + r.name.length)).toBe(r.name);
    const extra = [r.from && `from ${r.from}`, r.imported && `imported ${r.imported}`, r.as && `as ${r.as}`, r.shorthand && 'shorthand'];
    return [`${r.line}:${r.column}`, r.name, r.at, ...extra.filter(Boolean)].join(' ');
  });
}
const ts = (...lines: string[]): string[] => refs(typescriptHandler, 'a.ts', lines);
const tsx = (...lines: string[]): string[] => refs(typescriptHandler, 'a.tsx', lines);
const py = (...lines: string[]): string[] => refs(pythonHandler, 'a.py', lines);

describe('TypeScript nameRefs', () => {
  it('lists value positions of own values and classes, calls and new included', () => {
    expect(ts('const LIMIT = 3;', 'class Box {}', 'f(LIMIT);', 'new Box();', 'LIMIT.toFixed();', 'Box.of(1);', 'let a = { LIMIT, k: LIMIT };', 'o.LIMIT;'))
      .toEqual(['1:7 LIMIT declaration', '2:7 Box declaration', '3:3 LIMIT value', '4:5 Box value', '5:1 LIMIT value', '6:1 Box value',
        '7:5 a declaration', '7:11 LIMIT value shorthand', '7:21 LIMIT value']);
  });

  it('lists type positions of own types, classes and enums', () => {
    expect(ts('interface Slot { x: number }', 'enum Color { Red }', 'class Base<T> {}', 'function f(a: Slot): Promise<Slot[]> { return a as Slot; }',
      'class B extends Base<Slot> implements Slot {}', 'interface C extends Slot {}', 'type D = typeof Color | Color.Red;'))
      .toEqual(['1:11 Slot declaration', '2:6 Color declaration', '3:7 Base declaration', '4:15 Slot type', '4:30 Slot type', '4:52 Slot type',
        '5:7 B declaration', '5:17 Base value', '5:22 Slot type', '5:39 Slot type', '6:11 C declaration', '6:21 Slot type',
        '7:6 D declaration', '7:17 Color typeof', '7:25 Color type']);
  });

  it('says where an imported name comes from and when the text is an alias', () => {
    expect(ts("import Def, { X, Y as Z } from './m';", "import type { T } from './t';", "import * as ns from './n';",
      'X(Def);', 'new Z();', 'let v: T;', 'ns.K;', 'let w: ns.I;', 'ns', '  .K();', 'f(ns);', 'type Q = typeof ns.K;'))
      .toEqual(['4:1 X value from ./m', '4:3 Def value from ./m imported default', '5:5 Z value from ./m imported Y', '6:5 v declaration', '6:8 T type from ./t',
        '7:4 K value from ./n', '8:5 w declaration', '8:11 I type from ./n', '10:4 K value from ./n', '11:3 ns value from ./n imported *',
        '12:6 Q declaration', '12:20 K typeof from ./n']);
  });

  it('lists exports: plain, renamed, default and from another module', () => {
    expect(ts("import { I } from './i';", 'const A = 1, B = 2;', 'export { A, B as C, I };', 'export default A;', "export { A as E, F } from './o';", "export * from './p';"))
      .toEqual(['2:7 A declaration', '2:14 B declaration', '3:10 A export', '3:13 B export as C', '3:21 I export from ./i', '4:16 A export as default',
        '5:10 A export from ./o as E', '5:18 F export from ./o']);
    expect(ts('export default class K {}')).toEqual(['1:22 K declaration as default']);
  });

  it('leaves out names hidden by a local variable, parameter, pattern, catch or loop', () => {
    expect(ts('const X = 1;', 'function a(X: number) { return X; }', 'const b = (X) => X;', 'function c({ X }) { X; }', 'function d() { const [X] = y; X; }',
      'try {} catch (X) { X; }', 'for (const X of y) X;', 'function e() { if (y) { var X = 2; } X; }', '{ let X = 3; X; }', 'X;').filter((r) => r.includes(' X ')))
      .toEqual(['1:7 X declaration', '10:1 X value']);
  });

  it('keeps types and values apart, and leaves out type parameters', () => {
    expect(ts('interface X {}', 'function a(X: X) { X; }', 'function b<X>(p: X): X {}', 'type M = { [X in keyof Y]: X };', 'type I = Y extends infer X ? X : 0;',
      'interface G<X> { x: X }', 'let z: X;').filter((r) => r.includes(' X ')))
      .toEqual(['1:11 X declaration', '2:15 X type', '7:8 X type']);
  });

  it('marks a destructuring assignment and lists a parameter default', () => {
    expect(ts('let X = 1;', '({ X } = o);', 'function f(a = X) {}')).toEqual(['1:5 X declaration', '2:4 X value shorthand', '3:16 X value']);
  });

  it('lists JSX tags, not HTML elements of the same name', () => {
    expect(tsx("import * as ui from './ui';", 'const Card = make(), div = 1;', 'const a = <Card><div/><ui.Box/></Card>;').filter((r) => r.startsWith('3:')))
      .toEqual(['3:7 a declaration', '3:12 Card value', '3:27 Box value from ./ui', '3:34 Card value']);
  });

  it('lists both declarations of a merged interface, and a class inside a file-level wrapper', () => {
    expect(ts('interface X {}', 'interface X { a: 1 }')).toEqual(['1:11 X declaration', '2:11 X declaration']);
    expect(refs(typescriptHandler, 'a.js', ['(function () {', '  class K {}', '  new K();', '})();'])).toEqual(['2:9 K declaration', '3:7 K value']);
  });

  it('a require binding carries its module', () => {
    expect(refs(typescriptHandler, 'a.js', ["const { X, Y: y } = require('./m');", "const m = require('./n');", 'X; y; m.Z;']).filter((r) => r.startsWith('3:')))
      .toEqual(['3:1 X value from ./m', '3:4 y value from ./m imported Y', '3:9 Z value from ./n']);
  });
});

describe('Python nameRefs', () => {
  it('lists value and type positions of own values and classes', () => {
    expect(py('LIMIT = 3', 'class Box:', '    pass', 'class Sub(Box):', '    pass', 'def f(a: Box = LIMIT) -> list[Box]:', '    return Box(LIMIT, LIMIT=1)', 'LIMIT += 1', 'b: "Box | None" = o.Box'))
      .toEqual(['1:1 LIMIT declaration', '2:7 Box declaration', '4:7 Sub declaration', '4:11 Box value', '6:10 Box type', '6:16 LIMIT value', '6:31 Box type',
        '7:12 Box value', '7:16 LIMIT value', '8:1 LIMIT declaration', '9:1 b declaration', '9:5 Box type']);
  });

  it('says where an imported name comes from', () => {
    expect(py('import m', 'import a.b', 'import a.c as c', 'from p import X, Y as Z', 'm.K', 'a.b.K()', 'c.K', 'X(Z)', 'v: m.T = 1', 'f(m)'))
      .toEqual(['5:3 K value from m', '6:5 K value from a.b', '7:3 K value from a.c', '8:1 X value from p', '8:3 Z value from p imported Y',
        '9:1 v declaration', '9:6 T type from m', '10:3 m value from m imported *']);
  });

  it('follows imports below the top level', () => {
    expect(py('if TYPE_CHECKING:', '    from t import T', 'def f(a: "T"):', '    from p import X as Y', '    return Y', 'Y'))
      .toEqual(['2:19 T import from t', '3:11 T type from t', '4:19 X import from p as Y', '5:12 Y value from p imported X']);
  });

  it('leaves out local names and follows global', () => {
    expect(py('X = 1', 'def a(X):', '    return X', 'def b():', '    X = 2', '    return X', 'def c():', '    global X', '    X = 3', 'def d(X=X):', '    return X',
      'e = [X for X in y]', 'f = lambda X: X', 'def g[X](p: X): pass', 'X').filter((r) => r.includes(' X ')))
      .toEqual(['1:1 X declaration', '8:12 X value', '9:5 X value', '10:9 X value', '15:1 X value']);
  });

  it('reads a class attribute in the class body only', () => {
    expect(py('X = 1', 'class A:', '    X = X', '    z = X', '    def m(self):', '        return X').filter((r) => r.includes(' X ')))
      .toEqual(['1:1 X declaration', '3:9 X value', '6:16 X value']);
  });

  it('does not read Literal strings as names', () => {
    expect(py('class K: pass', 'def f(a: Literal["K"]): pass')).toEqual(['1:7 K declaration']);
  });
});

describe('nameRefs of a language', () => {
  it('is [] when nothing is written and absent when the language does not record it', () => {
    expect(callsOf(typescriptHandler, 'a.ts', ['f();']).nameRefs).toEqual([]);
    expect(callsOf(pythonHandler, 'a.py', ['f()']).nameRefs).toEqual([]);
    expect(callsOf(cppHandler, 'a.cpp', ['class A {};', 'A a;'])).not.toHaveProperty('nameRefs');
  });
});
