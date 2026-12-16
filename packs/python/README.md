# @c4mp/lang-python

The Python language pack for [c4mp](../../README.md): it teaches c4mp to read `.py` files.

## What it reads

| c4mp feature | What the pack gives |
|---|---|
| Outline | functions, classes, methods (`Class.method`), decorated definitions, `@overload` stubs left out, stub kinds (`empty`, `todo`, `throws`, `returns-nothing`), nested functions, nested classes (`Outer.Inner`), classes inside a function (`factory.Local`), `f = lambda ...` as a function (in a class body a method), top-level `NAME = value` |
| Imports | `import a.b`, `import m as x`, `from m import f`, `from . import x` (written `.x`), `from ..m import y` |
| Resolver | relative and absolute imports against the repo's `.py` files; a name defined in a package's `__init__.py`; everything else is external, package = first segment |
| Calls | `f()`, `m.f()`, `self.m()`, `C.m()`, `x.m()` after `x = C()`, builtins, import bindings, value uses; Python's function/lambda/comprehension scoping |
| Tests | `test*` functions and `test*` methods of test classes (`TestOrders.test_total`), test files `**/test_*.py` |
| Test runner | pytest (`pytest.ini`, `conftest.py`, `pyproject.toml`, `setup.cfg`, `tox.ini`, `requirements*.txt`), node id `file::Class::test` |
| Rename | identifier rule, Python keywords, dunder methods refused, test cases named by definition |
| Comments | `//` and `#` line comments for plan reading |

Grammar: `tree-sitter-python` 0.21.0 built to WebAssembly (`grammars/python.wasm`, sha256 pinned in `c4mp-pack.json`; its
licence is `grammars/LICENSE.tree-sitter-python`).

## Use it

```
c4mp outline shop/models/order.py --repo . --lang typescript,path:Project/packs/python
```

or in `.c4mp/config.json`: `{ "languages": ["typescript", "path:Project/packs/python"] }`. Today c4mp still has Python built in
(removed by LP-9); the pack is the same code, and a parity run leaves the built-in one out:
`C4MP_BUILTIN_LANGUAGES=typescript c4mp ... --lang path:Project/packs/python`.

## Folder

```
c4mp-pack.json      manifest (pack API 1, grammar sha256)
package.json        npm package @c4mp/lang-python (files: dist, grammars, c4mp-pack.json, LICENSE, README.md)
src/                TypeScript; kit.ts holds the only imports of c4mp (types, erased)
dist/               built by `npm run build` (git-ignored; `npm pack` runs it)
grammars/           python.wasm, SOURCE.txt (what it was built from) and the grammar's licence
test/               parity, pack-only, golden and package tests (run by Project's jest)
```

## Build, test, pack

From `Project/` (needs `npm run build` of c4mp once):

```
node scripts/build-pack.js packs/python           # src -> dist, checks manifest, grammar sha256, requires
npx tsc -p packs/python/tsconfig.json             # type check against the core types
npx jest packs/python                             # parity + pack-only + golden + package tests
( cd packs/python && npm pack )                   # the tarball
```

How to make a pack like this one: [`../TEMPLATE.md`](../TEMPLATE.md).
