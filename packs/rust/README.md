# @c4mp/lang-rust

The Rust language pack for [c4mp](../../README.md): it teaches c4mp to read `.rs` files.

## What it reads

| c4mp feature | What the pack gives |
|---|---|
| Outline | functions (`function`), `impl` and `trait` methods (`Type.method`, `Trait.method`), structs and unions (`class`), enums and traits (`type`); modules are not elements; a `fn` of an inline `mod a { mod b { } }` is named `a.b.f` (its old plain name stays an alias), types, methods and macros of a mod keep their plain names; `macro_rules! m` (`function` `m`) and each `fn f` written in its rules (`m.f`); `todo!()` / `unimplemented!()` bodies are stubs |
| Imports | `use` trees (`a::{b, c as d, e::*}`, `self`, `super`, `crate`), `extern crate`, `mod x;` (written `mod x`, `mod outer::x` in an inline module); `self` / `super` inside inline modules are rewritten relative to the file |
| Resolver | the module tree (`foo.rs`, `foo/mod.rs`, `lib.rs`, `main.rs`, `src/bin`, `tests`, `examples`), `crate::`, `self::`, `super::`, Cargo workspaces (crate names from `Cargo.toml`, `[lib] name`), names a file declares itself (`use Token::*`); everything else is external, package = first segment |
| Calls | `f()`, `Type::new()`, `m::f()`, `crate::a::f()`, `x.m()` (after `let x = Type::new()`, `let x: Type` or a typed parameter), `self.m()` / `Self::f()` in an impl or trait, names from `use` (aliases too), `mod` paths, std and extern-crate paths as external, the prelude, the calls inside `println!` / `assert_eq!` / `vec!` and the other std expression macros, value uses of imported and own names |
| Tests | `#[test]`, `#[tokio::test]`, `#[async_std::test(...)]` above a function |
| Test runner | cargo (`Cargo.toml`), `cargo test "<path::name>"` |
| Comments | `//` line comments for plan reading |

Not resolved: a call through a glob import (`use m::*`), through a `pub use` re-export (the binding stops at the re-exporting file),
a trait method on a generic or `dyn` value, a method on a call result (`a.b().c()`: a call with a null callee), a call inside a
macro that is not in the standard library, and a local variable that shadows a function (`let f = |x| ..; f(1)` finds the function `f`
of the file). A macro invocation is not a call.

Grammar: `tree-sitter-rust` 0.23.1 built to WebAssembly (`grammars/rust.wasm`, sha256 pinned in `c4mp-pack.json`; its licence is
`grammars/LICENSE.tree-sitter-rust`).

## Use it

```
c4mp outline src/lib.rs --repo . --lang typescript,path:Project/packs/rust
```

or in `.c4mp/config.json`: `{ "languages": ["typescript", "path:Project/packs/rust"] }`. Today c4mp still has Rust built in
(removed by LP-9); the pack is the same code, and a parity run leaves the built-in one out:
`C4MP_BUILTIN_LANGUAGES=typescript c4mp ... --lang path:Project/packs/rust`.

## Folder

```
c4mp-pack.json      manifest (pack API 1, grammar sha256)
package.json        npm package @c4mp/lang-rust (files: dist, grammars, c4mp-pack.json, LICENSE, README.md)
src/                TypeScript; kit.ts holds the only imports of c4mp (types, erased)
dist/               built by `npm run build` (git-ignored; `npm pack` runs it)
grammars/           rust.wasm, SOURCE.txt (what it was built from) and the grammar's licence
test/               parity, pack-only, golden and package tests (run by Project's jest); fixtures/ holds a Cargo workspace
                    (cargoshop) and a calls repo (callshop) that only the pack tests read
```

The pack reads files itself in one place: the resolver requires `fs` and `path` (it reads `Cargo.toml` and parses a file for the
type names it declares, through `host.parseWithGrammar`, freeing the tree with `host.releaseTree`).

## Build, test, pack

From `Project/` (needs `npm run build` of c4mp once):

```
node scripts/build-pack.js packs/rust            # src -> dist, checks manifest, grammar sha256, requires
npx tsc -p packs/rust/tsconfig.json              # type check against the core types
npx jest packs/rust                              # parity + pack-only + golden + package tests
( cd packs/rust && npm pack )                    # the tarball
```

How to make a pack like this one: [`../TEMPLATE.md`](../TEMPLATE.md).
