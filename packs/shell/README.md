# @c4mp/lang-shell

The Shell language pack for [c4mp](../../README.md): it teaches c4mp to read `.sh` and `.bash` files with the real bash
grammar (tree-sitter-bash 0.25.1). Shell is not built into the core: this pack is its only home (the golden
`test/golden/shshop.json` is the reviewed first output, there is no built-in handler to compare with).

## What it reads

| c4mp feature | What the pack gives |
|---|---|
| Outline | a `function_definition` -> function, named as written (`f() {..}`, `function f {..}`, `a::b`, `my-tool`), also inside `if`, `case`, `{ }`, `&&`; one inside a function body -> the nested list; top-level assignments (also `readonly`, `export`, `declare`) -> the `values` side list |
| Imports | `source x` and `. x`, outer quotes removed, also inside functions |
| Resolver | this file's folder: `${BASH_SOURCE%/*}`, `$(dirname "${BASH_SOURCE[0]}")` (also `$(cd ... && pwd)`); the same from `$0` only in a file that starts with `#!`; `$VAR/...` with `VAR` assigned once, at the top level of the file, to one of these; a literal relative path: the file's folder, then the repo root, exactly one existing file. `/...`, `~`, `$HOME` are external `system`; a path out of the repo is external `outside repo`; anything computed is unresolved |
| Rename | bash function names (`a::b`, `a-b`, `a.b`); the reserved words and the bash builtins are refused |
| Tests, runner | none: shell tests (bats, shunit2) are not run by c4mp |

Calls between functions are not read yet.

## Limits

- A script with no extension (only a `#!` line, git hooks) and dot files are not read: c4mp picks files by extension.
- `.zsh`, `.ksh`, `.bats` are not read (zsh syntax fails the bash grammar; bats `@test` is not bash).
- A sourced file with no extension is not read, so its `source` stays unresolved.
- The grammar reads two assignments on one line (`A=1 B=2`) and the next line as one command; the pack undoes this for the
  values (`A`, `B`, and what a `readonly` / `export` on that next line assigns).
- The resolver reads `VAR=` lines as text: any other write to the name in the file (`local`, `for`, `read`) makes the
  answer unresolved.

## Use it

```
c4mp outline scripts/deploy.sh --repo . --lang typescript,path:Project/packs/shell
```

or in `.c4mp/config.json`: `{ "languages": ["typescript", "path:Project/packs/shell"] }`.

## Folder

```
c4mp-pack.json      manifest (pack API 1, engines.c4mp >=0.13.0, grammar sha256)
package.json        npm package @c4mp/lang-shell (files: dist, grammars, c4mp-pack.json, LICENSE, README.md)
src/                TypeScript; kit.ts holds the only imports of c4mp (types, erased)
dist/               built by `npm run build` (git-ignored; `npm pack` runs it)
grammars/           bash.wasm, SOURCE.txt (what it was built from), the grammar's MIT licence
scripts/            build-grammar.sh: builds bash.wasm from the tree-sitter-bash npm package (not in the npm package)
test/               lang, grammar, pack-only, golden and package tests; fixtures/shshop, golden/shshop.json
```

## Build, test, pack

From `Project/` (needs `npm run build` of c4mp once):

```
cd packs/shell && npm run build        # dist/
npx tsc -p packs/shell/tsconfig.json   # typecheck
npx jest packs/shell
node scripts/language-golden.js --check --packs
packs/shell/scripts/build-grammar.sh --work <folder outside the repo>   # only when the grammar version changes
```
