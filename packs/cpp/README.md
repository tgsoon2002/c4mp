# @c4mp/lang-cpp

The C++ language pack for [c4mp](../../README.md): it teaches c4mp to read `.cpp`, `.cc`, `.cxx`, `.hpp`, `.hh`, `.hxx` and `.h`
files (`.h` is read as C++: the C++ grammar also parses C headers).

## What it reads

| c4mp feature | What the pack gives |
|---|---|
| Outline | functions, classes and structs (`class`) with the methods defined in the body (`Class.method`), out-of-class methods `Foo::bar` as `Foo.bar`, nested and member template classes under their plain name, enums (`type`); namespaces, templates, `extern "C"` and `#if` blocks are walked and add no prefix; only definitions with a body are listed |
| Macros | no preprocessor: a line holding only `X_BEGIN_NAMESPACE` / `X_END_NAMESPACE` is blanked before the parse; a file with parse errors is parsed again with likely macros blanked (export and attribute macros, macro-only lines, access macros, `FMT_ENABLE_IF(...)` as a template parameter, `extern template` lines, a leading comment tail, b573 / b1172) and the parse with the fewest errors is kept; every line and column stays |
| Error recovery | a class whose head and members a parse error left loose in an ERROR node, a class closed early by an error, `namespace x {` read as a function: the class and its members are still listed (b1172: fmt `basic_memory_buffer`, nlohmann `basic_json`) |
| Imports | `#include "a/b.h"` (spec `a/b.h`) and `#include <vector>` (spec `<vector>`), also inside `#if` blocks and namespaces; `#include MACRO` is skipped |
| Resolver | `"x.h"`: the including file's folder, then the include dirs; `<x.h>`: the include dirs only. Include dirs: the `-I`, `-isystem`, `-iquote`, `-idirafter` folders inside the repo of `compile_commands.json` (or `build/compile_commands.json`); without one, the repo root, `src/`, `include/` and the literal folders of `include_directories` / `target_include_directories` in the CMakeLists.txt files. Not found: `<x>` and a library path no repo folder names are external, anything else unresolved |
| Calls | `f()`, `ns::f()`, `::f()`, `using` names, `T::m()`, `x.m()` / `p->m()` of a typed variable, member or parameter, `this->m()` and `m()` of the enclosing class, constructors (`new T`, `T x(..)`, `T x{..}`: the element `T.T`), `delete p` (`T.~T`) (b594). A name of another file is answered by the resolver from the translation unit (the includes, transitively, and the `.cpp` of each header with the same stem), read with the pack's own parse and outline; `std::` and namespaces no repo file opens are external |
| Tests | gtest bodies `TEST(Suite, Name)`, `TEST_F`, `TEST_P`, `TYPED_TEST`, `TYPED_TEST_P`, named by their macro call |
| Test runner | none detected (the gtest binary is known only to the build); a config command gets `{name}` in gtest's filter form `Suite.Name` |
| Ignored | `cmake-build-*` folders |

Grammar: `tree-sitter-cpp` 0.23.4, built to WebAssembly (`grammars/cpp.wasm`, the core's own `Project/grammars/cpp.wasm` unchanged,
sha256 pinned in `c4mp-pack.json`; its licence is `grammars/LICENSE.tree-sitter-cpp`).

## Use it

```
c4mp outline src/order.cpp --repo . --lang typescript,path:Project/packs/cpp
```

or in `.c4mp/config.json`: `{ "languages": ["typescript", "path:Project/packs/cpp"] }`. Today c4mp still has C++ built in (removed by
LP-9); the pack is the same code, and a parity run leaves the built-in one out:
`C4MP_BUILTIN_LANGUAGES=typescript c4mp ... --lang path:Project/packs/cpp`.

## Folder

```
c4mp-pack.json      manifest (pack API 1, grammar sha256)
package.json        npm package @c4mp/lang-cpp (files: dist, grammars, c4mp-pack.json, LICENSE, README.md)
src/                TypeScript; kit.ts holds the only imports of c4mp (types, erased)
dist/               built by `npm run build` (git-ignored; `npm pack` runs it)
grammars/           cpp.wasm, SOURCE.txt (what it was built from) and the grammar's licence
test/               parity, pack-only, golden, grammar and package tests (run by Project's jest); fixtures/ccdb (compile_commands.json) and fixtures/odd (odd files)
```

The pack parses nothing itself: the macro retry gives c4mp the retry texts (`retryMacros` is a function, `src/macros.ts`) and c4mp's
grammar parse keeps the tree with the fewest errors. It reads files in one place: the resolver requires `fs` and `path` (it reads
`compile_commands.json` and `CMakeLists.txt`).

## Build, test, pack

From `Project/` (needs `npm run build` of c4mp once):

```
node scripts/build-pack.js packs/cpp            # src -> dist, checks manifest, grammar sha256, requires
npx tsc -p packs/cpp/tsconfig.json              # type check against the core types
npx jest packs/cpp                              # parity + pack-only + golden + grammar + package tests
( cd packs/cpp && npm pack )                    # the tarball
```

How to make a pack like this one: [`../TEMPLATE.md`](../TEMPLATE.md).
