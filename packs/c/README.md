# @c4mp/lang-c

The C language pack for [c4mp](../../README.md): it teaches c4mp to read `.c` and `.h` files with the real C grammar
(tree-sitter-c 0.24.1). C is not built into the core: this pack is its only home (the golden `test/golden/cshop.json` is the
reviewed first output, there is no built-in handler to compare with).

## What it reads

| c4mp feature | What the pack gives |
|---|---|
| Outline | `function_definition` -> function (also `static`, `inline`, K&R, attributes, pointer results, `int (*getfn(void))(int)`); `struct` / `union` / `enum` with a name and a body -> type (nested ones flat, under their plain name); `typedef struct tag {..} alias;` and `typedef struct {..} alias;` -> one type named `alias`; a function-like `#define f(x)` -> function; top-level variable definitions (`dictType setType = {..};`) -> the `values` side list, never a map box. Nothing for prototypes, `extern` declarations, forward `struct x;`, `typedef int x;`, function pointer typedefs, `#define N 10` |
| Macros | no preprocessor: a file with parse errors is parsed again with the `#ifdef __cplusplus` branches dropped (what a C preprocessor does), with its unbalanced `#if` branches folded to the first one, and with likely macros blanked (`EXPORT_API static ..`, `static void NO_SANITIZE("x") f(void)`, macro-only lines); the parse with the fewest errors is kept; every line and column stays |
| Imports | `#include "a/b.h"` (spec `a/b.h`) and `#include <stdio.h>` (spec `<stdio.h>`), also inside `#if` blocks; `#include MACRO` is skipped |
| Resolver | the C-family include resolver: `"x.h"`: the including file's folder, then the include dirs; `<x.h>`: the include dirs only. Include dirs: the `-I` folders of `compile_commands.json`, else the repo root, `src/`, `include/` and the folders of CMake `include_directories`. A quoted header no include dir finds resolves to the one repo file that ends with `/<header>`; two or more stay unresolved. `<x>` and library paths no repo folder names are external |
| Calls | `f(x)` to the one definition the compiler and linker would find (`symbols.ts`): a definition in the file or in the files it includes (`static` ones too); else the one `.c` that defines the name (not `static`) and includes a header that declares it, so two vendored copies of one library stay apart; two candidates are unresolved. Names of the C library no file defines are external. A parameter or local that names a function pointer, `s->cb(x)`, `(*fp)(x)`, `fns[i](x)`: no callee (unresolved). ALL_CAPS macro calls, `sizeof`, `offsetof`, `va_*`, `assert`: not calls. A lower-case function-like macro is an element, reached like a function |
| Manifests | `Makefile` -> `C (Make)`, `meson.build` -> `C (Meson)` (a container per folder with one; `CMakeLists.txt` counts in the core already) |
| Rename | ASCII identifier rule, the C11 and C23 keywords |
| Tests, runner | none: C tests are built and run by the build (make, CMake) |

## The `.h` rule

`.h` is listed by both `c` and `cpp`. C yields it (`yieldExtensions: ['.h']`): with `c` alone `.h` is read as C; with `c` and
`cpp` selected, in either order, `.h` goes to C++ (a header of a mixed project is often shared with C++ code, and the C++
grammar reads C headers) and `.c` stays with C.

## Limits

Not read: macro bodies (so no call written in one), a name defined only under another `#if` branch than the one the parse
kept, calls through function pointers, implicit declarations (a name defined in a file the caller does not include, with no
prototype), a name declared in a system header that the C library list does not have. K&R and `__cplusplus` forms are read
by the grammar and the retry above only.

## Use it

```
c4mp outline src/ledger.c --repo . --lang typescript,path:Project/packs/c
```

or in `.c4mp/config.json`: `{ "languages": ["typescript", "path:Project/packs/c"] }`.

## Folder

```
c4mp-pack.json      manifest (pack API 1, engines.c4mp >=0.13.0, grammar sha256)
package.json        npm package @c4mp/lang-c (files: dist, grammars, c4mp-pack.json, LICENSE, README.md)
src/                TypeScript; kit.ts holds the only imports of c4mp (types, erased); cfamily/ is a byte copy of
                    packs/cpp/src/cfamily/ (test/cfamily-copies.test.ts fails when they differ: edit both)
dist/               built by `npm run build` (git-ignored; `npm pack` runs it)
grammars/           c.wasm, SOURCE.txt (what it was built from), the grammar's MIT licence
scripts/            build-grammar.sh: builds c.wasm from the tree-sitter-c npm package (not in the npm package)
test/               lang, grammar, pack-only, golden and package tests; fixtures/cshop, golden/cshop.json
```

## Build, test, pack

From `Project/` (needs `npm run build` of c4mp once):

```
cd packs/c && npm run build            # dist/
npx tsc -p packs/c/tsconfig.json       # typecheck
npx jest packs/c test/cfamily-copies.test.ts
node scripts/language-golden.js --check --packs
packs/c/scripts/build-grammar.sh --work <folder outside the repo>   # only when the grammar version changes
```
