# Contributing to C4MP

C4MP ("your crew, your map, your plan, in one camp") reads a repository and a folder of plain-text `.c4` plan files
and shows both as one zoomable map, so you can see where the plan and the code disagree. Thank you for helping.

## Build and test

You need Node.js 20 or newer. From the engine folder:

```
npm ci
npm ci --prefix editors/vscode   # the VS Code extension's types: the typecheck and its tests need them
npm run build        # tsc -p tsconfig.build.json
npm test             # jest
npm run typecheck    # tsc -p tsconfig.test.json (also checks the tests)
```

Run one test file with `npx jest test/<name>.test.ts`. Run `npm run cli -- <command>` to try the CLI from source.

## Code style

There is no separate formatter. The rules are what `tsconfig.json` enforces (`strict` is on) and what the existing
code does: follow the style of the file you edit. `npm run typecheck` and `npm test` must pass before you open a pull
request.

## Adding a language

A new language is a **language pack**, not a change to the core: the core reads only TypeScript/JavaScript, and every
other language (Python, Rust, C#, PHP, C++, Swift, Go, Java, Ruby) is a folder under `packs/<id>/` that becomes the npm
package `@c4mp/lang-<id>`. The full how-to, with the commands and the pitfalls earlier packs hit, is
`packs/TEMPLATE.md`; read it first. In short:

1. **Folder.** Copy `packs/go/` (a language with no built-in copy) or `packs/python/`: `c4mp-pack.json` (the manifest:
   name, version, `apiVersion`, `engines.c4mp`, `languages`, `grammars`), `package.json` (same name and version, no
   dependencies), `LICENSE`, `README.md` (what the pack reads), `src/`, `grammars/`, `test/`.
2. **Grammar.** Build the tree-sitter grammar to `.wasm` with the pack's `scripts/build-grammar.sh` (pin an exact
   package version; the build is byte-reproducible), keep `grammars/SOURCE.txt` and the grammar's licence, and put its
   sha256 in `c4mp-pack.json`. c4mp checks that hash on every load.
3. **Outline.** Functions, classes and methods (`Type.method`) with line ranges, through `host.createOutlineBuilder`.
   The pack's source reaches c4mp only through the `PackHost` it is given (`import type` of the core is fine; at run
   time it requires only its own files, `path` and `fs`).
4. **Imports.** The raw import lines (`host.collectImports`).
5. **Resolver.** Each import to a repo file, `external` or `unresolved` (`host.resolveKit`), reading the language's own
   manifests (`go.mod`, `pom.xml`, `Gemfile`, ...); a package that spans several files uses `targets`.
6. **Calls.** What a function calls, through `host.createCallsCollector`, plus the test cases, the test runner and the
   rename rules: every descriptor field in `packs/TEMPLATE.md` section 4.
7. **Tests.** `lang.test.ts` (each construct, with a "must not match" row), `grammar.test.ts` (loads the wasm, parses
   the fixtures many times), `pack.test.ts` (manifest, hashes, what `dist` requires, the `npm pack` contents). A
   language that is also built in (the six of the transition release) has `parity.test.ts` and `pack-only.test.ts` in
   place of `lang.test.ts` and `grammar.test.ts`: the pack must give byte-equal output to the built-in copy.
8. **Golden.** A small fixture repo under `packs/<id>/test/fixtures/` and its reviewed golden under
   `packs/<id>/test/golden/`; `node scripts/language-golden.js --check --packs` and `test/language-golden.test.ts` read it
   through the pack alone.
9. **Build and run.** `node scripts/build-pack.js packs/<id>`, `npx tsc -p packs/<id>/tsconfig.json`, then
   `npx jest packs/<id>` and the full `npm test`.
10. **Release.** `packs/RELEASING.md`: bump the version in both manifests, then `node scripts/release-packs.js --only <id>`
    (dry run) and `--yes` to write the tarball and the release manifest. The script never publishes; a maintainer runs
    the `npm publish` command it prints.

Try a pack in a project without publishing it: `c4mp languages add path:<folder> --repo <project>` (or
`--lang typescript,path:<folder>` for one run), then `c4mp languages check --repo <project>`.

## Adding a color theme

C4MP has three theme choices today: System, Light and Dark. There is no setting to pick your own colors yet, so a new
theme is a small change to the viewer. Open an issue first with the name and the main colors, then:

1. **Colors.** All colors are named values at the top of `viewer/style.css` (`--c1`, `--accent`, `--ink`, `--panel` ...).
   Copy the whole `:root[data-theme="dark"]` block, put the copy right after it, and give it your theme's name:
   `:root[data-theme="<name>"]`. Change the values only; keep every name. The map, the board and the screens all read them.
2. **Choice.** Add `['<name>', '<Label>']` to the `theme` options in `viewer/settings.js`.
3. **Check.** Text must stay easy to read on every background. Look at the map, the board, the input/output view and the
   storage view with your computer in light mode and in dark mode, and add screenshots to the pull request.

## Plan first

C4MP plans its own architecture in `.c4` files. Before you add a new file or function, add it to the plan as planned
and link it after you build it. The format is in the plan standard (`docs/PLAN-STANDARD.md`) and `c4mp guide c4`. Small fixes need no plan change.

## Sign off your commits (DCO)

We use the Developer Certificate of Origin (https://developercertificate.org). Sign every commit with
`git commit -s`, which adds a line `Signed-off-by: Your Name <you@example.com>`. By signing off you certify, in short:

1. You wrote the change, or you have the right to submit it under this project's open source licence.
2. Or it is based on earlier work that carries a compatible open source licence, and you have the right to pass it on.
3. Or it was given to you by someone who certified 1 or 2, and you did not change it.
4. You understand that the contribution and your sign-off are public and kept with the project.

A forgotten sign-off on the last commit: `git commit --amend -s`. On several commits:
`git rebase --signoff <base>`.

## Pull requests

Branch from the latest `main`, keep a pull request to one topic, describe what and why, and say how you tested it.
Be kind: see `CODE_OF_CONDUCT.md`. Report security problems privately: see `SECURITY.md`.
