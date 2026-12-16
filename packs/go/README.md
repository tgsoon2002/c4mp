# @c4mp/lang-go

The Go language pack for [c4mp](../../README.md): it teaches c4mp to read `.go` files. Go is not built into the core and never
will be: this pack is its only home (built from nothing, not copied from a built-in handler, so there is no parity test; the
golden `test/golden/goshop.json` is the reviewed first output).

## What it reads

| c4mp feature | What the pack gives |
|---|---|
| Outline | `func` -> function; methods -> `Type.Method` by receiver (`(s *Stack[T]) Push` -> `Stack.Push`, pointer and type parameters dropped); struct -> class; interface, defined types, aliases, func types -> type; an interface's methods -> `Iface.Method`; package-level `const`/`var` names -> values; repeated `init` -> `init`, `init#2`; named closures `f := func(){}` in a body -> `outer.f` (nested); stub kinds: a lone `panic("not implemented"/"TODO")` -> `todo`, any other lone `panic` -> `throws` (an empty body is not a stub) |
| Imports | `import "x"`, grouped imports, aliases, dot and blank imports (one record per spec, the path as written), raw-string paths |
| Resolver | the module path of every `go.mod` above a source file (and the modules a `go.work` `use`s) maps an import path to a package folder; a package is every non-test `.go` file of the folder (multi-target); local `replace` directives (go.mod, go.work); GOPATH-style relative imports; standard library (first segment in a built-in list of roots, no dot) -> external, pkg = the path; other dotted paths -> external, pkg = the module the nearest go.mod requires (else host + 2 segments + `/vN`); a path with no dot that is neither stdlib nor a module of the scan -> unresolved; a package that only exists in a skipped folder (`testdata`) -> unresolved `target-ignored` |
| Calls | `f()`, `pkg.F()` (alias or package name from the path), `s.M()` in a method (`this.M`), `x.M()` for `x := T{}` / `&T{}` / `new(T)` / `var x T` / a parameter `x T`, `F[T](x)`, `go f()`, `defer f()`, builtins (external), value uses of imported names |
| Tests | `TestXxx`, `BenchmarkXxx`, `FuzzXxx`, `ExampleXxx` of `**/*_test.go` (`TestMain` and lower-case helpers are not tests) |
| Test runner | `go test ./<package folder> -run '^Name$' -bench '^Name$'` where `go.mod` or `go.work` is in the container root |
| Rename | Unicode identifier rule, the 25 keywords, `init`/`main` refused, test cases named by definition |
| Comments | `//` line comments |

What is not read or resolved (never guessed): see the header of `src/calls.ts` and `src/resolve.ts`. In short: a call on a call result, a field chain (`s.items.Push()`), a promoted method of an embedded struct, a call through a
dot import or a func-typed variable, build constraints (`//go:build`, `_linux.go`: every non-test file of a folder counts), the
`internal/` visibility rule, a method of an embedded type's file when the receiver type is not written (b1130 resolves `f()`, `s.M()` and `x.M()` across the files of one package through `packageScope`; see `src/calls.ts`), `t.Run("name", ...)` subtests (not elements), testify-suite methods.

## Decisions (with the evidence from real repos)

- **`testdata` is skipped** (`ignoreDirs`): `go build ./...` ignores it and it holds fixtures of tools, some deliberately broken. In cobra,
  gin, terraform and client-go it is 0, 1, 7 and 0 `.go` files; the cost is that a test importing a package inside `testdata/`
  (gin and terraform: 5 imports of 3 packages) gets an unresolved import with the reason `target-ignored`. `vendor` is skipped by the core.
- **Interfaces are `type`, structs `class`** (the Rust convention for traits and structs); `outlineTypes: true`.
- **`go.mod` module path is not a container label**: a manifest maps a file name to one fixed tech label (`Go`), so the module path is
  not shown; the container is named from its folder.
- **Package names from import paths are a heuristic** for call bindings (last segment, `/vN`, `go-` and `.vN` stripped): the real name
  is in the target's `package` clause, which the calls hook cannot read. An alias always wins.

## Use it

```
c4mp outline internal/store/store.go --repo . --lang typescript,path:Project/packs/go
```

or in `.c4mp/config.json`: `{ "languages": ["typescript", "path:Project/packs/go"] }`.

## Folder

```
c4mp-pack.json      manifest (pack API 1, engines.c4mp >=0.11.0, grammar sha256)
package.json        npm package @c4mp/lang-go (files: dist, grammars, c4mp-pack.json, LICENSE, README.md)
src/                TypeScript; kit.ts holds the only imports of c4mp (types, erased)
dist/               built by `npm run build` (git-ignored; `npm pack` runs it)
grammars/           go.wasm, SOURCE.txt (what it was built from), the grammar's MIT licence and
                    tree-sitter-go-0.25.0-new-expr.patch (Go 1.26 new(expr), b1190; see below)
scripts/            build-grammar.sh: builds go.wasm from the tree-sitter-go npm package (not in the npm package)
test/               lang, grammar, pack-only, golden and package tests (run by Project's jest); fixtures/goshop and
                    fixtures/go126 (Go 1.26 new(expr)), golden/<fixture>.json
```

## Build, test, pack

From `Project/` (needs `npm run build` of c4mp once):

```
node scripts/build-pack.js packs/go               # src -> dist, checks manifest, grammar sha256, requires
npx tsc -p packs/go/tsconfig.json                 # type check against the core types
npx jest packs/go                                 # language, grammar, pack-only, golden and package tests
packs/go/scripts/build-grammar.sh --work <folder> # rebuild grammars/go.wasm (network; byte-reproducible)
( cd packs/go && npm pack )                       # the tarball
```

## Grammar patch (Go 1.26 `new(expr)`)

Go 1.26 lets `new` take any expression (`new("x")`, `new(int64(600))`, `new(30 * time.Second)`); tree-sitter-go 0.25.0
(the newest release) takes only a type there and gives an ERROR node. The build script applies
`grammars/tree-sitter-go-0.25.0-new-expr.patch` to the package's `grammar.js` and regenerates `src/parser.c` with
`tree-sitter generate` of the same CLI (unpatched, the regenerated parser equals the committed one but for its first
comment line). The patch adds every expression but a bare name, `*x` and `(x)` as the first argument of `new`/`make`;
those stay types, so every file 0.25.0 parsed without error keeps its tree, except that `new(true)` / `new(false)` now
hold `true` / `false` instead of a `type_identifier`. Not covered: `new((a + b))`. On traefik (804 Go files) the 49 files
with a parse error parse clean, with the same 7,676 elements. Drop the patch (`PATCH=""` in the script) when an
upstream release parses `new(expr)`.

How to make a pack like this one: [`../TEMPLATE.md`](../TEMPLATE.md).
