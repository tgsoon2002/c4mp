# @c4mp/lang-swift

The Swift language pack for [c4mp](../../README.md): it teaches c4mp to read `.swift` files.

## What it reads

| c4mp feature | What the pack gives |
|---|---|
| Outline | functions at file level (`function`); class, struct and actor (`class`) and enum and protocol (`type`) with their methods (`Type.method`, initializers `Type.init`, protocol requirements as methods); members of an `extension` listed under the extended type's base name (`extension A.B` -> `B.m`, `extension Array where ...` -> `Array.m`); nested types under their plain name; declarations inside `#if` blocks. Properties, enum cases, subscripts, `deinit` and typealiases are not listed |
| Imports | `import Foo`, `import Foo.Bar`, `import struct Foo.Bar` (any kind keyword), with attributes (`@testable`, `@_spi(X)`, `@_exported`, `@preconcurrency`) and access levels dropped; imports inside `#if` too |
| Resolver | `import Foo` (first segment of `Foo.Bar`) through the targets of every `Package.swift` in the repo (`.target`, `.executableTarget`, `.testTarget`, `.macro`, `.plugin`; `path:` or the SwiftPM default folders `Sources`, `Source`, `src`, `srcs`, test targets in `Tests/` first, plugins in `Plugins/`): one edge per file of the target; a target with no scanned file is unresolved `target-has-no-files`; any other module (Foundation, XCTest, UIKit, a package dependency, a `binaryTarget`) is external |
| Calls | `f()`, `self.m()` and `m()` of the enclosing type, `x.m()` / `x?.m()` of a typed variable, property or parameter, `T.m()`, initializers `T(..)` / `T.init(..)` (the element `T.init`), `Module.f()` after `import Module` (b594). The module of a file (its package scope) is the folder below `Sources/`, `Tests/` (and the other SwiftPM roots), else the file's folder: a name of another file of the module is found there; the standard library and XCTest are external |
| Tests | XCTest: a `test*` method (`ShopTests.testOrder`); swift-testing: a function or method marked `@Test` |
| Test runner | SwiftPM: a `.testTarget` in `Package.swift`; `swift test --filter "Class/method"` |
| Containers | `Package.swift` (Swift (SwiftPM)); `.build`, `DerivedData` and `Pods` are not scanned |

Not modelled: Xcode project targets (no `Package.swift`), `exclude:` and `sources:` of a target, `Package@swift-x.y.swift` variants.

Grammar: `tree-sitter-swift` 0.7.1, built to WebAssembly (`grammars/swift.wasm`, sha256 pinned in `c4mp-pack.json`; its licence is
`grammars/LICENSE.tree-sitter-swift`). The wasm is the built-in one rebuilt by b1071: the grammar's external scanner created its state with
`calloc(0, ...)`, which in wasm broke every parse after the first in a process; it is built with `calloc(1, ...)`. The grammar version is the
one b159 shipped (0.7.1, which needed an npm `overrides` entry for its native tree-sitter peer); the wasm grammar needs no npm dependency at all.

## Use it

```
c4mp outline Sources/Shop/Shop.swift --repo . --lang typescript,path:Project/packs/swift
```

or in `.c4mp/config.json`: `{ "languages": ["typescript", "path:Project/packs/swift"] }`. Today c4mp still has Swift built in (removed by
LP-9); the pack is the same code, and a parity run leaves the built-in one out:
`C4MP_BUILTIN_LANGUAGES=typescript c4mp ... --lang path:Project/packs/swift`.

## Folder

```
c4mp-pack.json      manifest (pack API 1, grammar sha256)
package.json        npm package @c4mp/lang-swift (files: dist, grammars, c4mp-pack.json, LICENSE, README.md)
src/                TypeScript; kit.ts holds the only imports of c4mp (types, erased)
dist/               built by `npm run build` (git-ignored; `npm pack` runs it)
grammars/           swift.wasm, SOURCE.txt (what it was built from) and the grammar's licence
test/               parity, pack-only, golden, grammar and package tests (run by Project's jest); fixtures/ holds extra parity inputs
```

The pack reads files itself in one place: the resolver requires `fs` and `path` to read each `Package.swift` as text (it is not run and not
parsed with the grammar). The pack parses nothing itself.

## Build, test, pack

From `Project/` (needs `npm run build` of c4mp once):

```
node scripts/build-pack.js packs/swift          # src -> dist, checks manifest, grammar sha256, requires
npx tsc -p packs/swift/tsconfig.json            # type check against the core types
npx jest packs/swift                            # parity + pack-only + golden + grammar + package tests
( cd packs/swift && npm pack )                  # the tarball
```

How to make a pack like this one: [`../TEMPLATE.md`](../TEMPLATE.md).
