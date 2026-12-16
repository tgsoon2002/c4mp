# @c4mp/lang-csharp

The C# language pack for [c4mp](../../README.md): it teaches c4mp to read `.cs` files.

## What it reads

| c4mp feature | What the pack gives |
|---|---|
| Outline | classes, structs, records (`class`), interfaces and enums (`type`), methods and constructors (`Type.method`, `Type.Type`), properties and events (`Type.Prop`, kind method, b569); namespaces are not elements, nested types are listed flat; `#if` / `#elif` / `#else` blocks are walked; `class Empty;` (C# 12) is listed; `throw new NotImplementedException()` bodies are stubs. Fields and indexers are not listed |
| Imports | `using`, `global using`, `using static`, aliases (`using X = A.B.T;`), also inside a namespace block |
| Resolver | `using A.B` points at every scanned file that declares namespace A.B; `using static` and aliases drop the type name; `System.*`, `Microsoft.*` and the `PackageReference` packages of the `.csproj` files are external; the spec `type T [@ A;B]` (used by the calls) names the files that declare T in the namespaces the file sees |
| Calls | `Type.M()`, `x.M()` (after `var x = new T()`, `T x`, a typed field, property or parameter), `this.M()` / `M()` / `base.M()`, `new T(..)` and `: this(..)` / `: base(..)` as calls of the constructor `T.T`, `using` aliases and `using static`, types of the namespaces the file sees (own, parents, `using`s, `global using` lines of its project, `.csproj` `ImplicitUsings` / `<Using Include>`, global), partial types across files, System / Microsoft / NuGet types as external |
| Tests | xUnit `[Fact]` / `[Theory]`, NUnit `[Test]` / `[TestCase]` / `[TestCaseSource]`, MSTest `[TestMethod]` / `[DataTestMethod]` |
| Test runner | dotnet (a `.csproj` that references `Microsoft.NET.Test.Sdk`), `dotnet test --filter "FullyQualifiedName~<name>"` |
| Comments | `//` line comments |

Not resolved: extension methods, methods inherited from a base class (except `base.M()`), calls on call results (LINQ chains), local
functions and delegate variables (calls with a null callee), `nameof` / `typeof` (no calls), a class without an explicit constructor
(`new T()` has no element `T.T`), a `.csproj` `ProjectReference` (no container edge), `global using` as import edges (b200).

Grammar: `tree-sitter-c-sharp` 0.23.1 built to WebAssembly (`grammars/csharp.wasm`, 5.9 MB, sha256 pinned in `c4mp-pack.json`; its
licence is `grammars/LICENSE.tree-sitter-c-sharp`).

## Use it

```
c4mp outline Program.cs --repo . --lang typescript,path:Project/packs/csharp
```

or in `.c4mp/config.json`: `{ "languages": ["typescript", "path:Project/packs/csharp"] }`. Today c4mp still has C# built in
(removed by LP-9); the pack is the same code, and a parity run leaves the built-in one out:
`C4MP_BUILTIN_LANGUAGES=typescript c4mp ... --lang path:Project/packs/csharp`.

## Folder

```
c4mp-pack.json      manifest (pack API 1, grammar sha256)
package.json        npm package @c4mp/lang-csharp (files: dist, grammars, c4mp-pack.json, LICENSE, README.md)
src/                TypeScript; kit.ts holds the only imports of c4mp (types, erased)
dist/               built by `npm run build` (git-ignored; `npm pack` runs it)
grammars/           csharp.wasm, SOURCE.txt and the grammar's licence
test/               parity, pack-only, golden and package tests (run by Project's jest)
```

The resolver requires `fs` and `path` (it reads the `.csproj` files and parses each `.cs` file for its namespaces and types, through
`host.parseWithGrammar`, freeing the tree with `host.releaseTree`).

## Build, test, pack

From `Project/` (needs `npm run build` of c4mp once):

```
node scripts/build-pack.js packs/csharp
npx tsc -p packs/csharp/tsconfig.json
npx jest packs/csharp
( cd packs/csharp && npm pack )
```

How to make a pack like this one: [`../TEMPLATE.md`](../TEMPLATE.md).
