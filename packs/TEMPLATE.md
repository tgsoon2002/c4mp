# How to turn a built-in language or a new grammar into a pack

Written from LP-7 (b1060, `packs/python/`), the first pack, and corrected by LP-8a (b1061, `packs/rust/`: a resolver that reads files and parses, and a pack with calls) and LP-8b (b1062, `packs/csharp/`: the biggest grammar, a resolver that answers calls too). Follow it for Rust, C#, PHP, C++ and Swift (LP-8a-e: the pack is
a copy of the built-in handler) and for new languages (Go, Java, Ruby: the same folder, no built-in to copy from). Read
`Document/Roadmap/Phase39/PHASE_39_PLAN.md` sections 3 (contract), 5 (loader) and 8 (migration) first. Every command runs in
`Project/` of your worktree. Replace `<id>` by the language id (`rust`) and `<Name>` by its name in code.

## 0. What a pack is, in one screen

```
packs/<id>/
  c4mp-pack.json        manifest: name @c4mp/lang-<id>, version, apiVersion 1, engines.c4mp, main dist/index.js, languages, grammars[{name,file,sha256}]
  package.json          the npm package: same name and version; files [dist, grammars, c4mp-pack.json, LICENSE, README.md]; no dependencies
  LICENSE               copy of Project/LICENSE (Apache-2.0)
  README.md             what it reads (one table), how to use, how to build and test
  tsconfig.json         type check only (extends ../../tsconfig.json, noEmit)
  src/                  TypeScript. kit.ts = the ONLY file that looks at c4mp, with `export type` re-exports (erased by the build)
  dist/                 the build (git-ignored). CommonJS; requires only its own files and node's `path` / `fs`
  grammars/             <name>.wasm, SOURCE.txt (what it was built from), LICENSE.<package> of the grammar
  test/                 *.test.ts run by Project's jest (jest `roots` includes packs/)
```

The rules that make it work everywhere (npm install, portable zip, single-file binary): the pack requires nothing from c4mp
at run time. Everything it calls (`createOutlineBuilder`, `collectImports`, `createCallsCollector`, `resolveKit`,
`releaseTree`, `log`, `grammar(name)` ...) comes from the `PackHost` that c4mp passes to `create(host)` (`src/languages/packApi.ts`).
`import type` of c4mp types is fine (erased). A pack whose calls need a binding whose spec is no import of the file (Rust
`crate::util::f()` written without a `use`) sets `byResolver: true` on the `ImportBinding`: the pipeline then asks the language's resolver
for the spec (src/pipeline.ts). A pack that needs a host function the host does not have: add it to
`PackHost` + `createPackHost` + the key list in `test/pack-api.test.ts` (a new optional member does not bump `PACK_API_VERSION`).
LP-7 did this once, for `collectImports`; check the host list against the `import ... from '../treesitter'` lines of your
language before you start (step 3).

## 1. Create the folder (copy `packs/python/`)

```
cp -R packs/python packs/<id> && rm -rf packs/<id>/dist packs/<id>/node_modules
rm packs/<id>/src/*.ts packs/<id>/grammars/*      # you bring your own source and grammar
```

(In a sandbox that refuses `rm -rf`, copy only what you keep:
`mkdir -p packs/<id>/{src,grammars,test} && cp packs/python/{LICENSE,README.md,c4mp-pack.json,package.json,tsconfig.json} packs/<id>/ && cp packs/python/test/*.ts packs/<id>/test/`.)

Edit: `package.json` and `c4mp-pack.json` (`name`, `description`, `languages`), `README.md`, and every `python` in the
tests. Keep `version` equal in both files (the build refuses a mismatch) and `engines.c4mp` at `>=` the version in
`Project/package.json` (the plan's `>=0.13.0` is not met by the running 0.11.0: the loader would refuse the pack; the build
script runs `validatePackManifest` and says so).

## 2. The grammar

Built-in language: copy the wasm unchanged and pin it.

```
cp grammars/<name>.wasm packs/<id>/grammars/
cp grammars/licenses/<package>@<version>/LICENSE packs/<id>/grammars/LICENSE.<package>
shasum -a 256 packs/<id>/grammars/<name>.wasm      # the value for c4mp-pack.json grammars[].sha256
```

`grammars[]` is `{ "name": "<name>", "file": "grammars/<name>.wasm", "sha256": "<hex>" }`; `name` is what `host.grammar('<name>')`
takes. A language with two grammars (TypeScript's typescript+tsx, PHP's php+php_only) lists both and chooses by file extension in
its own `parse` (see `src/languages/typescript/language.ts`). Write `grammars/SOURCE.txt` (package@version, ABI, build tool,
sha256) as in `packs/python/grammars/SOURCE.txt`; copy the `built-with` line from `Project/grammars/SOURCE.txt`.
The loader checks the sha256 on every load, the lock pins it too. The test `pack.test.ts` checks the file against
`Project/grammars/SHA256SUMS` (for a new language, replace that assertion by your own SOURCE.txt check).

New grammar (Go, Java, Ruby; written from LG-5, b595, `packs/go/`): the pack builds its own wasm, nothing is added to
`scripts/build-grammars.sh` (after LP-9 `Project/grammars/` holds typescript and tsx only). Copy `packs/go/scripts/build-grammar.sh`
(not in the npm package: `files` lists only dist, grammars, the manifest, LICENSE and README), set `GRAMMAR_SPEC` (`<npm package>@<exact
version>`) and `GRAMMAR_NAME`, keep `CLI_VERSION` equal to the core script's (a test compares them), and run it:

```
packs/<id>/scripts/build-grammar.sh --work "$SCRATCH/w1"        # network: npm + github.com (the CLI binary, wasi-sdk) ; writes grammars/<name>.wasm, SOURCE.txt, LICENSE.<package>
```

It prints the sha256 for `c4mp-pack.json` (`grammars[].sha256`; `SOURCE.txt` has it too and the pack's grammar test checks both). Run it twice
with two `--work` folders and `cmp` the two wasm files: the build is byte-reproducible (Go: 218889 bytes, same sha256 both times). The
grammar's licence file is copied from the npm package's top level to `grammars/LICENSE.<package>`. Pick the newest package version
whose ABI the runtime loads: web-tree-sitter 0.27.2 loads ABI 13 to 15 (`Language.abiVersion`; tree-sitter-go 0.25.0 is ABI 15, the
built-in grammars are 14); the pack's grammar test loads the wasm with `treeSitterRuntime().Language.loadSync` and asserts the ABI. Also
parse the pack's fixtures many times in one process and count `parseErrorCount` (the swift calloc bug showed only from the 2nd parse on):
`packs/go/test/grammar.test.ts` is the model. If the grammar has an external scanner (`src/scanner.c`), read it for `calloc(0, ...)`
first (b1071); tree-sitter-go has none.

In the sandbox the npm install script of `tree-sitter-cli` does not run (`npm install-scripts` approval): the script then runs
`node install.js`, then falls back to `curl` of the same release asset, as `build-grammars.sh` does. The Bash tool needs `github.com`,
`objects.githubusercontent.com` and `release-assets.githubusercontent.com` allowed for that and for wasi-sdk.

## 3. The source

Built-in language: copy `src/languages/<id>/*.ts` into `packs/<id>/src/` and change only how the kit is reached. The recipe
(from Python, mechanical):

1. `src/kit.ts`: one file with `export type { ... } from '../../../src/...'` for every c4mp type the source names (`Tree`, `SyntaxNode`
   from `src/syntax`; `FileOutline`, `FileCalls`, `RawImport`, `ResolveResult`, `StubKind`, ... from `src/types`; `PackHost`,
   `LanguagePack` from `src/languages/packApi`; `LanguageSpec` from `src/languages/define`; the rule types `NestedRules`,
   `UseRules`, `CallRules`, `ImportRule`, `CalleeHit`, `ImportHit` from `src/languages/treesitter`). Other files `import type { ... } from './kit'`.
2. A value you used to import from c4mp becomes a call on the host: `createOutlineBuilder(...)` -> `host.createOutlineBuilder(...)`,
   `collectImports` -> `host.collectImports`, `createCallsCollector`/`collectNameUses`/`nodePosition` likewise,
   `createResolverKit, internal, external, unresolved` -> `host.resolveKit`, `log` -> `host.log`, `MODULE_CALLER`/`TEST_NAME_SEP` -> `host.*`,
   `releaseTree` -> `host.releaseTree`. Pure helpers (name rules, constants) stay as they are.
3. Turn each exported function that needs the kit into a factory taking the host: `createOutline(host)` returns the outline function,
   `createImports(host)`, `createCalls(host)`, `createPythonResolver(host, repoRoot, files)`, `pythonStubKind(host, node)`. Module-level
   rule tables that need the host become functions of it (`callRules(host)`); tables that need nothing stay constants. No module state.
4. `src/index.ts`: `const pack: LanguagePack = { apiVersion: 1, create(host) { return [ { ...the descriptor... } ]; } }; export = pack;`
   The descriptor is the `defineLanguage({...})` argument of `src/languages/<id>/index.ts` literally, with `grammar: host.grammar('<name>')`
   and the factories above. Do not call `defineLanguage` yourself: the loader does, and tags the result with `pack: '<name>@<version>'`.
   `export =` makes `module.exports` the pack; the loader also takes `default`.
5. A pack must not parse by itself if it can avoid it. If a resolver or reader parses another file, parse it with
   `host.parseWithGrammar('<id>', grammar, code)` (the grammar is the `host.grammar('<name>')` handle; added for the Rust pack, whose
   resolver reads the type names a file declares; the built-in handler's own `parse` is the same call) and free that tree with
   `host.releaseTree(tree)` after the last use of the tree and of every node read from it, in a `finally`. The built-in resolver
   took `rustHandler.parse` as an argument; do not call `host.defineLanguage` for a private handler to get a `parse`. Trees c4mp hands to
   `outline`, `imports`, `calls`, `tests` are c4mp's: never release those (a test in `pack.test.ts` spies on `releaseTree`; Python
   parses nothing itself, so there it asserts the spy was never called, and greps the source for `.parse(`/`.delete()`).
   A resolver that reads files (`Cargo.toml`, a file's text) may `require('fs')` as well as `path`: the build allows both, but the
   source-contract and `dist` assertions of `pack.test.ts` list `path` only: change them to `fs`/`path` (see `packs/rust/test/pack.test.ts`).
6. Leave the built-in `src/languages/<id>/` untouched (LP-9 removes it after the transition release). The two must stay equal
   until then; step 6 makes that a test.

New language: write the same files from nothing (use the Python or TypeScript handler as the model for the descriptor fields), its
fixture folder goes under `packs/<id>/test/fixtures/<id>shop/`, and its golden under `packs/<id>/test/golden/<id>shop.json` (there is no
built-in handler to be equal to, so the golden is the review of the first output; read it before you commit it).
`scripts/language-golden.js` finds such fixtures by itself (`packFixtures()`: every folder under `packs/<id>/test/fixtures/`, read with
language `<id>` through that pack alone, in the plain, `--check` and `--check --packs` modes alike), so `test/language-golden.test.ts`
and the pack's own `golden.test.ts` need no edit beyond the fixture list in the latter. No `parity.test.ts`: write `lang.test.ts`
instead (descriptor, outline, imports, resolver, calls, test cases and runner, construct by construct, each with a "must not match"
row), `grammar.test.ts` and `helpers.ts` (loads the pack through the real loader into the test file's own registry:
`prepareLanguages(['typescript', 'path:<pack>'], { anchor })`; no `jest.resetModules` needed when the language has no built-in).
A multi-file-per-spec language (Go packages, C# namespaces, Java wildcards) needs `ImportBinding.targets` (b598, in the core since LG-5)
for the call judge to reach any file of the package; give the fixture a package with two files so the golden shows it.

## 4. Descriptor fields every pack states (all must be there or the language is half-read)

`id`, `extensions`, `grammar`, `smoke` (a snippet the grammar parses cleanly + the node types `want`), `outline`, `outlineTypes`,
`imports`, `resolver`, `calls` (LG-2), `lineComment` (default `['//']`; Python `['//', '#']`), `testFiles` (globs of test files,
`**/test_*.py`), `testCases` (`names`/`marks` regex of a test case), `tests` (only for languages that read test blocks),
`testRunner` (`runners[{id, detect[], command}]`, `name`), `identifier` (`rule`, `label`, `keywords`, `implicit` for `edit rename`),
`testCaseNames` (`'title'` or `'dotted'`), `manifests`/`suffixManifests` (container files that count only when the language is selected),
`ignoreDirs`, `blankMacros`/`retryMacros` (C++; `retryMacros` is a regex or a function giving one or more retry texts, `cpp/macros.ts`). Copy them from the built-in `index.ts` as written: the parity test compares the whole
descriptor (regexes as text, functions by calling them).

## 5. Build

`scripts/build-pack.js` (shared by all packs; no bundler): transpiles each `src/*.ts` to `dist/*.js` with `ts.transpileModule`
(CommonJS, ES2020, `import type` erased), after checking: manifest valid for this c4mp (`validatePackManifest`, needs `npm run build`
of Project once), `package.json` and manifest agree on name and version, each grammar's sha256, `main` exists, and every `require()` in
`dist` is a relative file or `path`/`fs`. It names the pack and the file on any failure.

```
node scripts/build-pack.js packs/<id>          # one pack; no argument builds every packs/*/
npx tsc -p packs/<id>/tsconfig.json            # type check against the core types (not part of the build: see pitfalls)
```

`npm run build` of Project and jest's global setup build all packs too, so `dist/` is always current in a test run.

## 6. Tests (copy the four files of `packs/python/test/` and adapt)

| File | Proves |
|---|---|
| `parity.test.ts` | the pack's descriptor equals the built-in one (`JSON.stringify` with regexes and function results), and for every file of the language's fixtures (+ a synthetic file with every construct, CRLF/tab, a syntax error, an empty file): outline, raw imports, calls, test cases marked, and every resolve result are byte-equal to the built-in handler's. Fails if either copy drifts |
| `pack-only.test.ts` | a fresh module registry where the built-in is left out (`C4MP_BUILTIN_LANGUAGES=typescript`), the language from the pack alone via `path:`, and via config + lock + `prepareProjectLanguages`; the same probe (parse, outline, imports, calls, resolve, test cases, runner detection and command) equals the built-in world's; a lock with other grammar bytes refuses; with the built-in registered the pack is refused |
| `golden.test.ts` | `scripts/language-golden.js --check --packs`: the fixtures of the language through the pack alone equal the committed goldens |
| `pack.test.ts` | manifest valid, no unknown key; package.json agrees; the grammar sha256 and bytes; the source only has `import type` of c4mp (+ `path`); `dist` requires only its own files and `path`/`fs`; trees; the build guards; `npm pack` file list, size and that the unpacked tarball loads |

Adapt: the fixture list in `parity.test.ts` (`pythonRoots`/`rustRoots`: use the folders that hold the language's files, plus the repo's own
files of the language if any; a pack may keep extra fixtures in `packs/<id>/test/fixtures/` that no other test reads: Rust has a Cargo
workspace and a calls repo there, because the committed goldens must not change), the synthetic source (one file that uses every node type the outline, imports and calls rules mention; the
pack equals the built-in only on what the test feeds it: give it the path of a file inside a real fixture repo, so its resolve results
see a crate root and a module tree, and add resolve specs that make the resolver parse a real file), the runner probes (fixtures under `test/fixtures/test-runners/<runner>`),
the golden fixture ids (`FIXTURES` in `scripts/language-golden.js`; `--packs` picks the fixtures whose languages have a folder under
`packs/`, with the pack folder name equal to the language id). Do not copy a number from Python (counts of files, the 250 KB size
bound in the tarball test: set it to the real size + margin and write why).

## 7. Run everything, in this order

```
npm run build                                                   # tsc + builds every pack
npx tsc -p packs/<id>/tsconfig.json && npm run typecheck        # both clean
node scripts/language-golden.js --check                         # all `same` (Project/src DIFF is normal: out/golden-src.json is git-ignored)
node scripts/language-golden.js --check --packs                 # the language's fixtures through the pack alone: all `same`
npx jest packs/<id> test/pack-loader.test.ts test/pack-api.test.ts test/language-golden.test.ts test/builtin-languages-env.test.ts test/layers.test.ts
npx ts-node scripts/layers-check.ts                             # "no metric above the baseline" (packs/ is outside its scope: it scans src/ and bin/)
( cd packs/<id> && npm pack --pack-destination "$SCRATCH" )     # look at the notice: file list, package size
```

The by-hand proof of a whole pipeline (what LP-7 did before writing the tests):

```
node dist/bin/cli.js snapshot --repo test/fixtures/<fixture> --lang <id> --ignore .none --out "$SCRATCH/a"
C4MP_BUILTIN_LANGUAGES=typescript node dist/bin/cli.js snapshot --repo test/fixtures/<fixture> --lang path:$PWD/packs/<id> --ignore .none --out "$SCRATCH/b"
diff -r "$SCRATCH/a" "$SCRATCH/b"        # only snapshot.json createdAt differs
```

To prove a test can fail, change the pack's `src` (not `dist`: the build overwrites dist) and watch parity fail, then revert.

## 8. How a built-in language is left out of a run

`C4MP_BUILTIN_LANGUAGES=<ids>`: comma-separated built-in ids to KEEP (`typescript` keeps only TypeScript). Read by
`builtinLanguages()` in `src/languages/builtin.ts` on every call, so it applies to `registerBuiltinLanguages` (jest setup, CLI) and to the
loader's "is this id already registered" check. Ignored when `NODE_ENV=production`; an id that is not built in, or a list without
`typescript`, throws. Set it before the first `prepareLanguages` (in jest: `jest.resetModules()`, set the env, `require` the loader, as
`pack-only.test.ts` does; the jest setup file registers the full list before your test starts, hence the fresh registry).
The loader needed no change: it refuses a pack that declares an id only while that id is registered, and with the built-in left out it is not.

## 9. Finish

- `## Unreleased` of `CHANGELOG.md`: one line.
- Plan: `c4mp plan link c4mp.packs.<id> Project/packs/<id>/ --repo . --yes` (and the new test files under the pack's component); the
  lead sets the component's status.
- Releasing a pack (version bump, `scripts/release-packs.js`, the `npm publish` commands K runs): `packs/RELEASING.md`.
- Commit `b<id>: <what>` with a blank line after the subject and the Co-Authored-By line; check test results before you push.

## Pitfalls hit in LP-7

- **tsc cannot emit a pack that `import type`s core files**: `rootDir` would have to include `src/`, and `dist` then mirrors `Project/`.
  Hence the transpile-only build plus a separate `tsc --noEmit` for types.
- **Stale dist**: `dist/` is git-ignored and rebuilt by `npm run build`, `scripts/build-pack.js`, and jest's global setup. Editing `dist`
  by hand to test a mutation is overwritten at the next jest start; mutate `src`.
- **Concurrent builds**: two jest workers must not both run the build (it removes `dist/` first). Only global setup builds; tests never do.
- **`engines.c4mp`** must be satisfied by the running version, not the planned release.
- **Same id as a registered built-in**: LP-9a (b1200) for the six languages that move to packs (python, rust, csharp, php, cpp, swift;
  `MOVING_TO_PACKS` in `src/languages/builtin.ts`) the pack REPLACES the built-in copy (registry list place kept); any other built-in id
  (typescript) is refused (`two packs declare 'typescript': ... and the built-in language`). A parity run still leaves the built-in
  out (step 8), so both handlers can be compared in one process. `languageIdsOf`/`hashCommentExtensions()` list the registry,
  not one language: filter by extension in a probe, or the php `.php` shows next to `.py`.
- **A bare id in the config** (`python`) loads from the lock when the lock pins it (LP-9a: also while the built-in is registered); it needs the
  lock entry `{ pack, version, source: "path:<folder>", grammars: { <name>: sha256 } }` (source relative to the anchor; an absolute path works).
- **`export =` in the entry** needs `module: CommonJS` (the build sets it) and no named exports in the same file.
- **`host.log` is a plain function** (no `this`): `const log = host.log` is fine.
- **Golden `Project/src` prints DIFF** in `language-golden.js --check` when `out/golden-src.json` does not exist; the jest golden test does not
  read it. Not a regression.
- **The calls hook is not in the snapshot/golden output**: only parity.test.ts and pack-only.test.ts compare calls, so a pack with calls
  needs a rich synthetic input there.
- **The tarball bounds** in `pack.test.ts` are per language: the grammar dominates (python 0.48 MB, rust 1.03 MB, c-sharp 5.9 MB wasm).
  Set packed and unpacked bounds from `npm pack --json` of your pack plus about 10 %.
- **`descendantsOfType` of a call type is the only thing the calls collector walks**: a language whose arguments are not nodes (Rust macro
  token trees) needs `CallRules.accept` to keep only the real calls among the nodes of a `calls` type.
- **A "#" in the checkout path** (`/Users/x/#Work/repo`): `npm pack <folder>` reads text after "#" as a URL fragment and fails with ENOENT.
  `pack.test.ts` packs through `npmPackJson` (`test/helpers/npmPack.ts`), which runs npm in a temp copy; do not call `npm pack` on the pack folder yourself.
- **Sandbox**: BSD `sed -i` needs `sed -i ''`; `npm pack` writes to `~/.npm` logs (allowed) and the destination you give it. The Bash tool may
  refuse a command line that contains `rm -rf`; use a new output folder per run in scratch instead. `/usr/bin/time -l` is refused too (sysctl):
  read `process.resourceUsage().maxRSS` in a small wrapper that requires `dist/bin/cli.js`.
- **A pack that reads files itself** (Go reads go.mod and go.work; Rust's resolver reads Cargo.toml) may `require('fs')` and `require('path')`:
  the build and the pack test allow exactly those two. The resolver gets only the language's own source files, so walk the ancestor
  folders of those files to find manifests, and use `host.resolveKit.isSkippedFile` / `TARGET_IGNORED` for a folder the scan skipped.
- **The core still knows a little Go**: `go.mod` is in `MANIFESTS` and `vendor` in `IGNORE_DIRS` (`src/constants.ts`, global, not gated on the
  language). The pack's `manifests`/`ignoreDirs` repeat them so the pack is complete on its own; LP-9 may drop the core entries.
- **Same-package calls (b1130, LG-2c)**: a language whose files of one package see each other without an import (Go, Java) declares the optional
  descriptor field `packageScope(tree, outline) -> { key, hidden?, types? } | null`. Files with the same `key` offer their functions and methods
  to each other: the judge looks a bare name, `this.m`, and `Type.m` (a type or a typed variable) up in the other files of the scope, only when the
  file and its import bindings did not resolve it, and only when exactly one file of the scope declares the name (two = ambiguous = unresolved).
  `hidden: true` = the file's names are offered to hidden files only (Go `_test.go`, Java `src/test`); `types` = the file offers only members of
  these top-level types (Java: nested types are flat in the outline). Go: key = folder + package clause. Java: key = package + module. A shadowing
  local is the pack's job (Go drops the callee of a call whose name a local binds). Read the pack's `calls.ts` for the rest. C#: the `type T` spec
  already covers a type of the own namespace; partial-class members across files are not covered.
- **Resolver data from the scan's parse (b1207)**: a resolver that needs per-file data from a parse tree (C++: what each file of a translation
  unit defines) declares the optional descriptor field `resolverFacts(tree, outline) -> plain JSON data`. The scan runs it in its own parse of each
  file whose calls are collected, keeps the result in the parse cache, and hands it to the resolver as the third argument of
  `resolver(repoRoot, sourceFiles, factsOf)`; `factsOf(file)` is undefined for a file without facts (calls not collected, too deep, or a host
  before b1207), so the resolver still parses such a file itself. Facts must be what the resolver's own parse would give (parity test).
- **LP-8b (C#)**: the calls of a language whose import specs name several files (C# namespaces) ask the resolver for a spec that is no import
  (`type T`, `type T @ A.B`) with `byResolver: true`; the pipeline keeps every file the resolver returns (`targets`), and the judge
  looks for an instance's method in each of them. The resolver then needs per-file data the imports do not give (declared types, the
  namespaces a file sees): collect them in the same parse that reads the namespaces, once per file, when the resolver is made.
  A pack resolver that reads project files (`.csproj`) keeps `host.log` for its log lines: module-level helpers take `host`.
- **Parity inputs with repeated names**: the calls cache of a rules object must key a node by type, start AND end (`a.B().C()` and `a.B()`
  start at the same byte).
- **Size**: a 5.9 MB wasm packs to about 380 KB (npm pack, gzip); the tarball test bounds are 430 KB / 6600 KB.
- **Fixtures of C#** are ordinary files (`*.csproj`, `Shop.csproj`) and are not ignored by the root `.gitignore`; check anyway with
  `git status --ignored --short Project/packs/<id>` and compare `git ls-files` with `find` on the fixtures.
- **Java (b596) additions.** `Language.name` of a freshly built wasm can be `null` (tree-sitter-java sets none): do not assert it in `grammar.test.ts`;
  assert the ABI and that a parse works. A calls reader may bind a name that no import of the file spells (a type brought by `import a.b.*`) with
  `byResolver: true` and a private spec of the pack (`wild:Foo@a.b.*`) that the pack's own resolver answers; the pipeline asks the resolver after the
  file's imports. A resolver that only needs package declarations can read the text itself (packs/java/src/scan.ts) instead of parsing every file again.
  The core's test-case header reader treats any line that starts with `@` as an annotation line, so a one-line `@Test void a() {}` leaks into the
  next method's header. `npm pack` needs a `README.md` in the pack (the pack test lists it).
- **Ruby (b597) lessons**: (1) a grammar WITH an external scanner (tree-sitter-ruby 0.23.1, `src/scanner.c`) builds with the same
  script; read the scanner for `calloc(0, ...)` and for what `destroy` frees, then let the 100-parse test and the flat-heap test prove it
  (Ruby's creates its state with `ts_calloc(1, ...)`: no patch). (2) The walker matches files by `path.extname`, so a language whose
  files have no extension (`Rakefile`, `Gemfile`) cannot scan them: list them as `manifests` only. (3) A call binding with
  `byResolver: true` and a spec that is no import (Ruby `const:Foo::Bar`) lets the resolver answer a name instead of a path; since
  b597 every file of a multi-file answer (`internalAll`) is kept as `ImportBinding.targets`, as for real imports. (4) The collector
  never offers a `call`-typed node to `rules.instance`: a pack that binds instances from a call (RSpec `let(:x) { Foo.new }`) adds them
  to `FileCalls.instances` after the collector returns, before the bindings are read. (5) A callee string is free text: a pack may write
  `this.m`, an exact outline name with its `#2` suffix, or a deliberately unresolvable form (`Foo::m`) to avoid a wrong edge.
- **PHP (b1063) additions.** (1) The built-in reads EVERY file with the `php` grammar (it also parses the HTML around `<?php ?>`); `php_only` is used by
  nothing, so the pack ships `php` alone (the board text "two grammars" is not what the code does: check which grammars the built-in `parse` really asks for
  before shipping any). (2) Names that are not imports (PHP functions and same-namespace classes; PHP namespaces are NOT folders, so `packageScope` does not
  fit) go to the resolver as private specs with `byResolver: true` (`class A\T`, `function A\f`, `function f @ NS`), as C# does for `type T`. The resolver answers
  from composer PSR-4 first, then from a lazy text scan of the repo's PHP files that names candidates, and parses only those candidates (through
  `host.parseWithGrammar`, freeing each tree) to be sure the name is declared at the top level of the file. (3) The built-in resolver then takes a `parse`
  argument like Rust's (`createPhpResolver(repoRoot, files, parse)`). (4) Instances are named as written, with the `$` (`$o.m`, `$this->repo.m`): a
  variable named like a JS global (`$process`, `$console`) would otherwise be judged external by the judge's `GLOBALS` list. (5) The corpus of odd files in `Document/Test Runs/2026-12-03-Input/b541/corpus/<lang>/` makes a cheap extra parity input, but `git archive Project` has no `Document/`: copy the small ones into the pack's `test/fixtures/` (PHP: `odd/`). Two of its files (20000 nested blocks, a 50000-term expression) overflow the stack of the shared `collectImports` walk, in the built-in and the pack alike. (6) `JSON.parse` of composer.json is the one `.parse(` the
  source-contract test must allow.
- **Swift (b1065) additions.** (1) A language with no calls reader (Swift until LG-4, b594) leaves `calls` out of the descriptor; the parity test asserts
  `calls` is undefined in both copies, so a calls reader added to one copy only fails it. (2) Copy the grammar from `Project/grammars/`, never from the npm
  package: `swift.wasm` there is the b1071 rebuild (scanner `calloc(1, ...)`); say so in `SOURCE.txt` (`patched:` line) and let `grammar.test.ts` check it. Take
  only files that parse cleanly on the FIRST parse as repeat-parse samples (corpus `protocols_ext.swift` has 2 ERROR nodes on parse #1: a grammar limit, not
  the scanner). (3) The corpus file with 2000 nested blocks overflows the shared `collectImports` walk in SOME runs (it depends on the stack depth at the call;
  `node --stack-size=300` makes it fail every time): the pack keeps a 500-deep copy instead. (4) A resolver that reads a manifest as text and parses nothing
  (Package.swift) asserts in `pack.test.ts` that the source never calls `parseWithGrammar` / `releaseTree`. (5) `c4mp languages add path:<pack> --yes` writes
  into the project that holds the working folder: run it with `--repo <scratch project>` (a folder with `.c4mp/`), or it edits this repo's own config.
- **C++ (b1064) additions.** (1) No pack API change was needed: `retryMacros` may be a function (b1172) and the core's grammar parse keeps the best
  of its retry texts, so the pack gives only the texts (`src/macros.ts`) and parses nothing itself; the pack test asserts no `parseWithGrammar` /
  `releaseTree` in its source. (2) `blankMacros` / `retryMacros` are consumed by `defineLanguage` and are not on the descriptor: the parity test
  reads them from `create(host)` and compares the retry texts with the built-in `cppRetryTexts` per input, plus the parse error count of the kept tree.
  (3) A pure core helper the built-in imports (`blankMatches` of `define.ts`) is copied into the pack, not added to the host. (4) The real-repo
  proof is a pair of `snapshot` runs (built-in vs `C4MP_BUILTIN_LANGUAGES=typescript --lang path:packs/cpp`, separate `C4MP_CACHE_DIR`s): fmt and
  nlohmann/json differ only in `createdAt`. (5) A `directory` in compile_commands.json that is relative resolved against the process cwd (built-in and
  pack alike); since b1192 it resolves against the folder of compile_commands.json, and the `ccdb` fixture has relative ones.
- **C (b1366) additions.** (1) C and C++ share `src/cfamily/` (include rule, include resolver, `blankMatches`, `firstBranchOnly`,
  `dropDeadBranches`, `C_LIBRARY`). Packs cannot import each other, so the folder is copied byte for byte into both packs, and
  `test/cfamily-copies.test.ts` fails when the copies differ: edit both. (2) Two languages may list one extension: the optional descriptor
  field `yieldExtensions` (a subset of `extensions`) makes a language read that extension only when no other selected language lists it
  (C yields `.h` to C++). `handlerFor` is the one rule for scan, rename, edit and tests. (3) `resolverFacts` data is handed only to the resolver of
  the language that made it; tag the facts with `lang` anyway, and let the resolver parse a file that has none of its facts. (4) A test input
  that the golden picker must skip (a mixed C and C++ folder) lives outside `test/fixtures/`, for example `test/inputs/`.
