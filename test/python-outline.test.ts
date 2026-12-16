import * as fs from 'fs';
import * as path from 'path';
import { extractPythonOutline } from '../src/languages/python/outline';
import { pythonHandler } from '../src/languages/python';

const parsePython = (code: string) => pythonHandler.parse(code, '');

const fixtureDir = path.join(__dirname, 'fixtures/pyshop');

describe('extractPythonOutline', () => {
  it('extracts top-level functions from shop/__init__.py', () => {
    const file = path.join(fixtureDir, 'shop/__init__.py');
    const code = fs.readFileSync(file, 'utf-8');
    const tree = parsePython(code);
    const outline = extractPythonOutline(tree, 'shop/__init__.py', code);

    expect(outline.elements.length).toBe(1);
    expect(outline.elements[0]).toEqual({
      name: 'create_app',
      kind: 'function',
      startLine: 5,
      endLine: 8,
      lineCount: 4,
    });
  });

  it('extracts decorated class with method from shop/models/order.py', () => {
    const file = path.join(fixtureDir, 'shop/models/order.py');
    const code = fs.readFileSync(file, 'utf-8');
    const tree = parsePython(code);
    const outline = extractPythonOutline(tree, 'shop/models/order.py', code);

    // Should have: Order class, Order.is_free method
    expect(outline.elements.length).toBe(2);

    // Check Order class (decorated, so starts at @dataclass)
    expect(outline.elements[0]).toEqual({
      name: 'Order',
      kind: 'class',
      startLine: 4,
      endLine: 10,
      lineCount: 7,
    });

    // Check Order.is_free method
    expect(outline.elements[1]).toEqual({
      name: 'Order.is_free',
      kind: 'method',
      startLine: 9,
      endLine: 10,
      lineCount: 2,
    });
  });

  it('extracts class with methods including stubs from shop/services/orders.py', () => {
    const file = path.join(fixtureDir, 'shop/services/orders.py');
    const code = fs.readFileSync(file, 'utf-8');
    const tree = parsePython(code);
    const outline = extractPythonOutline(tree, 'shop/services/orders.py', code);

    // Should have: OrderService class, OrderService.__init__, OrderService.create, OrderService.refund, list_orders function
    expect(outline.elements.length).toBe(5);

    // Check OrderService class
    expect(outline.elements[0]).toEqual({
      name: 'OrderService',
      kind: 'class',
      startLine: 5,
      endLine: 13,
      lineCount: 9,
    });

    // Check OrderService.__init__ (should NOT have a stub)
    expect(outline.elements[1]).toEqual({
      name: 'OrderService.__init__',
      kind: 'method',
      startLine: 6,
      endLine: 7,
      lineCount: 2,
    });
    expect(outline.elements[1].stub).toBeUndefined();

    // Check OrderService.create
    expect(outline.elements[2]).toEqual({
      name: 'OrderService.create',
      kind: 'method',
      startLine: 9,
      endLine: 10,
      lineCount: 2,
    });
    expect(outline.elements[2].stub).toBeUndefined();

    // Check OrderService.refund (should have stub: throws)
    expect(outline.elements[3]).toEqual({
      name: 'OrderService.refund',
      kind: 'method',
      startLine: 12,
      endLine: 13,
      lineCount: 2,
      stub: 'throws',
    });

    // Check list_orders function (should have stub: empty)
    expect(outline.elements[4]).toEqual({
      name: 'list_orders',
      kind: 'function',
      startLine: 16,
      endLine: 18,
      lineCount: 3,
      stub: 'empty',
    });
  });

  it('extracts function from shop/services/pricing.py', () => {
    const file = path.join(fixtureDir, 'shop/services/pricing.py');
    const code = fs.readFileSync(file, 'utf-8');
    const tree = parsePython(code);
    const outline = extractPythonOutline(tree, 'shop/services/pricing.py', code);

    // Should have: apply_discount function (no stub because it has a return statement)
    expect(outline.elements.length).toBe(1);
    expect(outline.elements[0]).toEqual({
      name: 'apply_discount',
      kind: 'function',
      startLine: 1,
      endLine: 3,
      lineCount: 3,
    });
    expect(outline.elements[0].stub).toBeUndefined();
  });

  it('handles function with only docstring and TODO comment as todo stub', () => {
    const code = `def function_with_todo():
    # TODO: implement this
    ...
`;
    const tree = parsePython(code);
    const outline = extractPythonOutline(tree, 'test.py', code);

    expect(outline.elements.length).toBe(1);
    expect(outline.elements[0]).toEqual({
      name: 'function_with_todo',
      kind: 'function',
      startLine: 1,
      endLine: 3,
      lineCount: 3,
      stub: 'todo',
    });
  });

  it('handles return None as returns-nothing stub', () => {
    const code = `def func():
    return None
`;
    const tree = parsePython(code);
    const outline = extractPythonOutline(tree, 'test.py', code);

    expect(outline.elements.length).toBe(1);
    expect(outline.elements[0]).toEqual({
      name: 'func',
      kind: 'function',
      startLine: 1,
      endLine: 2,
      lineCount: 2,
      stub: 'returns-nothing',
    });
  });

  it('handles return without value as returns-nothing stub', () => {
    const code = `def func():
    return
`;
    const tree = parsePython(code);
    const outline = extractPythonOutline(tree, 'test.py', code);

    expect(outline.elements.length).toBe(1);
    expect(outline.elements[0].stub).toBe('returns-nothing');
  });

  it('sorts elements by startLine then name', () => {
    const code = `def b():
    pass

def a():
    pass

class Z:
    def z():
        pass
    def a():
        pass
`;
    const tree = parsePython(code);
    const outline = extractPythonOutline(tree, 'test.py', code);

    // Elements should be sorted by startLine, then name
    expect(outline.elements[0].name).toBe('b');
    expect(outline.elements[1].name).toBe('a');
    expect(outline.elements[2].name).toBe('Z');
    // Z's methods are sorted by startLine (z comes before a because z is on line 8, a on line 9)
    expect(outline.elements[3].name).toBe('Z.z');
    expect(outline.elements[4].name).toBe('Z.a');
  });

  it('does not list nested functions', () => {
    const code = `def outer():
    def inner():
        pass
    pass
`;
    const tree = parsePython(code);
    const outline = extractPythonOutline(tree, 'test.py', code);

    // Should only have 'outer', not 'inner'
    expect(outline.elements.length).toBe(1);
    expect(outline.elements[0].name).toBe('outer');
  });

  it('handles empty file', () => {
    const code = '';
    const tree = parsePython(code);
    const outline = extractPythonOutline(tree, 'empty.py', code);

    expect(outline.elements.length).toBe(0);
    expect(outline.lineCount).toBe(0);
  });

  it('drops typing.overload stubs so the implementation keeps the plain name (like TS overload signatures)', () => {
    const code = `import typing
@overload
def f(a: int) -> int: ...
@typing.overload
def f(a: str) -> str: ...
def f(a):
    return a
class C:
    @overload
    @staticmethod
    def m(a: int) -> int: ...
    @staticmethod
    def m(a):
        return a
`;
    const outline = extractPythonOutline(parsePython(code), 'test.py', code);
    expect(outline.elements.map((e) => [e.name, e.startLine])).toEqual([
      ['f', 6], ['C', 8], ['C.m', 12],
    ]);
  });

  it('tracks parseError', () => {
    const code = 'def broken(:\n  pass';
    const tree = parsePython(code);
    const outline = extractPythonOutline(tree, 'broken.py', code);

    expect(outline.parseError).toBe(true);
  });
});

describe('nested functions (b782)', () => {
  const NESTED_PY = [
    'def outer():',
    '    def inner():',
    '        def deep():',
    '            pass',
    '        return deep',
    '    @wraps(outer)',
    '    def decorated():',
    '        return 1',
    '    class Local:',
    '        def m(self):',
    '            pass',
    '    return inner',
    '',
    'class Shop:',
    '    def total(self):',
    '        def add(x):',
    '            raise NotImplementedError',
    '        return add',
    '',
  ].join('\n');
  const outline = extractPythonOutline(pythonHandler.parse(NESTED_PY, 'shop/n.py'), 'shop/n.py', NESTED_PY);

  it('leaves elements unchanged (b579 adds the class inside a body, outer.Local)', () => {
    expect(outline.elements.map((e) => [e.name, e.kind, e.startLine, e.endLine])).toEqual([
      ['outer', 'function', 1, 12], ['outer.Local', 'class', 9, 11], ['outer.Local.m', 'method', 10, 11],
      ['Shop', 'class', 14, 18], ['Shop.total', 'method', 15, 18],
    ]);
  });

  it('lists defs inside function bodies as parent.name, skipping classes in a body', () => {
    expect(outline.nested!.map((n) => [n.name, n.parent, n.startLine, n.endLine, n.stub ?? null])).toEqual([
      ['outer.inner', 'outer', 2, 5, null], ['outer.inner.deep', 'outer.inner', 3, 4, 'empty'],
      ['outer.decorated', 'outer', 6, 8, null], ['Shop.total.add', 'Shop.total', 16, 17, 'throws'],
    ]);
    expect(outline.nested!.some((n) => n.name.includes('Local') || n.name.endsWith('.m'))).toBe(false);
  });
});

describe('nested classes, local classes and lambdas (b579)', () => {
  const CODE = [
    'import asyncio',                             // 1
    '@deco',                                      // 2
    'class Outer:',                               // 3
    '    attr = lambda self: 1',                  // 4
    '    plain = 1',                              // 5
    '    class Inner:',                           // 6
    '        def method(self): pass',             // 7
    '        @dataclass',                         // 8
    '        class Deep:',                        // 9
    '            key = lambda x: x',              // 10
    '    def m(self):',                           // 11
    '        class InMethod:',                    // 12
    '            def go(self): return 1',         // 13
    '        return InMethod',                    // 14
    'def factory(base):',                         // 15
    '    def helper():',                          // 16
    '        class Deeper:',                      // 17
    '            pass',                           // 18
    '        return Deeper',                      // 19
    '    if base:',                               // 20
    '        class Manager(base):',               // 21
    '            def add(self, *objs):',          // 22
    '                pass',                       // 23
    '    sq = lambda x: x * x',                   // 24
    '    return Manager',                         // 25
    'double = lambda x: 2 * x',                   // 26
    'N = 3',                                      // 27
    '',
  ].join('\n');
  const outline = extractPythonOutline(pythonHandler.parse(CODE, 'm.py'), 'm.py', CODE);

  it('lists nested classes as Outer.Inner, lambda attributes as methods, plain attributes not at all', () => {
    expect(outline.elements.map((e) => [e.name, e.kind, e.startLine, e.endLine])).toEqual([
      ['Outer', 'class', 2, 14], ['Outer.attr', 'method', 4, 4], ['Outer.Inner', 'class', 6, 10],
      ['Outer.Inner.method', 'method', 7, 7], ['Outer.Inner.Deep', 'class', 8, 10], ['Outer.Inner.Deep.key', 'method', 10, 10],
      ['Outer.m', 'method', 11, 14], ['Outer.m.InMethod', 'class', 12, 13], ['Outer.m.InMethod.go', 'method', 13, 13],
      ['factory', 'function', 15, 25], ['factory.helper.Deeper', 'class', 17, 18], ['factory.Manager', 'class', 21, 23],
      ['factory.Manager.add', 'method', 22, 23], ['double', 'function', 26, 26],
    ]);
    expect(outline.elements.find((e) => e.name === 'Outer.Inner.method')!.stub).toBe('empty');
    expect(outline.elements.some((e) => e.name.endsWith('plain'))).toBe(false);
  });

  it('lists a lambda assigned in a body as a nested function; a module-level lambda is no longer a value', () => {
    expect(outline.nested!.map((n) => [n.name, n.parent, n.startLine, n.endLine, n.stub ?? null])).toEqual([
      ['factory.helper', 'factory', 16, 19, null], ['factory.sq', 'factory', 24, 24, null],
    ]);
    expect(outline.values!.map((v) => v.name)).toEqual(['N']);
  });
});

describe('module-level values (b681)', () => {
  const outlineOf = (code: string) => extractPythonOutline(pythonHandler.parse(code, 'm.py'), 'm.py', code);
  const rows = (code: string) => (outlineOf(code).values ?? []).map((v) => [v.name, v.kind, v.startLine, v.endLine]);

  it('lists X = 1, typed X: int = 2, multi-line list/dict assignments with their statement lines', () => {
    const code = ['A = 1', 'B: int = 2', 'C = [', '    1,', ']', 'D = {', "    'k': 1,", '}', 'E = F = 3', ''].join('\n');
    expect(rows(code)).toEqual([
      ['A', 'value', 1, 1], ['B', 'value', 2, 2], ['C', 'value', 3, 5], ['D', 'value', 6, 8], ['E', 'value', 9, 9],
    ]);
    expect(outlineOf(code).elements).toEqual([]);
  });

  it('skips tuple targets, attribute targets, annotation without value, augmented assignment, assignments inside def/class/if', () => {
    const code = [
      'a, b = 1, 2', 'obj.x = 1', 'X: int', 'N = 0', 'N += 1', 'def f():', '    inner = 1', 'class K:', '    attr = 1',
      'if True:', '    cond = 1', '',
    ].join('\n');
    expect(rows(code)).toEqual([['N', 'value', 4, 4]]);
  });

  it('a value named like a function gets #2 (foo = deco(foo))', () => {
    const code = ['def foo():', '    pass', 'foo = deco(foo)', ''].join('\n');
    const outline = outlineOf(code);
    expect(outline.elements.map((e) => e.name)).toEqual(['foo']);
    expect(rows(code)).toEqual([['foo#2', 'value', 3, 3]]);
  });
});
