import * as fs from 'fs';
import * as path from 'path';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { pythonHandler } from '../../../src/languages/python';
import { releaseTree } from '../../../src/languages/treesitter';
import { markTestCases } from '../../../src/languages/testCases';
import type { LanguageDescriptor } from '../../../src/languages/define';
import type { FileOutline } from '../../../src/types';

// LP-7 (b1060): the Python pack must give, for every Python file, what the built-in handler gives, byte for byte: the
// descriptor, the outline, the raw imports, each resolve result, the calls and the marked test cases. The test runner
// and the whole pipeline are compared in pack-only.test.ts (a run where the built-in python is not registered) and
// golden.test.ts. A change to one of the two copies without the other fails here.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const REPO = path.resolve(PROJECT, '..');
const FIXTURES = path.join(PROJECT, 'test', 'fixtures');

/** Folders that are a repo root for the resolver, with every .py file in them (repo-relative, `/`). */
function pythonRoots(): { root: string; files: string[] }[] {
  const walk = (root: string, dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(root, full);
    return e.name.endsWith('.py') ? [path.relative(root, full).split(path.sep).join('/')] : [];
  });
  const roots = [
    path.join(FIXTURES, 'pyshop'), path.join(FIXTURES, 'sample'), path.join(FIXTURES, 'sample-v2'),
    path.join(REPO, 'Document', 'Roadmap', 'Phase28', 'tools'), path.join(REPO, 'Showcase', 'shop'),
  ].filter((r) => fs.existsSync(r));   // the last two exist in the private repo only
  return roots.map((root) => ({ root, files: walk(root, root).sort() }));
}

/** Python that uses every construct the readers have a rule for (decorators, overloads, stubs, nesting, scoping, imports). */
const SYNTHETIC = `import os, sys as system
import a.b.c
import typing as t
from typing import overload
from . import sibling, other as o
from .. import up
from ..pkg.mod import thing as th, other
from pkg.sub import *
from a.b import (c,
                 d)

LIMIT = 3
NAME: str = "x"
a, b = 1, 2
X = Y = 1


@overload
def f(x: int) -> int: ...
@overload
def f(x: str) -> str: ...
def f(x):
    """doc"""
    def inner(y, *args, **kw):
        z = lambda q: q + y
        return [w for w in args if w], {k: v for k, v in kw.items()}, (u for u in args), z
    import json
    from collections import OrderedDict as OD
    return inner(x), json.dumps(x), OD(), os.path.join('a')


def stub(): pass
def stub2(): ...
def stub3():
    # TODO: later
    pass
def stub4():
    raise NotImplementedError
def stub5():
    return
def stub6():
    return None
def stub7():
    """only a docstring"""


@decorator(1)
class Shape(Base, metaclass=Meta):
    count = 0

    def __init__(self, n):
        self.n = n
        self.helper = Helper(n)

    @property
    def area(self):
        return self.n * self.scale()

    @staticmethod
    def make(n):
        return Shape(n)

    @classmethod
    def build(cls, n):
        return cls.make(n)

    @overload
    def m(self, a: int) -> int: ...
    def m(self, a):
        total = 0
        for i in range(a):
            total += len(str(i))
        with open("f") as fh, other() as (p, q):
            data = fh.read()
        try:
            pass
        except (ValueError, KeyError) as err:
            print(err)
        global GLOBAL_X
        if (n := len(data)) > 1:
            self.helper.run(n)
        return super().m(a)

    class Inner:
        def deep(self):
            return 1


class TestOrders:
    def test_total(self):
        assert Shape(1).area == 1

    def helper(self):
        pass


def test_top():
    g = Shape(2)
    g.m(1)
    th(1)
    system.exit(0)
    sibling.go()
    obj[0]()
    f()()


async def runner(items):
    async for it in items:
        await it.go()
    return [x async for x in items]
`;

type Shaped = unknown;
const kindOf = (v: unknown): string => Object.prototype.toString.call(v).slice(8, -1);
/** A descriptor as comparable text: regexes as their source and flags, functions as a marker. */
function shape(d: LanguageDescriptor, sampleNames: string[]): Shaped {
  const text = JSON.stringify(d, (_k, v) => (kindOf(v) === 'RegExp' ? String(v) : typeof v === 'function' ? 'fn' : v), 2);
  const nameFn = d.testRunner?.name;
  return { text, names: nameFn ? sampleNames.map((n) => nameFn(n)) : null };
}

function loadPack(): LanguageDescriptor {
  const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
  if ('problems' in res) throw new Error(res.problems.join('\n'));
  expect(res.descriptors).toHaveLength(1);
  return res.descriptors[0];
}

describe('the descriptor of the pack equals the built-in one', () => {
  it('every field, regexes and runner names included; only `pack` differs', () => {
    const pack = loadPack();
    expect(pack.pack).toBe('@c4mp/lang-python@0.1.0');
    expect(pythonHandler.pack).toBeUndefined();
    const { pack: _tag, ...rest } = pack;
    const names = ['TestOrders.test_total', 'a.b.c', 'plain', 'x (2)'];
    expect(shape(rest as LanguageDescriptor, names)).toEqual(shape(pythonHandler, names));
    expect(Object.keys(rest).sort()).toEqual(Object.keys(pythonHandler).sort());
    // the hooks the built-in has, the pack has (a function-valued field is the same name, not the same function)
    for (const key of Object.keys(pythonHandler) as (keyof LanguageDescriptor)[]) {
      expect(typeof pack[key]).toBe(typeof pythonHandler[key]);
    }
  });
});

describe('every Python file: outline, imports, resolve, calls, test cases', () => {
  const pack = loadPack();
  const roots = pythonRoots();
  const inputs: { name: string; root: string; file: string; code: string; files: string[] }[] = [];
  for (const r of roots) {
    for (const f of r.files) inputs.push({ name: `${path.basename(r.root)}/${f}`, root: r.root, file: f, code: fs.readFileSync(path.join(r.root, f), 'utf8'), files: r.files });
  }
  inputs.push({ name: 'synthetic', root: roots[0].root, file: 'synthetic.py', code: SYNTHETIC, files: roots[0].files });
  inputs.push({ name: 'synthetic with CRLF and a tab', root: roots[0].root, file: 'crlf.py', code: SYNTHETIC.replace(/\n/g, '\r\n').replace('    pass', '\tpass'), files: roots[0].files });
  inputs.push({ name: 'syntax error', root: roots[0].root, file: 'broken.py', code: 'def f(:\n    x = [1,\nclass K\n', files: roots[0].files });
  inputs.push({ name: 'empty', root: roots[0].root, file: 'empty.py', code: '', files: roots[0].files });

  it('has the files of the fixtures and the repo', () => {
    expect(inputs.length).toBeGreaterThanOrEqual(14);
    expect(inputs.map((i) => i.name)).toEqual(expect.arrayContaining(['pyshop/shop/services/orders.py', 'synthetic']));
  });

  const run = (d: LanguageDescriptor, i: (typeof inputs)[number]) => {
    const tree = d.parse(i.code, i.file);
    try {
      const outline = d.outline(tree, i.file, i.code);
      const imports = d.imports(tree);
      const calls = d.calls!(tree, outline);
      const cases: FileOutline = JSON.parse(JSON.stringify(outline));
      const marked = markTestCases(cases, i.code, d.testCases!);
      const resolve = d.createResolver(i.root, i.files);
      const specs = [...new Set([...imports.map((x) => x.spec), '.', '..', '.x', '..m', 'shop.models', 'os', 'a.b.c', 'shop'])];
      const resolved = specs.map((spec) => [spec, resolve(i.file, spec)]);
      return JSON.stringify({ outline, imports, calls, marked, cases: cases.elements.map((e) => `${e.kind} ${e.name}`), resolved }, null, 1);
    } finally {
      releaseTree(tree);
    }
  };

  it.each(inputs.map((i) => [i.name, i] as const))('%s', (_name, i) => {
    const a = run(pythonHandler, i);
    expect(run(pack, i)).toBe(a);
    expect(a.length).toBeGreaterThan(20);
  });

  it('the synthetic file reads as much as it should (the comparison is not empty)', () => {
    const i = inputs.find((x) => x.name === 'synthetic')!;
    const out = JSON.parse(run(pack, i));
    const names = out.outline.elements.map((e: { name: string }) => e.name);
    expect(names).toEqual(expect.arrayContaining(['f', 'Shape', 'Shape.area', 'Shape.make', 'TestOrders.test_total', 'test_top', 'runner']));
    expect(out.outline.elements.some((e: { stub?: string }) => e.stub !== undefined)).toBe(true);
    expect(out.imports.length).toBeGreaterThan(8);
    expect(out.calls.calls.length).toBeGreaterThan(10);
    expect(out.marked).toBeGreaterThan(0);
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'unresolved')).toBe(true);
  });
});
