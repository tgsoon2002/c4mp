# Changelog

What changed in each c4mp (formerly c4pm) version: new features (Added), changed behaviour (Changed) and bug fixes (Fixed).
Newest version first. Dates are release dates (YYYY-MM-DD).

Versions 0.1.0 to 0.8.1 were written down afterwards (2026-11-10) from the roadmap, the git history and the board.
They list the main points of each version, not every change.

## Unreleased

### Fixed
- Linux: `serve`, `watch` and the language server saw a file that c4mp writes by replacing it (board, plan, release marks) only the first time; later changes did not rebuild the page. Node's recursive file watch is native only on macOS and Windows; on Linux c4mp now watches each folder on its own.

## 0.15.0 (2026-12-27)

### Added
- Release view (b1373: b1413, b1400-b1412): what was released, what is planned and what is ready on the current branch but not released. `c4mp release list` and `release show <version|next|b<id>>` (`--json`), `release mark <release> <item|target:<id>> <in|skip|clear>` (dry run unless `--yes`; one line in `plan/release-marks.txt`), MCP tool `release_list`, and a **Releases** tab in the board drawer of `serve`, `view`, C4MP Lite (read on the first open, at most 3 GitHub requests) and VS Code; `serve` marks items in or skip from the page. Reads the release notes file (Keep a Changelog headings and variants), the `releases` board, git tags and the branch; config key `releases` (`notes`, `board`, `tagPattern`, `url`, `targets`). See `c4mp guide ai`, "Releases".
- Bug reports (Phase 33, b770-b777): `c4mp bug-report [--out <file>] [--json] [--issue]` prints a report the person reads before sharing (c4mp version, Node, OS, the last internal error with a redacted stack, config key names, repo counts; no source text, no paths outside the repo, no env values; tokens, emails and URL passwords it recognises are removed. The error message and stack can still name a file of the repo, and a secret written inside an error message is not always caught, so read the report before you share it) and saves it as `reports/<date>-<n>.md` in the project data folder; `--issue` adds a prefilled GitHub issue link that the person opens (c4mp sends nothing, opens nothing). An internal error now ends with `c4mp <version>: internal error: ...` and is kept in `data/last-error.json`. The map page shows `c4mp <version>` in settings and a Report a problem row (text first, Copy, Download .txt, no network). MCP gets the read-only tool `bug_report`, and MCP failures start with `c4mp <version>:` / carry `version`. New "Reporting a problem" in `c4mp guide ai` and "If something goes wrong" in the README.
- Shell language pack `@c4mp/lang-shell`, part 1 (`packs/shell`, not on npm yet: `c4mp languages add path:<folder>`) (b1370): `.sh` and `.bash` files with the real bash grammar (tree-sitter-bash). `outline` lists functions (with those nested inside them) and top-level variables; `source x` and `. x` lines are imports, resolved to a file of the repo when the path is literal or built from the script's own folder, and left unresolved when it is computed. Not read yet: calls between functions (`calls`, `callers`), scripts without the `.sh`/`.bash` extension, `.zsh`, `.ksh`, `.bats`.

### Changed
- C4MP Lite saves no tokens (b1336): a pasted token lives in the page's memory for the visit only; a token an older Lite kept in the browser is deleted on first load. Paste one or more tokens (each shows its GitHub login), pick a repo from the merged list of what they reach (newest push first), filter it as you type, or search GitHub with Enter or "Search GitHub"; a repo without a plan says "no plan here". While a token is held the page does not reload by itself: a newer commit is offered by a button. A view in its own window holds no token.

### Fixed
- C4MP Lite: a plan kept on the device that was read with a token is shown only after GitHub confirms the current token can read the repo (one request). Before, anyone on the same computer who typed any well-formed token saw the kept copy of a private repo (b1336, b1331).

## 0.14.0 (2026-12-26)

### Docs
- New guide topic `c4mp guide lite` (`guide/lite.md`): what C4MP Lite reads (only the `.c4mp` folder, found by itself; branch list in settings), what it does not do (no code scan, read-only), the fine-grained read-only token (why, how to make one, kept in this browser until Forget token), the layout and Check for new commits (b1272).
- `c4mp --help` and the AI guide open with a Most used list (show, outline, find, refs, search, callers, edit, check, board, plan show). A table maps "I want to ..." to the command. Every CLI command is named in `guide/ai.md` (b1303). Help sent through a pipe (`c4mp --help | less`) is no longer cut off at 8 KB.

### Added
- C language pack (`packs/c`, `@c4mp/lang-c`, not on npm yet: `c4mp languages add path:<folder>`) (b1366): `.c` and `.h` files with the real C grammar (tree-sitter-c 0.24.1). Outline: functions, struct / union / enum types, typedefs, function-like macros, and top-level variables as values. `#include` imports and the C-family include resolver (shared with the C++ pack in `cfamily/`, kept equal by `test/cfamily-copies.test.ts`). A macro retry drops `#ifdef __cplusplus` branches and blanks signature macros. Calls are traced by the function name through the header that declares it; function pointers and macro bodies are not traced. `Makefile` and `meson.build` count as container manifests. `c4mp edit rename` is on for C functions (proven callers only).
- C calls and function-name answers in the C pack `@c4mp/lang-c` (b1366, C4): `calls`, `callers` and `refs` read C. A call `f(x)` reaches the one definition the compiler and linker would find: a definition in the file or the files it includes (static ones too), else the one `.c` that defines the name and includes a header that declares it; two candidates stay unresolved. C library names are external; calls through function pointers, ALL_CAPS macro calls and calls written in macro bodies are not resolved. Side effect: C now has `identifier` and `calls`, so `c4mp edit rename` is on for C functions (proven callers only), as for PHP after b594.
- C4MP Lite opens at once from a copy kept on the device (b1331): the last six plans opened are kept in this browser (IndexedDB; the token never is). A kept plan draws straight away, then GitHub is asked only whether the branch moved (one cheap request with an ETag): when the page opens, when you come back to it, and every minute with a token (every five minutes without). A newer commit is read in the background and shown once the page has been left alone for 15 s, or at once from the toast. Forget token also clears the kept copies. Right after a plan is read from GitHub, Lite does not ask for the branch again (one request saved of the 60 an hour without a token).
- C4MP Lite has a calm space-art background (b1332): slow connecting dots in the promo page's mint and ember behind the map. Settings, Background: Space art on or off, kept on the device. It is a still frame when the device asks for reduced motion, stops when the page is hidden, and draws at most 30 frames a second.
- Viewer: a page can set the CSS variable `--map-bg` to a see-through colour so a background shows through the map; without it the map is filled with `--panel2` as before. Only Lite sets it.
- `c4mp board renumber <id> [new-id] [--board B]` (b1321): changes an item id and every `parent` and `dependsOn` that names it (new id left out = the next free one); mentions of the old id in text are listed, not rewritten. With `--board` (or by default the later copy) it also repairs a `board.json` that uses one id twice after a merge. `c4mp check` reports such a file as a critical `board-duplicate-id` finding that names both items and the fix command (a duplicate BOARD id stays a `board-parse` warning).
- `c4mp update [--yes] [--check]` replaces the single-file binary with the newest release (b1320): one anonymous GET to the public releases page, a download for this platform checked against `SHA256SUMS`, then the new binary's own `install --yes --old backup` (the old copy stays as `c4mp-<version>`). Copies from brew, scoop or npm print their own update command; on Windows it prints the file to download. `c4mp --version` adds a second line when a newer release exists (terminal only, at most once per 24 h; off with `C4MP_NO_UPDATE_CHECK=1`, the setting `updateCheck=off`, `CI`, `--json` or `C4MP_USER_DIR=off`).
- The lite page has a new layout at every width (the serve page and the viewer are unchanged; the phone rules of b1315 and b1317 now apply to the lite page only) (b1319): the top bar keeps the logo and name, a Tree button (shows or hides the architecture tree), the settings gear, the view switch and search. The loaded commit and time, Check for new commits, Other repo and Forget token are in the settings panel, in a Repo section, with a Branch list; the map info (the old (i) button) is in the same panel as "About this map". The edge buttons (left, right, bottom) are gone. The board drawer always shows a 34 px strip ("Tasks" and the board name): tap or drag up opens it, drag down or tap closes it; no minimize or close button. Timeline, Kanban, List and Dashboard are one button with a small menu. One click or tap only selects a box or a card; a double click or tap opens a preview sheet at the bottom (about 1/3 of the window, drag its handle up for full height, down or Esc to close, "Zoom in" for a box with children).
- The lite page's Branch list (settings, Repo section) lists the branches of the repo (`listBranches`, `GET /repos/{owner}/{repo}/branches?per_page=100`, one request when the panel opens), marks the default one, and opens the chosen one with the view kept. The form has no Branch and Folder fields: it opens the default branch and finds the `.c4mp` folder by itself (none: "no plan" error; one: used; several: a picker, the choice goes into the address as `&folder=`). Links such as `#gh=owner/repo@branch&folder=` still work. `build-web.js` allows the exact token how-to address (b1319).
- The lite page and the viewer work on a phone (window 700 px wide or less; a wider window and the serve page look as before): the top bar wraps, the left tree and the right panel are full-width sheets over the map (shut at the start, one at a time, a close button; a tap on a box or a board card opens the right one), tap targets are 40 px, Kanban columns scroll sideways and snap, the form fits (b1315).
- The board drawer is taller (56% of the map column, 66% on a phone), its top edge is a 14 px strip with a handle that a finger or a mouse drags, and it may take 90%. The board picker has "Show archived": the boards marked archived (phase boards that are over) are listed with "(archived)"; the choice is kept in the browser (b1315).
- The lite page shows the loaded commit in the header (short sha and commit time) and has Check for new commits: one `head()` of the branch, "Up to date" when the sha is the same, otherwise it reads the plan again and reloads this address so the view and selection stay (b1312).
- `c4mp refs .ad-box`, `refs "#main"`, `refs "[data-ad-id]"` (and MCP `refs`): every place of a CSS class, id or data- attribute in css/scss/less, html and templates, JSX and JS/TS (HTML in strings, classList, querySelector, closest, getElementById, setAttribute, jQuery, dataset.adId). No code scan. A css selector is `definition`, the rest `use`; each site says `via`. Names built from parts (`'ad-' + size`, `` `ad-${size}` ``, SCSS `&-box`) and other whole-word uses are listed as not proven (b1305).
- `c4mp edit rename .ad-box ad-card`, `edit rename "#main" hero`, `edit rename "[data-ad-id]" data-ad-key`: rename a CSS class, id or data- attribute at every place `refs` proves, in css, html, templates, JSX and JS strings (`dataset.adId` becomes `dataset.adKey`). The sign may be left out of the new name. Places that are not proven (comments, names built from parts) are never edited; they are listed as `check by hand: file:line`. Refused when the new name is already used or is no valid name, or when an edit adds a parse error to a JS/TS/PHP file; written all files or none; the plan is not touched (b1311).
- `c4mp edit replace-text <old> <new> [--word] [--ignore-case] [--ext .css,.html] [--path <folder or file>]...`: replace a literal text in many files (CSS classes, prefixes, data- attributes, labels). Same files as `search`; dry run unless `--yes` (all files or none). Case-sensitive by default. `--word` is the same rule as `search --word`. A path that matches no file, an empty old, old equal to new, a line break, nothing found, or a replace that adds parse errors is refused. MCP has no edit tools (b1302).
- `c4mp search` whole-word (`--word`), per-file counts (`--count`), file names (`--files`), and several texts as OR; MCP `search` has the same (`word`, `count`, `files`, optional `any`). `--word ad-box` does not match `ad-box-large` or `my-ad-box`; `--word ad` still finds `ad` in `ad-box`. `--count`/`--files` count every hit (not cut by `--max`) and `--json` is `{files:[{file,count}], total}` (b1301).
- `c4mp refs <name> [--kind import|call|use|definition]` and MCP tool `refs`: every place a function or method is defined, imported, called or passed as a value. Untraced same-name sites are listed separately and not counted. Use refs before renaming; `edit rename` to rename (b1296).
- `c4mp refs` also answers for top-level values, classes, interfaces, types and enums of TypeScript/JavaScript and Python, through aliases, namespace imports and re-exports (`export { X as Y } from`, `export * from`, a Python `__init__.py`). New kinds `type` and `export`; `target.kinds` says what the name is. Another language answers `refs for a <kind> is not supported for <language> yet` (b1298).
- `c4mp edit rename` renames top-level values, classes, interfaces, types and enums too (TypeScript/JavaScript and Python), in every file `c4mp refs` proves, also behind re-exports; plan links and test cases of a class's methods follow. It refuses when the new name is taken in a touched file, a local would hide it or the file uses it for a global; it notes the old name left in code it cannot prove (`check by hand: ...`) and names other projects can import. `typeof fn` in a type is now renamed (and listed by `refs`) with its function. A function with a type of the same name in one file is refused: before, the type was left behind (b1300).

### Changed
- `.h` goes to C++ when both `c` and `cpp` are selected (either order); with `c` alone it is read as C. New optional descriptor field `yieldExtensions` (an extension a language reads only when no other selected language lists it); with no language setting it, `handlerFor` gives the same result as before. A resolver now gets scan facts only of the files its own language read. The C++ pack moved its shared include and preprocessor code to `src/cfamily/` (pack 0.1.5, no change in output).
- Extra words after a command's operands are now a usage error (exit 1) instead of being ignored (b1095).
- When `C4MP_...` and the old `C4PM_...` environment variable both exist and differ, `C4MP_` wins with one stderr note; an error about a bad value names the variable that was read (b1109).
- An internal error prints two lines, `c4mp <version>: internal error: <message>` and `please report it: <issues page> (version <version>)`; the stack only with `C4MP_DEBUG`. The error is kept, with tokens and paths removed, as the last error (in the project's data folder, else the personal folder), for the coming bug report command (b771, b772, b776).
- The map in the viewer and Lite draws only when something changed: the glow runs only while one is visible and for 3 s after the last input, and a hidden tab draws nothing (b1248). Text widths are measured once and kept (b1246).
- Parse cache format 23: each entry is kept as its own JSON bytes and parsed only when it is used. A warm `c4mp find` on this repo went from 1.29 s / 417 MB to 0.99 s / 265 MB (b1324).
- The Python language pack (`@c4mp/lang-python`) is in step with the built-in reader: `from pkg import mod` submodules (b1306) and the names that `refs` reads (`nameRefs`, b1297). The pack host passes `ownRefNames` to a pack (b1306).
- Cloud sessions (Claude Code remote) can work on this repo: a SessionStart hook (`.claude/remote-setup.sh`) installs `c4mp` (and the old name `c4pm`) into `~/.local/bin`, the repo `CLAUDE.md` holds the rules for such a session, the c4mp skills are in `.claude/skills/`, and `c4mp mcp` reads `--repo Project`.
- The lite page tab is "C4MP Lite", then "C4MP Lite: owner/repo" when a plan is open. The form has How to get a token under the Token field (b1318).
- On a phone, the lite header keeps the loaded commit, Check and Other repo on one row (short labels), the commit time is a short local time, and the level chip does not overlap the map buttons (b1317).
- The lite page keeps a GitHub token in this browser until you press Forget token (`localStorage`, not only this tab). It still goes only to GitHub. Do not use this on a shared computer (b1309).

### Fixed
- `c4mp edit rename` of a C function works (it said `cannot find the name of <f>`), and renames its prototypes too: in the headers and in the files that call it. Another function of the same name with its own header is not touched. Free C++ functions in a `.cpp` file are renamed now too. Function-like macros are still refused (b1381).
- `c4mp edit rename` of a C function that is also passed as a value (`run(on)`, `callbacks[i] = on`, `&on`) renames those uses too, also in a file that only passes it on, and the prototypes that file sees. Before, it renamed only the definition, prototypes and calls, listed the rest as "other mentions", and the code no longer compiled. When a parameter, local or macro of the same name may hide the function where it is used, the rename refuses with the list of those places and writes nothing. In a language whose name scopes it does not read yet (C++, Rust, Go and the other languages without name references), a function passed as a value refuses the rename the same way (b1385).
- CSS `refs` and `edit rename` read JSX right after `return`, `yield`, `await`, `default`, `case`, `else` and the like; before, such a class was only "not proven" and a `data-` attribute was missed (b1382).
- `c4mp refs`, `callers` and `edit rename` follow a top-level function through `export { f } from`, `export { f as g } from` and `export * from`, as they do for values and classes (b1383). Before, those sites were "not proven" or missing from both lists, and a rename behind `export *` wrote code that no longer compiled. A re-export the rename cannot follow (`export * as ns from`, a module the scan did not find) now refuses the rename with the list of those lines; nothing is written.
- Lite on a phone: the board view menu (Timeline, Kanban, List, Dashboard) no longer runs off the right edge of the window, so Timeline can be opened from List (b1379).
- Lite: the "New commit ... is ready" message sits above the Tasks strip and stays on one or two lines on a phone (b1380).
- C4MP Lite: a double tap works on a phone, on the map and on the board. A finger tap may move up to 10 px; two taps within 450 ms and 40 px are a double tap; on the board two taps on the same item within 450 ms open it (a phone sends no double click).
- C4MP Lite on a phone no longer stops with "could not be read (status 200)" when GitHub's answer for a big file breaks off: such a read is tried up to two more times.
- A file error from the system (permission denied, read-only, disk full, a folder where a file was expected) reads `cannot write <path>: <reason> (CODE)` instead of Node's raw message, and `board set --yes` no longer prints a preview before a write that then fails (b1114, b1097).
- A write error on stdout other than a closed pipe is one stderr line and exit 1, with no stack (b1099).
- A config file whose top level is not a JSON object, a folder in its place or a file that cannot be read gets a clear error (b1108).
- MCP answers a request line that is too long with that request's own id instead of `null` (b1117).
- `plan add` of an IO part whose name starts with a dash: the unknown-option error says how to pass it (`--` or `--title`) (b431).
- Folder mode: a scanned container takes a plan title only from a container of its own system (b921), takes no id from a container another plan system holds (b1326), and tests attach only through its own plan system (b1236).
- The IO frame header width is measured with the font it is drawn in; the estimate is only the lower bound (b1294).
- A board item id used twice after a git merge is no longer silent (b1321): `c4mp check` ends with a critical finding (it was one generic `board-parse` warning, exit 0) and `board renumber` repairs the file, which no board command could open before.
- The parse parity golden (`test/golden/parse-native-0.21.json`) was rewritten with `C4MP_WRITE_PARSE_GOLDEN=1`: only `nameRefs` and `importNames` were added, all else is equal. TypeScript and Python files keep `nameRefs: []` when there are none ("absent" means the language does not record them) (b1314).
- `c4mp edit rename` of something a CommonJS file exports (`module.exports = { add }`, `exports.add = add`) renames the export key as well: before, the importers got the new name and the key kept the old one, so the code broke (b1300).
- Python `from pkg import mod` (also `from . import mod`, `from .. import mod`, `as m`, and a package without `__init__.py`): `mod` is the file `pkg/mod.py` unless `pkg/__init__.py` binds `mod` itself. `mod.go()` is now a proven call, `refs` finds `mod.LIMIT` and `mod.Box()`, tests attach through it, and the import also points at `pkg/mod.py`: a map of a Python project can show more arrows than before. `from . import X` of a name in `__init__.py` is followed as that name, and `from . import mod as m` is no longer missing from the imports (b1306).
- `c4mp callers` (and the MCP tool) no longer hides a function that is passed as a value (`items.map(fn)`): it adds `also used without a call: n (passed as a value or exported; see c4mp refs)`, in JSON the new field `otherUses`. The callers list itself is unchanged (b1299).

## 0.13.0 (2026-12-16)

0.12.0 was never published: if you come from 0.11.0, read its section too.

**Languages:** the single-file programs and the release zip read Python, Rust, C#, PHP, C++ and Swift, as in 0.11.0 (0.12.0, never published, did not). These six move to language packs in a later release; there is nothing to do now.

### Docs
- The AI guide's tests section (and its Document copy) said PHP test cases attach by the imports of their file: since b594 they go by their calls, like Python, Rust, C# and the Go, Java and Ruby packs (checked on the phpshop, goshop, javashop and rubyshop fixtures), and with b594 C++ and Swift too (cppshop, swiftshop): only a whole-file case or a helper without calls goes by file imports. The limits list says only TypeScript/JavaScript mocks are read (b1203).
- Languages and language packs in one place (b1068, LP-11): the AI guide (and its Document copy) has a new section "Languages and language packs" in section 4 (which languages are built in, which are packs, the transition release, `c4mp languages add` / `list` / `check` / `remove`, `--lang path:<folder>`, `.c4mp/languages.lock.json`, what each language reads, the known grammar gaps, and for pack authors `packs/TEMPLATE.md`, `packs/RELEASING.md`, `scripts/release-packs.js` and `C4MP_BUILTIN_LANGUAGES`) in place of the language paragraphs spread over the command intro; the call-graph limits now say PHP and the Go, Java and Ruby packs trace calls (only C++ and Swift do not). The README and the public README have a Languages section (which languages, how to add one, what the transition release means); CONTRIBUTING "Adding a language" now means writing a pack (grammar, outline, imports, resolver, calls, tests, parity/golden, release) and points at `packs/TEMPLATE.md`; the `.c4` guide's language list says which ids are built in for this release.
- `--lang` help names the `path:<folder>` pack source and says that a pack for a built-in language id replaces the built-in copy during the transition release (b1202).
- The AI guide's language section names the Go, Java and Ruby packs (`--lang path:<c4mp>/Project/packs/<id>`): what each reads, its containers, default ignores and test cases, and the known grammar gaps (Go 1.26 `new(expr)`, Ruby special-global symbols) (b1133).
- Plan standard 1.14 (`acknowledged.json`, caches outside the repo, `shared-auto` through unclaimed files and `unverified` `unassigned-code`, elements under an external, opt-in `link-drift`) with new corpus cases (`valid/20`, `invalid/25`, `ack/`); the guides list the project files and the parse cache, externals and the ownership messages, and the AI guide has one worked run: `plan suggest` -> review -> `plan apply` -> `check --link-drift` -> `ack` (a `link-drift` ack reads as stale in runs without `--link-drift`: re-word the description instead).

### Added
- VS Code extension: the setting `c4mp.autoStart` (default on), also the switch "Start by itself" in Settings and tools. Off: no c4mp program runs until you press Start or use a C4MP command, and that start counts for this window only (b1286).
- `c4mp serve --stop [--repo <path> | --all] [--idle <hours>] [--yes]`: stops a running serve through its keyed local address; dry run unless `--yes`, never kills a process. A serve of 0.11.0 cannot be stopped this way; the command says how to stop it by hand.
- Several systems of your own (`system` in the plan) stand side by side at C1, open at Fit; arrows between two of them go over the ones in the middle, and Edit layout can move them (b1154-b1157, b1162, b1163).
- C++ and Swift calls (b594, LG-4; built in and in the packs `@c4mp/lang-cpp` 0.1.2 and `@c4mp/lang-swift` 0.1.1, identical): `calls`, `callers`, the test attachment and `edit rename` now see C++ and Swift call sites. C++: free functions (own, `ns::f`, `::f`, `using`), `T::m()`, `x.m()` / `p->m()` of typed receivers, `this->m()` and member calls, constructors; a name of another file is answered from the translation unit (includes plus the `.cpp` of each header). Swift: functions, `self.m()` / implicit self, typed receivers, `T.m()`, initializers (`T.init`), `Module.f()`; a name of another file is found in the other files of the same module (package scope by folder). On fmt 14,782 call sites (28% to a repo function, 10% external), nlohmann/json 53,626 (13% / 12%), flatbuffers Swift 7,134 (22% / 7%; its library sources 29% / 22%). Parse cache format 17.
- Pack release script `node scripts/release-packs.js [--only <pack>] [--out <dir>] [--offline] [--yes]` (LP-10, b1067): for every folder under `Project/packs/` (no fixed list) it checks the grammar sha256 against `c4mp-pack.json`, refuses a version already in the release manifest or on the npm registry (before any test or tarball), runs the pack's tests, builds and `npm pack`s it, and reads the tarball back: sha512 integrity as npm writes it, packed and unpacked size, file count (each equal to npm's own report), grammar sha256 and licence notice inside. Dry run by default; `--yes` writes the tarballs and `release-manifest.json` into `Release/packs/` and prints the `npm publish <tarball> --access public` commands for K; it never publishes. How to release: `Project/packs/RELEASING.md`.
- New language pack `@c4mp/lang-swift` in `Project/packs/swift/` (load it with `--lang path:Project/packs/swift`, or `c4mp languages add path:Project/packs/swift --yes`): the built-in Swift reader (outline, imports, the Package.swift target resolver, XCTest / swift-testing cases, the `swift test` runner) as a pack with the b1071 `swift.wasm` (tree-sitter-swift 0.7.1, as b159 decided), byte-identical to the built-in on the Swift fixtures and on flatbuffers (108 Swift files). The built-in Swift stays until LP-9 (b1065).
- New language pack `@c4mp/lang-cpp` in `Project/packs/cpp/` (load it with `--lang path:Project/packs/cpp`): the built-in C++ reader as a pack, the b1172 macro retry and class recovery included, byte-identical on the C++ fixtures and on fmt (73 files, 5,624 elements) and nlohmann/json (598 files, 7,168 elements) (b1064).
- `c4mp board quick-add <file|-> --yes --commit [message]`: quick-add commits the board file ALONE after the write too, like the other board write commands (generated message `c4mp board quick-add items.txt (new b12, b13)`, `stdin` for `-`; refused without `--yes`; `--json` adds the `commit` object) (b1166/b1163 follow-up).
- `--commit [message]` on every board write command (`add`, `add --from-file`, `set`, `link`, `unlink`, `remove`, `move`, `create`/`init`, `rename`, `archive`, `unarchive`, `delete`, `group add|remove|order`, `docs rename`, `apply`): after the `--yes` write, the board file ALONE is committed (`git add` + `git commit --only` of that path; other changes in the work tree, staged or not, stay as they are; git hooks run). The message is the one given, else made from the command, what it named and the new ids (`c4mp board set b3`, `c4mp board add "Fix header" (new b12)`); text prints `committed: <sha7> <message>`, `--json` adds a `commit` object. Refused without `--yes`. The write always stays: when the commit cannot be made (no git, not a work tree, a hook refuses) a `warning:` goes to stderr and the exit code is 1; nothing to commit is a note, exit 0. Never pushes (b1166).
- Start a board in a new repo in one step: `c4mp board init <id> [--name <text>] --yes` (alias of `board create`) makes `.c4mp/` when the repo has none and the empty board, prints the file it wrote and the next commands (`board add --board <id> ...`, `board list`). `board list` / `show` / `tree` with no board file, and a write with no open board, now point to `board create <id>` instead of a temporary `board add` (b1165).
- Default repo from `C4MP_REPO`: without `--repo` every command (and `c4mp mcp`) uses the folder `C4MP_REPO` names (old name `C4PM_REPO`), else, as before, the folder that holds `.c4mp` above the working folder; an explicit `--repo` always wins. Set it once per shell or worktree instead of typing `--repo` on every call. When it names another repo than the working folder is in, one stderr note says `note: using C4MP_REPO=<path> ...`; a `C4MP_REPO` that is not a folder is refused naming the variable (`error: invalid: C4MP_REPO is not a directory: <path>`), exit 1. No remembered "current repo" file: hidden state could point an agent at the wrong board (b1164).
- New `c4mp board quick-add <file|-> [--board B] [--kind K] [--yes] [--json]`: many items from plain lines, no JSON. One item per line, `title | owner | priority | depends` (fields after the title optional, an empty field not set; blank and `#` lines skipped); `depends` takes ids, `@prev`, `@<n>` (the item on line n) and `title:<text>`; a line indented 2 spaces is a child of the line above; `[bug]` before the title sets the kind, `- [ ]` is tolerated and `- [x]` makes the item done. Written by the `board apply` engine: one dry run, ONE write, all or nothing (a bad line is refused as `line N: <reason>`), a re-run adds nothing. Example: `printf 'Login API | K | high\n  Token refresh\nLogin page | | | @prev\n' | c4mp board quick-add - --board main --yes` (b1163).
- Config `linkDrift.followMoves` (default `false`): `check --link-drift` blames the plan files with `git blame -w -M -C`, so a `link` line moved or re-indented into another component or `.c4` file keeps the commit that set it instead of counting from the move. Off by default: on C4MP (667 links) the rule took 5.3-7.4 s instead of 3.1-3.9 s and found the same 35 drifted links at 100 lines (86 instead of 82 at 30) (b1170).
- New MCP tool `plan_suggest_links` (`element`, `top`, `min_score`, `ops`): the link suggestions of `c4mp plan suggest [element] --json`, or with `ops: true` the `plan apply` ops file of `--ops`, the same objects as the CLI. Read-only; it takes the code from the MCP server scan session, so it does not scan again (b1170).
- MCP `check` takes `link_drift: true` (default `false`): it also runs the git rule `link-drift`, as `c4mp check --link-drift`, and its `acknowledged.json` entries are counted (acknowledged or stale) instead of not checked; with `group: true` the object adds `linkDrift` (`{checked, note, ms, findings}`). Without it the answer is unchanged (b1170).
- `c4mp board add` names items whose id you do not have: in `--from-file`, `parent` and `dependsOn` take `"@ref"` (an item of the file with `"ref"`), `"@prev"` (the item just before) or `"title:<text>"`; on a single add `--parent`/`--depends` take `title:<text>` (the ONE item with that title, trimmed, any case; none or several are refused with the candidates listed). A single add refuses `@prev`/`@x` with a pointer to `--from-file` and `board apply`: one item per call has no earlier item, and guessing "the newest item on the board" could silently pick someone else's. `board apply` adds take `title:` too; one ref resolver (`src/board/refs.ts`) serves board apply and `--from-file` (b1162).
- New `c4mp board docs rename <old> <new> [--yes] [--json]`: after a document or a folder is renamed, every item's `docs` entry with path `<old>` becomes `<new>` (a folder: every path under it; path-segment aware, so renaming `docs/a` never touches `docs/ab.md`), on every board, archived too. The dry run lists each item `old -> new`, `--yes` writes once through the guarded board writer; a note when `<new>` is not on disk yet (not a refusal). Also op `docs-rename` (`old`, `new`) in `board apply` (b446).
- New `c4mp plan suggest [element] [--top <n>] [--min-score <n>] [--ops | --json]`: link candidates for the plan elements that have no link (containers, components, planned code), or for one element, each with a score from 0 to 1 and the reasons (name match, paths in the description, children's links, parent scope, imports). Read-only, one scan. `--ops` prints the best candidate per element as a `plan apply` ops file, so accepting is `c4mp plan suggest --ops > links.json && c4mp plan apply links.json --yes` (or pipe to `plan apply -`). On C4MP itself, 29 unlinked elements, about 2.9 s warm (b332).
- New `c4mp check --link-drift`: the opt-in rule `link-drift` (info) asks git how much the code of each file or `path#name` link changed since the link was set (the commit of its `link` line, or of the element's `description` line when newer) and reports a link past `linkDrift.lines` lines added + deleted (new config key, default 100): the link or the description may be stale. A function link counts only its own lines (`git log -L`). No plan format change. Without git, outside a work tree or in a shallow clone: one stderr note, no finding. Without the flag nothing changes (C4MP's own check JSON byte-identical); on C4MP's own repo it adds 2.3 s for 623 links (DRIFT-1, b333).
- New `c4mp board apply <file|-> [--yes] [--json]` (alias `board batch`): many board changes from one JSON ops file `{ "schemaVersion": 1, "ops": [...] }` (op `add`, `set`, `link`, `unlink`, `remove`, `move`, `create`, `rename`, `archive`, `unarchive`, `delete`, `group-add`, `group-remove` or `group-order`, with the argument and option names of those commands) in one run: one dry run of the whole batch, then ONE atomic write of board.json through the guarded board writer, all or nothing. A bad op is refused as `ops[i]: <reason>` and nothing is written; an op already done is skipped with a note, so a re-run changes nothing. An `add` may carry `"ref": "x"` and later ops name the new item as `@x` (`@prev`: the add just before), so dependents of a new item fit in the same file. 17 ops on a 1169-item board: 145 ms instead of 650 ms as single commands (b442; b1162 for the batch case).
- New `c4mp board create <board> [--name <text>]`: an empty board with the default groups (Planned, In progress, Done), named `--name` or its id; no more temporary item to make a board. Refused for an id that exists (an archived one too, with the unarchive hint). In a repo with no `.c4mp/` yet the dry run says so and `--yes` makes it. `board rename <board> "New name"` takes the display name as a second argument (same as `--name`; the id and every item stay), and a missing board now names the closest id (`did you mean`) in rename, archive, unarchive, delete and group (b220).
- MCP `check` takes three optional arguments: `group: true` answers the findings grouped by file like the text check (`{rows, hidden, acknowledged, staleAcks}`), `include_acknowledged: false` leaves out the findings `acknowledged.json` covers, `all: false` leaves out the info findings. Without them the answer is unchanged, the same array as `c4mp check --format json` (FIND-4, b327).
- New `c4mp plan apply <file> [--yes]`: many plan edits from one JSON ops file `{ "schemaVersion": 1, "ops": [...] }` (op `link`, `unlink`, `set`, `add`, `relate` or `remove`, with the argument and option names of those commands) in one run: one plan load, one scan, one check, one atomic write, all or nothing. A bad op is refused as `ops[i]: <reason>` and nothing is written; an op already done is skipped, so a re-run changes nothing; `remove` may be part of a batch (the write gate lets exactly the removed elements go). Dry run unless `--yes`; `-` reads stdin. 50 link ops scan the code once and run the check twice (b325).
- `c4mp ack add|list|remove` and the ack file `.c4mp/projects/<id>/acknowledged.json` (committed, `{ "schemaVersion": 1, "entries": [{ "rule", "id" or "glob", "reason", "added" }] }`): acknowledged findings are counted on one line of `c4mp check` (`12 acknowledged in acknowledged.json`) instead of listed, left out of the header counts, `--fail-on`, `--format github`, `status` and the language server, and marked `"acknowledged": true` in `--format json` and MCP `check` (without an ack file the JSON is unchanged). Acking a critical finding needs `--force`; an entry that matches nothing is reported as a `stale-ack` info finding, a bad file as an `ack-file-invalid` warning. Acks are presentation only: the plan write gate still sees every finding (FIND-3, b326).

### Changed
- The live page keeps its layout when you open it again: the board drawer, the view and the tree tab are remembered per repo. A reload also keeps the selected card, the folded Kanban columns and Timeline lanes, and the drawer's scroll. A new serve link pasted into an open tab works at once (b1224).
- The VS Code extension starts by itself in a folder with a C4MP plan, also when the plan has no `config.json`; before, it waited until you opened its side bar (b1279, b1285).
- `c4mp migrate` also adds `projects/*/write.lock` to an older project's `.c4mp/.gitignore` when the line is missing (projects made before b1177): with the `.c4pm` move, or on its own (status `would-update` / `updated`, JSON field `writeLockIgnoreAdded`) when the folder is already `.c4mp` (b1186).
- The single-file programs and the release zip carry the grammars of Python, Rust, C#, PHP, C++ and Swift again, beside TypeScript/JavaScript, and so do their licence notices. 0.12.0 (never published) carried TypeScript/JavaScript only (b1156).
- A language that is not installed (`--lang go`) is refused with the way that works today: `language 'go' is not installed: add its pack with c4mp languages add path:<folder> (the c4mp packs are not on npm yet)`; before, the message named `c4mp languages add go`, which npm answers with 404.
- Python, Rust, C#, PHP, C++ and Swift move to language packs in a later release. They stay built in for this release and work as before; a command that reads one prints one stderr line per language: `python works as before in this release and moves to a language pack in a later release: nothing to do now` (not with `--json`; `C4MP_NO_NOTES=1` turns it off). To try a pack now: `c4mp languages add path:<c4mp>/Project/packs/<id> --yes`, or `--lang path:...` for one run: an installed pack for one of these ids (pinned in the lock, or named by `path:`) now replaces the built-in copy instead of being refused as a second `python`, and the line stops for it. `languages add <id>` and `languages remove <id>` accept the six ids; `c4mp languages list` shows each one still read by its built-in copy as `built-in (moving to a pack)` (`movesToPack: true` in `--json`). TypeScript stays built in (LP-9a, b1200; K's decision b1156).
- Rust: a function inside an inline `mod a { mod b { } }` is named by the module path, `a.b.f` (`tests.it_works`; types, methods and macros keep their names), in outline, find, show, calls and callers, and the test runner filter becomes `tests::it_works` (b1188). Calls follow the module: `f()` inside the mod, `a::b::f()`, `self::f()`, `super::f()` and `f()` after `use a::f` reach the function of that module instead of the first function of that name in the file (tauri: 23 test-module calls now reach the test module's own helper, 11 `super::f()` calls in test modules resolve that did not). The old plain name stays an alias: plan links, `show` and `edit` written `file#it_works` (or `file#f#2`) still find the function, so no plan migration is needed; calls from other files that reached it by the plain name still do. The parse cache is read again once (format 15).
- `c4mp view` writes a big map page (20,000 map boxes or more, about 2,500+ files) in a packed form: each box's field names are stored once, and the values the page can work out again exactly (bubble, size, grid position, scale, file, id, detail, line count) are left out; a small decoder in the page rebuilds the very same data before the viewer starts, so the page shows exactly what it showed before. The microsoft/TypeScript page goes from 66 MB to 25 MB, a 25k-file repo from 83 MB to 23 MB. Smaller pages are written as before, byte for byte. `C4MP_PAGE_PACK=1` / `0` turns the packed form on or off for every page (b574).
- Map note of a selected board item (dark themes only): the "Zoom to these c-items" button text is the dark ink of the other accent buttons (was white on the light-blue accent), like the item panel's zoom button (b350).
- The map draws an external that holds containers (an outside cloud provider with its services) as its own grey box beside our system, open at Fit, with its services inside it as grey dashed boxes; each relation from our containers to a service is its own arrow crossing between the two boxes (the example fixture: 5 services, 8 crossing arrows, was 3 arrows into one closed box). The services show no status pill and their tree rows take the external colour (K6). An external without containers, persons and other plan systems are placed as before (b330).
- Board List, Dashboard, drawer bar and item panel (dark themes only): overdue due-date chips, the Overdue / Blocked stat boxes and the overdue Due line use the shared danger colour (a step lighter red, dark text on the filled chips), planned and abandoned status dots and bars use the dark planned grey, and the pressed view tab and the item panel's Zoom to these c-items button have dark text like the other pressed buttons. Light theme unchanged; the four files now use the global colour tokens and shared classes (b349).
- Board drawer Kanban and Timeline (dark themes only): overdue and late chips, the overdue bar edge and the blocked mark use the shared danger colour (a step lighter red, dark text on the filled chips for contrast), and the pressed By phase / By group button has dark text like the other pressed buttons. Light theme unchanged; both views now use the global colour tokens and shared classes (b348).
- `check`: containers and components under an `external` (an outside system such as a cloud provider with its own services) are judged by their ancestry: they get no status finding (`missing-code`, `stub-in-done`, `late`, `planned-but-built`, `planned-not-built`, `planned-built-update-status`, `missing-signature`), are not counted by `plan-unmatched`, and their test blocks are not tests to write; their links are still checked. The app's own containers keep every finding (b329).
- MCP `check` and `status` no longer scan the code on every call: they use the scan the query tools already hold, and the server scans again only when a file changed; an edit of `.c4` plan files only reads the plan again. Same findings as before. On c4mp's own repo, a `check` call while nothing changed went from about 0.53 s to 0.15-0.23 s (SCAN-4, b322).
- `c4mp check` text output is quieter: the findings of one file with the same severity and rule share one line (`<file>  N findings: a, b, ...`), and info findings are hidden behind one summary line (`35 info hidden: planned-not-built x19, missing-store x9, ... - use --all to show`). The new `--all` shows them. The header still counts every finding; `--format json`, `--format github`, MCP `check` and `--fail-on` are unchanged (FIND-2, b323).
- `check`, `view`, `status`, `stubs` and the plan commands (`plan link`, `set`, `apply` ...) now read and write the same disk parse cache as the queries (your user cache folder, never the repo), so a second run on an unchanged repo skips parsing; the TypeScript import resolver also remembers each folder's tsconfig and its module lookups within a run. On c4mp's own repo (1094 files): `plan link` dry run 3.4-3.9 s cold, 0.8 s warm; `check` 5.9 s cold, 0.9 s warm. The cache file now carries a checksum: a damaged file is ignored and rewritten, with the same output as no cache. A new c4mp version, cache format or language pack version is a miss (b321).

### Fixed
- VS Code extension, map tab: the snapshot map now reacts to the editor (it ignored every message), the live map no longer misses its start message, and "Open in VS Code" in the panel opens the file without a question from VS Code (b1280, b1285).
- VS Code extension, side bar and messages: "Who are you?" waits for the names on the board and stays open when the focus moves; a failed c4mp run shows the line with the reason; commands wait until the extension is ready, and say so when no folder is open; the snapshot banner no longer covers the map; code that no plan element owns says "no owner" (b1279, b1285).
- In a plan whose components are linked to folders, `outline`, `find`, `show`, `search` and `plan show <file>` name the owner by its full plan name (`shop.api.services`), not by the scanned folder (`api/services`); `plan show <file>` said that no component owns the file (b1281).
- C# (built-in and the `csharp` pack): a NUL byte inside a comment (`//`, `/* */` or `///`) no longer drops every outline element. The C# grammar's comment token stops at NUL and the error then reads the rest of the file as statements, so the class was lost (`parse error / no elements`). Each NUL is a space in the parse input only (one character for one, so lines and columns stay); the text `show` prints still has the NUL. A NUL in a string literal parses as that space and does not crash. A NUL at the end of the file stays a normal outline. Parse cache format 19 (b1101).
- `plan add` (a component, a screen, any non-code element), `sim step add` of a code target that has no uid yet, and `plan generate --view storage` derive each new uid from the plan as read and the request, so a dry run prints the uid `--yes` writes. The same command on an unchanged plan repeats it; a uid already in the plan or still named by a sim is not reused (the next candidate is derived with a counter). `plan apply` derives its own uids as before (b1098).
- An ambiguous commit prefix still starts `Ambiguous commit prefix '<ref>' matches N snapshots`, then names each match (snapshot id and the 7-character commit, newest first, at most 5, and the count when there are more) and says to use a longer prefix or a snapshot id (b1129). `diff --a` and `--b` with `--repo` prints one stderr note that the two files are compared and `--repo` only gives the config; an explicit `--from` or `--to` beside them is named as ignored (the defaults `prev` and `latest` are not). One of `--a`/`--b` together with `--repo` is an error: it used to compare stored snapshots and drop the file without a word. Stdout and the exit code of a file compare are unchanged.
- Debug logging no longer slows big runs (b1217): the `C4MP_DEBUG` / `C4PM_DEBUG` setting is read once per run instead of on every debug call (log ran on every id conversion). `view` on a 130k-claims plan: 3.8-4.4 s (was 7.6-8.8 s), same output.
- Rapid commits no longer start one waiting hook process per commit (60 commits: 22 node processes alive at once, about 130 MB each). Each hook adds its run to `hook.queue` in the data folder; at most one hook waits for the running one (`hook.wait`), and a hook that finds one waiting exits at once. The waiting hook records every queued run in order (one `last-hook.txt` line each, the page once after the last). A hook that gives up after 10 minutes (`skipped: busy`) leaves its run queued for the next hook instead of losing it (b1116).
- A read-only data file (chmod 0444 in a writable folder: a user's lock) is no longer silently replaced by `board add|set|link|unlink|remove`, `plan ids|generate|remove`, `snapshot` or `history`: the atomic write now refuses it with `cannot write <file>: permission denied` (exit 1) and leaves the file and its mode unchanged, the same rule the plan write gate already had (b1115).
- `history` with a busy history lock (`manifest.lock` held by a live process, or holding text not in the `<pid> <time>` form) no longer waits 60 s per commit (N commits took N minutes): it stops after the first commit that gave up, prints `! stopped: the history lock is busy, N more commit(s) not tried`, counts those as failed (exit 1). The busy message says why the holder is unknown (`empty lock file`, `lock file cannot be read` or `lock file is not in the '<pid> <time>' form`) instead of always `empty lock file` (b1112).
- A language pack whose grammar matches its sha256 but is not valid WebAssembly (garbage or truncated) now stops every command that reads code with exit 1 and `pack <name> <version> grammar <file>: not a valid WebAssembly module ...` (the JSON error object with `--json` / `--format json`), checked before the pack's code runs (b1093). Before, `check --format json` printed `[]` and `status` said `Snapshot: failed to generate`, both exit 0, while `find` failed with `need to see wasm magic number`.
- A command that never reads code no longer loads a language pack (b1094): `board`, `sim`, `plan tree|ids|remove|apply-layout`, `snapshots`, `diff`, `guide`, `init`, `config init`, `install`, `uninstall`, `migrate` and `uninstall-hooks` start the built-in languages only, so the JavaScript of a pack the repo's config or lock names runs only for commands that scan (find, check, status, view, ...). Before, every command (`board list` included) loaded it.
- C++ (built in and the pack `@c4mp/lang-cpp` 0.1.3, identical): an `#ifdef` / `#if` ... `#else` / `#elif` that gives one body two heads (`void f(int a) {` / `#else` / `void f(long a) {` / `#endif`, the same for a method in a class or a `struct S : Base {` head) no longer loses the function and everything after it: when the file has parse errors, a retry reads only the first branch of each conditional group whose branches do not balance their braces, and is kept when it has fewer errors. Groups whose branches balance (`#ifdef WIN32 void win() {} #else void posix() {} #endif`) are read as before, both functions listed; lines and columns stay (b1107).
- `.c4`: a line the reader skips that opens a block (`style {`, `deployment prod {`, `junk web = container 'Web' {`, an element without a title and a body) is skipped with its whole block, to its matching `}`; before, only the line went, the block's `}` closed the enclosing element and the lines after it landed in the wrong parent. An unknown word block gives `unknown block '<word>' (lines N-M): skipped` (a LikeC4 `style { }` block stays silent); a lone `model {` inside a block (two generated files run together, a `}` missing) still reads its elements into the enclosing block, now with an issue instead of none. The edit walker of the plan edit commands skips the same blocks, so edits land where the reader puts the elements (b1213).
- `.c4` edits in a plan with lone-CR line ends (old Mac files, read right since b1105): `plan remove`, `plan move`, `plan rename`, `plan unlink`, metadata and test removal, and every insert (`plan add`, `link`, `relate`, `set`) now count lines as the reader does, so they cut exactly the element's lines (they cut the wrong span or refused: the file was one line to them) and new lines get the file's own line end (`\r`, not `\n`). Every byte outside the edit stays as it was, also in a file that mixes LF, CRLF and lone CR. `plan generate` copies kept blocks and test blocks of such a file line by line (b1212).
- `c4mp serve` (the live view) and `c4mp lsp` no longer fail on an uncaught watcher error when the system refuses file watching (EMFILE at an open-file or inotify limit): like `c4mp watch` (b1113) they print one line on stderr (`warning: cannot watch the files (EMFILE: ...); checking for changes every 2-30 s instead`) and poll the input files and the data folder (a `c4mp migrate` move is still seen), every 2 s at first and up to every 30 s while nothing changes. A file changed in the moment between the watch opening and its failure (fs.watch reports EMFILE a little after it opens) is no longer missed, in `c4mp watch` too (b1214).
- IO view: screen titles are drawn whole: a title written above a small frame (Fit) may use most of the gap between the columns and gets a smaller font (down to 6 px, the size of the region names) before it is cut ('Order confirmation' was cut to 'Order confir…' at Fit in a 1280 x 800 window), and a title in the title bar may use the whole bar (it was held to 55 % of it); the viewport size and the long badge text follow only when they still fit, the badge's short mark keeps its room (b1205).
- Viewer: a theme (or any other setting) picked in one open viewer window now reaches the other open windows of the same page at once, through the browser's `storage` event; they used to keep the old theme until a reload. The other windows apply it the way the settings popup does (page colours, map redraw, popup buttons) and do not write it back (b1204).
- `plan generate` on a container or folder named after a `.c4` keyword (`model`, `views`, `specification`, `extend`, `title`, `link`, `metadata`, ...) writes the id with a trailing `_` (`views_ = container 'Views'`), the keyword-safe rule storage generate already used (b273); it wrote the bare keyword, the file did not parse and every file of that container was critical unplanned-code (b738). Code-to-plan matching (folder mode stand-ins, `scannedContainerFor`) uses the same rule, so `views_` stands for the scanned `views`. Other ids are unchanged (byte-identical plans).
- `plan generate` quotes a `link` whose path holds a space, a quote or a brace (`link '../src/has space/'`, `link '../src/it\'s/'`), also when it writes back a kept element's link; the bare link was cut at the space or the quote, so the folder read as a parse error, a dead link and unplanned code (b1102). Plain links stay bare (byte-identical); `plan link`, `plan add --link` and generate now share one rule (`c4LinkToken`).
- `.c4`: a lone CR (old Mac line end) ends a line like LF and CRLF, so a `// comment` no longer swallows the rest of the file (the plan read as empty with 0 issues) and issue lines count right; the plan edit commands find elements in such a file the same way (b1105).
- `.c4`: a `model { }` (or `extend x { }`) block inside a closed `specification { }` block gives `model block inside specification (opened at line N): its elements are not read; close the specification block first` with its line; the whole model used to be lost with 0 issues (b1104). A kind named `model` (`element model { }`) is not such a block.
- `.c4`: a declaration line the reader skips is no longer lost without a word (b1103). A stray word before it (`junk web = container 'Web'`, also before a `->`) gives `stray word 'junk': expected = or -> after it`, a missing `=` (`db container 'Db'`) gives `expected = after 'db' (before 'container')`, with the line, in a model block and in an element body alike. Other lines the reader skips (`icon tech:react`) stay without an issue, as before.
- `c4mp watch` no longer spins a CPU core in silence when the system refuses file watching (EMFILE at an open-file or inotify limit): it prints one line on stderr naming the error (`warning: cannot watch the files (EMFILE: ...); checking for changes every 2-30 s instead`) and polls the input files, every 2 s at first and up to every 30 s while nothing changes. Before, each failed watcher was re-made at once in an endless loop (about 0.67 core, nothing printed). A watched folder that is removed is still re-armed as before, and a watch that fails at the start still exits 1 with the error (b1113).
- `c4mp plan remove <target> --json` prints one JSON object (the `{ok, command, dryRun, written, target, files, findings, notes, error}` report of the other plan edits, plus `removed` and `relations`) for the dry run, `--yes`, an unknown target (`not-found` with candidates) and a repo without a plan (`no-plan`); before, `--json` worked only with `--test` and everything else printed text. Exit codes unchanged (b1092).
- C++ calls no longer parse the files of a translation unit a second time (b1207; built in and the pack `@c4mp/lang-cpp` 0.1.4, identical): to answer which file defines a called name, the resolver now reads what each file defines from the scan's own parse, kept with the file in the parse cache, instead of parsing the file (and every include and `.cpp` of its unit) again. Same answers, byte for byte. nlohmann/json (598 files, 53,626 call sites): a scan with calls from the parse cache 0.4-0.7 s (was 4.3-7.9 s), without the cache about 30% less. Parse cache format 18 (the cache is rebuilt once).
- `view` of a claim-mode plan no longer slows down faster than the plan grows (b1206): each plan container now finds the scanned container it stands for in a lookup table (same rule: exact id, local id, generated id, folder link) instead of checking every container again, and so does the layout's map-box fallback. Output is byte for byte the same. A claim-mode plan of 130,000 elements: `view` 7.3 s (was 46 s); 40,000: 1.6 s (was 5.3 s).
- Go pack 0.1.1 (`@c4mp/lang-go`): Go 1.26 `new(expr)` (`new("x")`, `new(int64(600))`, `new(30 * time.Second)`) no longer gives a parse error. tree-sitter-go 0.25.0, the newest release, takes only a type there; the pack's `go.wasm` is now built from 0.25.0 with a small `grammar.js` patch (`packs/go/grammars/tree-sitter-go-0.25.0-new-expr.patch`, recorded in `SOURCE.txt`) and a regenerated parser, same CLI 0.26.13 and wasi-sdk. Files that parsed before keep their trees (only `new(true)` / `new(false)` now hold `true` / `false`). On traefik the 49 of 804 Go files with a parse error now parse clean, with the same 7,676 elements (b1190).
- IO view: an app frame is now at least as wide as its header, so a narrow app (one tool, one screen) shows its whole title at Fit ('Shop MCP' was cut to 'Shop ...') and its app word and technology at a readable size; the content stays centred in the wider frame (b781).
- Viewer: the "reduce motion" OS setting (prefers-reduced-motion) is respected everywhere the map moves: a dive or fly-to jumps straight to the end (the camera already did; the opening region still eased in over many frames), and the selection, board and simulation glows stay steady instead of pulsing (b893).
- Viewer: with theme System the map now follows an OS light/dark switch while the page is open (it waited for the next pan or zoom before). A theme picked in the settings after load reaches the header, side panels, settings labels and the map; real-Chrome tests now hold that (b780).
- Viewer: the map legend (kind colours and the Drift / Findings / Stubs / Board / Tests overlay toggles) is visible again: a small "Legend" card at the bottom right of the map, above "Made with C4MP", that opens on a click and scrolls inside the map. It used to sit under the canvas, cut off by the map frame, at every window size (b600).
- Ruby pack 0.1.1: special-global symbols the grammar (tree-sitter-ruby 0.23.1) cannot read (`:$'`, `:$:`, `:$"`, `:$;`, `:$@`, `:$\`, `:$,`, `:$.`, `:$$`, `:$?`) made the file a parse error (rubocop's `perl_backrefs.rb`, `special_global_vars.rb`). A file with errors is now parsed again with each such symbol on an error row written `:$_` (same length, lines unchanged), kept when it has fewer errors (b1191).
- C++ (built-in and the `cpp` pack): a function returning a reference (`int& ref() {...}`, `int&& f()`, `int*& f()`, `const T& f() const`, `const T& T::k() const`) had no outline element, so `find` / `show` missed it; the grammar's reference declarator has no `declarator` field and the name lookup stopped there. Pointer returns (`int* p()`, `int** pp()`) were already listed. Parse cache format 16 (b1193).
- C++ (built-in and the `cpp` pack, now 0.1.1): a relative `directory` in compile_commands.json was resolved against the folder c4mp ran in, so its `-I` folders were missed or wrong; it now resolves against the folder of compile_commands.json (`build/compile_commands.json` with `"directory": "."` means `build/`) (b1192).
- `check` and `view` on large plans no longer slow down faster than the plan grows (b1187): the subregion stacks, the plan element of each map box, the links and claimed files of each element, the files, claims and conflicts of each claim-mode component and the edge of each plan relation are now looked up in tables built once, not found by scanning the whole plan or code list again for every element. Output is byte for byte the same. One system with 130,000 containers: `check` 0.7 s (was 200 s), `view` 1.7 s (40,000: 0.7 s, was 30 s); a 130,000-element plan with links, subregions and relations: `check` 1.1 s (was 13 s), `view` 4.2 s (was 2 minutes). A claim-mode plan of 130,000 elements still takes 44 s in `view` (matching each plan container to the scanned ones; a follow-up).
- The MCP server ignored `notifications/cancelled`: a cancelled `search` with `regex: true` kept its worker thread running until the time budget ran out (5 s per 8 MB). The notification now aborts the request it names: a regex search terminates its worker at once (or leaves the line of waiting searches) and the cancelled request gets no answer, as the protocol asks; unknown or finished ids are ignored (b1179).
- Many regex searches at once started one worker each, every one allowed to run up to its budget: now at most 2 regex searches run at once per process, up to 8 more wait their turn (first come, first served) and one more fails at once with `invalid: too many regex searches at once (2 running, 8 waiting); try again when one ends`. Literal searches are not limited (b1180).
- `c4mp history` (since it reads commits with `read-tree` + `checkout-index`, b1124) ran the smudge commands of the repo's filter drivers (`filter=<name>` in `.gitattributes` with `filter.<name>.smudge` / `.process` in the git config) on every exported commit, which `git archive` never did: every filter driver the config defines is now turned off for the export (empty smudge and process, `required=false`), so history reads the committed content and runs no command of the repo's config (b1184).
- TypeScript files with syntax the grammar (tree-sitter-typescript 0.21.2; 0.23.2, the newest release, is the same) does not know were counted as parse errors although their elements were read: `export type * from`, variance annotations `<in T>` / `<out T>`, a tuple member labelled with a type keyword (`[symbol: Symbol]`) and an array of an import type (`import("./s").K[]`). A file with errors is parsed again with those spots blanked (same length, only on the rows with errors) and keeps the clean tree; the 6 such files of microsoft/TypeScript (`vscode/extensionApi.ts`, `api/async/api.ts`, `api/sync/api.ts`, `ast/is.generated.ts`, `api-generators.test.ts`, `generate-encoder.ts`) now parse clean. Parse cache format 14 (b1173).
- `c4mp show` of an element longer than 400 lines (or than `--max-lines`) printed the cut range in its header (immich `AssetService` read `59-458`; the class ends at 667, as `find` says): the header now gives the element's real range, the last line says what was printed and how to see the rest (`... truncated: showing 59-458 of 59-667 (400 lines; <n> in the file); the rest: c4mp show <path>#L459-L667`), and the JSON adds `targetEndLine` (b1175).
- A plan container with a name of its own but a `link` to the folder of a scanned container was drawn twice: once from the code and once as an empty `planned (no code yet)` box (tauri: the plan's `tauri (core crate)` links `crates/tauri/`, which the scan calls `Tauri`; 35 containers instead of 18). After the name steps (same id, last part of the id, generated id), a plan container now also matches the scanned container whose folder its folder link names (`crates/tauri/` = `crates/tauri`; the repo root is `./`). It takes the plan's uid, relations and subregions, and `check` matches its components the same way. Links that are not clear match nothing and the debug log says why: two plan containers linking the same folder, a plan container linking two scanned containers, or a scanned container that another plan container already matches by name. A file link does not count. Folder mode; in claim mode the plan container already took in the scanned one (b933). Other showcase maps are unchanged (helix 14, immich 13, zulip 10, traefik 3) (b1194).
- Rust outlines missed `macro_rules!` macros and the functions written inside them: on tauri `crates/tauri/src/app.rs` has 27 `pub fn`s inside `macro_rules! shared_app_impl` that `grep` finds and `c4mp find` did not. A macro is now the function `m` (also inside a `mod`), and each `fn f(...) { ... }` written in its rules the function `m.f` (`shared_app_impl.config`); a `fn $name` built from a macro variable is not read. Items of an inline `mod` keep their plain names (no `a::b::` prefix): the Rust calls reader, resolver and call judge resolve calls by the flat names. tauri: functions 1690 -> 1795 (26 macros, 79 macro fns), helix: 1667 -> 1707 (37 macros, 3 macro fns); nothing else changes (b571).
- Python outlines missed nested classes, classes declared inside a function and lambdas: on django `c4mp find ManyRelatedManager` found nothing (the class is built inside `create_forward_many_to_many_manager`). Now a nested class is listed as `Outer.Inner` (its methods `Outer.Inner.method`), a class inside a function body as `factory.Local` (inside a nested def `outer.inner.Local`, the b782 naming), `attr = lambda ...` in a class body as the method `Outer.attr`, `f = lambda ...` at module level as a function (it was a value) and inside a body as a nested function. Plain class attributes are still not listed (there is no field kind). django (2936 files): classes 7517 -> 11067 (1102 of the new ones are `Meta`), methods 10790 -> 11492, nested functions 1089 -> 1093; no element removed or renamed. Parse cache format 13 (b579).
- `c4mp view` on big repos took more than twice as long per doubling of files (n^1.4: 118 s at 100k files). Three steps grew with the square of the files of one folder or component: choosing a grid built every candidate grid, the test tree copied a list per element, and the page build read every file a second time after the scan (on 50k files each read missed the OS caches). Now the grid is scored without building it, the list grows in place and the code snippets come from the text the scan already read. A 50k-file repo: 57 s to 26 s; 100k files: 118 s, 3.0 GB and a 348 MB page to 71 s, 1.5 GB and 96 MB (with the packed page above); the map is unchanged (b574).
- `c4mp history` read each commit with `git archive`, which leaves out files marked `export-ignore` in `.gitattributes` (PHP/composer repos mark tests and docs so) and fills in `export-subst` text, so a history snapshot and the live snapshot of the same commit listed different files. History now writes each commit's files as a checkout does (`git read-tree` into a temp index, `git checkout-index`); the repo's own index is not touched (b1124).
- `c4mp history` on a repo with no commits yet (`git init` only, or an unborn orphan branch) said `Not a git repository`; it now says `No commits yet in <repo>: commit first, then run history` (b1125).
- `c4mp history` on a repo without a `package.json` name gave the container (and its components) the name of the random temp export folder (`c4pm-export-<pid>-…`), so `c4mp diff` between a history snapshot and the live one reported the whole container removed and added again. History snapshots now take the repo's folder name, as the live snapshot does: same container and component ids, and `diff` shows only the real changes (b1123).
- `c4mp view` on a minified bundle failed with `invalid: Invalid string length` (or wrote a page of hundreds of MB): every function carried its whole source line, so the page grew with functions x line length. A code line over 500 characters is now cut to a 200-character window around the function's name, with `…` where it was cut; shorter lines are unchanged, so the page of normal code is the same. A minified file (longest line at least 5000 characters, lines averaging at least 300) is still listed with its functions; its box says `· minified`. The scan of such a file is no longer quadratic either (each element hashed its whole line; each path-like string read its whole enclosing block), so a cold `find` on it is fast again. Minified typescript.js (6.9 MB, 5314 functions): view 3.3 s, 855 MB, 4.4 MB page, cold find 4.1 s (find was 96 s); one line with 5000 tiny functions: 0.9 s, 4.0 MB page (failed before); 2000 functions on one line: 2.1 MB page instead of 125 MB (1.8 MB with line breaks) (b1176).
- The first writes on a brand-new repo (no `.c4mp/projects/<id>/` yet) took no write lock, so two `board add --yes` at the same time could still lose one item (`board.json changed since it was read`, exit 1; 7 of 20 rounds with 2-4 writers). A write now makes the project folder (and `.c4mp/.gitignore`) before it takes the lock, so the first write is locked like every later one: 20 rounds of 2-4 parallel first `board add --yes`, every item lands (b1178).
- A `write.lock` left in `.c4mp/projects/<id>/` by a killed c4mp showed up in `git status` as an untracked file. The `.c4mp/.gitignore` that `c4mp init` and the first write of a new project write now also ignores `projects/*/write.lock`. An existing `.c4mp/.gitignore` is never rewritten: add the line `projects/*/write.lock` to it by hand (b1177).
- A plan with more than about 121,000 elements no longer makes `plan show`, `check` and `view` exit 1 with only `Maximum call stack size exceeded` (b1106): the plan reader appends its element lists one by one. 130,000 elements: `plan show` 0.7 s, `check` about 2 minutes (large plans are still slow, see the board).
- One source file with a very deep syntax tree (a 5,000-term expression, 2,000-5,000 nested blocks) no longer makes every command of the repo fail with `Maximum call stack size exceeded` (b1100). Such a file is read again with the parts below 1,000 tree levels left out: `snapshot` warns `file too deep to read fully: <file>: N levels; elements below depth 1000 skipped`, `check` reports the new warning `code-too-deep`, the elements above the limit (the file's functions and classes) are still found, and every other file reads exactly as before. A normal file costs nothing extra (the depth is only measured after a walk overflowed); a 5,000-term file takes about 60-100 ms.
- After `c4mp plan generate` every container whose folder or package name has a `-` (or the loose root files, `_root`) was drawn twice: once from the code and once as `planned (no code yet)`, with its components (helix: 29 containers instead of 15). `plan generate` writes such a container as `helix_core` for the folder `helix-core`; a plan container now also matches the one scanned container whose generated id it has (folder mode, claim mode, `check`, uids and layouts), and a `Root files` component that links files at the repo root matches the scanned root component. Plans generated before the fix merge too; nothing to regenerate (b1174).
- Write commands run at the same time on one repo no longer lose changes or corrupt the plan. Before, `plan generate` next to `plan add` lost the add (9 of 10 rounds), two `board add` / `board set` / plan edits could both print success with one change lost, and `plan generate` racing `plan set`/`relate`/`link` could leave an unparseable `.c4` file or duplicate uids, all with exit 0. Now every write of the plan and board files (`--yes` commands, `plan generate`, `plan apply-layout`, `board apply`/`quick-add`/`--commit`, sim writes, the serve and MCP writes) holds one lock per project, `.c4mp/projects/<id>/write.lock` (`<pid> <time>`), from before it reads until it has written, so the second writer reads what the first wrote. A waiting command prints `another c4mp write is running (pid N, since T); waiting...` on stderr and gives up after 60 s (`C4MP_WRITE_WAIT=<seconds>`) with `gave up after Ns`, exit 1, nothing written; a lock whose process is dead is taken over at once. Read-only commands and dry runs never take it; `watch` and `serve` keep working while a write runs (serve waits for the lock without blocking, else answers 409). Stress repro (N=8 parallel plan add/set/relate/link/ids/generate and board add/set/link/unlink, 50 rounds): 0 lost changes, 0 unparseable files, 0 refusals (b714, b715, b1111).
- A regex that backtracks without end could hang c4mp: `c4mp search --regex '(a+)+$'` (or MCP `search` with `regex: true`) on a file with a long line of `a`s never returned, and the MCP server stopped answering every later call (ping too) and ignored stdin closing. A search regex now runs in a worker thread with a time budget (5 s per 8 MB of text, `C4MP_REGEX_BUDGET_MS=<ms>` changes it); over it the worker is stopped and the search fails with `invalid: regex took too long (over 5000 ms); simplify it`. The MCP server answers other calls while a regex search runs and after it. Normal regex results are unchanged and as fast (C4MP's own repo: no-hit search 467 -> 493 ms, searches with hits within run-to-run noise). Ignore and tests globs with more than 3 stars (`*a*a*a*a*b`) are matched without backtracking too; such a glob took 4 s on one 100-character file name (b734).
- C++ large template headers keep their main class (b1172). fmt `format.h` lost `basic_memory_buffer` (its members came out as free functions; `show` said not-found) and nlohmann `json.hpp` gave 0 elements. The macro retry of a file with parse errors now also blanks attribute macros before a member (`FMT_NO_UNIQUE_ADDRESS Allocator alloc_;`), every other use of a word it found to be a macro (`FMT_CONSTEXPR20 ~buffer()`, `if FMT_CONSTEXPR20 (x)`), lines holding only macros (`JSON_HEDLEY_NO_RETURN JSON_HEDLEY_NEVER_INLINE`, `FMT_PRAGMA_CLANG(...)`), access macros (`JSON_PRIVATE_UNLESS_TESTED:`), macros ending in `_` (`GTEST_API_`), `extern template` declarations and `#if` lines inside a parameter list, and reads `FMT_ENABLE_IF(!x)` as a template parameter; it is kept only when it has fewer errors than both the first parse and the b573 retry. The outline finds classes and members inside ERROR nodes (a class head with loose members, a class body closed early, `#if` blocks in a class, a namespace read as a function). fmt repo: parse errors 1358 -> 665, elements 4250 -> 5624; nlohmann/json repo: 9963 -> 8543, 6160 -> 7168 (`json.hpp`: 0 -> 315 elements, `basic_json` with 287 methods). Parse cache format 12.
- An `acknowledged.json` entry for `link-drift` was reported as a `stale-ack` in every `check` without `--link-drift`, and `ack add` / `ack list` said it covered 0 findings. An entry of an opt-in rule (`link-drift`, `layer-skip`, `no-tests`) is now "not checked in this run" when that rule did not run: no `stale-ack`, and the ack line says `1 not checked in this run (link-drift: check --link-drift)`; with `--link-drift` an entry that matches no drift is stale as before. `ack add` and `ack list` run the git rule for a `link-drift` entry and count what it covers (`ack list` says `not checked: ...` when the rule cannot run). Guides and plan standard (PS-2.3a, PS-6.4d) give both ways to mark a reviewed link again: re-word the description and commit, or ack it; PS-6.4 now lists `test-only-component`, `layer-upward`, `layer-skip` and `foundation-candidate`.
- `c4mp plan apply`: the dry run printed new uids for added elements that differed from the uids `--yes` wrote, so a script or a second ops file could not name them by the uid it saw. An added element's uid is now derived from the plan as read, the op index and its fqn: the dry run and `--yes` on the same plan show and write the same uid (a valid lowercase UUID; `plan add` alone still mints a random one). A later op in the same file names an element an earlier op added by its fqn, now tested and documented (b1169).
- Tests on the map: a container that an `external` holds now hangs under that external in the test tree (a root beside the system, level `external`), not under our system, so the system's tests no longer count what attaches there (b663).
- Board Timeline: a b-item with a very long title no longer widens the label column to the whole title (2172 px on C4MP's own board) and leaves the bars area 0 px wide; the column stays 230 px and long titles end with an ellipsis (b1168).

## 0.12.0 (2026-12-08)

Built but not published; its changes come with 0.13.0.

### Added
- Phase 17, VS Code extension (`Project/editors/vscode/`, built as `c4mp-vscode-0.12.0.vsix`, installed by hand with `code --install-extension`; not on the Marketplace). It runs the `c4mp` you have installed (0.12.0 or newer, no bundled binary): side bar (You, Settings and tools, My board, Plan checks, This file, Architecture), the plan map in an editor tab (static snapshot or live), Problems from the language server, CodeLens above functions, ten palette commands, `c4mp.*` settings.- New `c4mp lsp`: a language server on stdio that publishes the `check` findings as diagnostics (warm process, watches the plan and the code; `--min-severity`, `--debounce`, `--no-watch`).
- New `c4mp serve --embed vscode`: serve mode for a host that shows the page in an iframe (host bridge for opening a file at a line, theme, "you are here").
- New `c4mp config get|set|unset me`: who you are on the board (used by the extension's My board).
- New `c4mp export map|plan|board`: write the map (zoomable HTML page), the plan (every `.c4` file and the `io/` wireframes as a zip) or the board (`board.json`) to the file given with `--out` (`--yes` replaces an existing file).
- `c4mp plan show <file>`: shows the plan elements that own a source file; `c4mp outline <file> --json --with callers,items` adds, per function, the caller count and the board item ids.
- New language pack `@c4mp/lang-php` in `Project/packs/php/` (load it with `--lang path:Project/packs/php`): the built-in PHP reader, calls included, as a pack, byte-identical on the PHP fixtures (b1063).
- PHP calls: `c4mp calls` / `callers` and the test attachment now follow PHP call sites through the shared calls collector: `f()` (own, `use function`, namespaced, the global functions of other files), `$o->m()` for typed receivers (parameters, promoted properties, `new T`, return types of the file), `$this->m()`, `self::` / `static::` / `parent::`, `T::m()` through `use`, aliases and the current namespace, `new T` as a call of `T::__construct`, `$f()` of a class with `__invoke`. Dynamic calls, `__call`/`__callStatic` facades, inherited and trait methods, interface and enum members and `@var` types are not traced. The resolver also answers the specs `class A\T` and `function A\f` for the calls (b594)
- Calls between the files of one package: the new optional language field `packageScope` lets the call judge look an unqualified call, `this.m`, `Type.m` or a typed variable up in the other files of the same package when the file and its imports do not resolve it; the Go pack (folder + package clause) and the Java pack (package + module) declare it; other languages are judged exactly as before (b1130).
- New language pack `@c4mp/lang-csharp` in `Project/packs/csharp/` (load it with `--lang path:Project/packs/csharp`): the built-in C# reader, calls and properties included, as a pack, byte-identical on the C# fixtures (b1062).
- C# properties and events are listed (`Type.Prop`, kind method) by `find` / `outline` / `show`, and own the calls in their accessors (b569). Fields and indexers are still not listed.
- C# calls: `c4mp calls` / `callers` and the test attachment now follow C# call sites through the shared calls collector: `Type.M()`, `x.M()` (after `var x = new T()`, `T x`, a typed field or parameter), `this.M()` / `M()` / `base.M()`, `new T(..)` as a call of the constructor, `using` aliases and `using static`, and types found through the namespaces the file sees (its own, parents, `using`s, the `global using` lines of its project, the .csproj `ImplicitUsings` and `<Using Include>`, the global namespace) with every file of a partial type; System, Microsoft and NuGet types are external. `nameof`/`typeof`, local functions, extension methods, inherited methods and LINQ chains are not traced. The resolver also answers the spec `type T` for the calls, and the call judge reads every file of an instance's type (b593)
- `c4mp languages` is now a group (bare `c4mp languages` is the unchanged grammar self-test): `languages list [--json]` shows every language of the project (built in, configured and locked packs: source, version, grammars with sha256, extensions, status), `languages add <spec> [--yes] [--offline]` fetches a pack (`<id>`, `<id>@<range>`, `npm:<package>[@<version>]`, `path:<folder>`), verifies it and writes the config `languages` entry and `.c4mp/languages.lock.json` together (dry run first, shows the diff and the old to new version of an update; refuses a built-in id, an id clash, an engines.c4mp this version does not meet and a pack over the size cap), `languages remove <id> [--yes]` drops both entries (the cache stays), `languages check [--offline] [--json]` verifies every pack end to end and exits 1 on any problem. The hint `run c4mp languages add <id>` is now a real command, and the `languages` subcommands refuse extra arguments with a usage error (exit 1). A pack is JavaScript that runs with your rights: `add` says so and runs none of its code (b1058).
- Language packs from npm (the loader; the command is `c4mp languages add`): the loader resolves a pack pinned in `.c4mp/languages.lock.json` from the npm registry (`C4MP_REGISTRY` / `npm_config_registry`), downloads it over HTTPS with a size cap and timeout, checks its sha512 integrity before unpacking, unpacks it safely (no `..`, absolute paths or links; file and size caps) into the pack cache, and works offline from the cache (`C4MP_OFFLINE=1`); an npm pack that the lock does not pin is never downloaded or loaded (b1057).
- New language pack `@c4mp/lang-rust` in `Project/packs/rust/` (load it with `--lang path:Project/packs/rust`): the built-in Rust reader, calls included, as a pack, byte-identical on the Rust fixtures and the pack's Cargo-workspace and calls repos; the pack host gains `parseWithGrammar` (a resolver that reads another file of its language); `packs/TEMPLATE.md` corrected from this second pack
- New language pack `@c4mp/lang-java` in `Project/packs/java/` (load it with `--lang path:Project/packs/java`): Java outline, imports, a resolver over package declarations and Maven/Gradle layouts, calls, JUnit/TestNG test cases and the Maven/Gradle test runners (tree-sitter-java 0.23.5, ABI 14); calls between classes of one package are not traced yet (b596)
- Rust calls: `c4mp calls` / `callers` and the test attachment now follow Rust call sites through the shared calls collector: `f()`, `Type::new()`, `x.m()` (after `let x = Type::new()` or a typed parameter), `self.m()` / `Self::f()` in an impl, names from `use` (aliases too), `crate::` / `self::` / `super::` and `mod` paths through the Rust resolver, std and extern-crate paths as external, and the calls inside `println!`, `assert_eq!`, `vec!` and the other std expression macros. A macro itself is no call; glob imports and trait dispatch through a generic are not traced (they count as unresolved)
- New language pack `@c4mp/lang-python` in `Project/packs/python/` (load it with `--lang path:Project/packs/python`): the built-in Python reader as a pack, byte-identical on every Python fixture; `C4MP_BUILTIN_LANGUAGES=typescript` (not in production) leaves built-in languages out of a run so a pack can be compared with them; `PackHost` gains `collectImports`; `packs/TEMPLATE.md` tells how to turn a language into a pack (b1060).
- New language pack `@c4mp/lang-go` in `Project/packs/go/` (load it with `--lang path:Project/packs/go`; Go is not built into the core): reads `.go` files with tree-sitter-go 0.25.0 (WebAssembly, built by the pack's own `scripts/build-grammar.sh`): functions, methods by receiver (`Stack.Push`), structs, interfaces, type definitions and aliases, generics, package-level `const`/`var`, `init`; imports with aliases, dot and blank; imports resolved through `go.mod` module paths, local `replace` directives and `go.work` to the package folder (every non-test `.go` file of it), standard library and other modules external; calls (`f()`, `pkg.F()`, `s.M()` in a method, typed variables, `go`/`defer`, generics); `Test`/`Benchmark`/`Fuzz`/`Example` test cases and the `go test` command. `testdata` folders are skipped. The call graph now follows a package import to any of its files (`ImportBinding.targets`, b598), and `scripts/language-golden.js` reads fixtures that a pack brings itself (`packs/<id>/test/fixtures`) (b595).
- New `c4mp path <a> <b> [--json]`: the shortest chain of code arrows between two components (any container, layers ignored): one line per hop with its weight, then the hop count. Tries a to b, then b to a (says which); "no path" is a plain answer, exit 0. Among equal-length paths the heavier arrow comes first, then the id (b1030).
- New `c4mp edit rename <file#name> <newName>`: renames a function, method or test case and every call the call graph proves (imports, value uses, shorthand `{ old }` written as `old: newName`), plus the plan links, test case ids and the c-item that names it, in one all-or-nothing write. Calls with the same name that are not proven are listed and only renamed with `--all-matches`. Refused: re-exports of the old name, duplicate names, constructors, accessors, dunders, a new name that is taken or shadowed. A dry run unless `--yes` (b671).
- Top-level values (TS/JS `const`/`let`/`var` at module level, Python module assignments) are now read by `outline`, `find` (kind `value`; `--kind value` narrows), `show` (the whole statement) and `edit replace|remove|insert` by name (`x#2` for a second one with the same name). The map, `check` and `diff` do not see them; `edit rename` refuses a value (b681).
- Ruby language pack `@c4mp/lang-ruby` (`packs/ruby/`, b597 LG-7): outline, require/load resolver (load paths, gemspec, Gemfile), constant-based call bindings, RSpec and Minitest cases and runners; a call binding that the resolver answers (`byResolver`) now keeps every file of a multi-file answer as `targets`.

### Changed
- The single-file binaries and the release zip carry only the TypeScript/JavaScript grammars (`typescript.wasm`, `tsx.wasm`) and the web-tree-sitter runtime; no native module, so the zip needs no rebuild and runs on any platform Node runs on, and a linux-arm64 binary builds. Python, Rust, C#, PHP, C++ and Swift are not built into them: `--lang python` there stops with `language 'python' is not installed: run c4mp languages add python`, and a language pack folder loads with `--lang path:<folder>`. The npm package keeps all seven languages for now. Sizes (darwin-arm64): binary 115.5 MB to 98.6 MB, zip 26.9 MB to 7.3 MB (b1059).
- Code is now parsed with WebAssembly tree-sitter grammars (web-tree-sitter 0.27.2 and `grammars/*.wasm`) instead of the native tree-sitter 0.21 modules: `npm install` builds and downloads no native code, and a scan is faster (0.55-0.81x the time of before, depending on the repo) with less memory. Outlines, imports and calls are the same on every clean file; a file that already has syntax errors may read differently (tree-sitter's newer error recovery: two swift files of flatbuffers now list no elements). `c4mp languages` prints the web-tree-sitter version and each grammar's wasm file. The `c4mp` command starts node with `--liftoff-only` (`#!/usr/bin/env -S node --liftoff-only`; on Linux this needs coreutils 8.30+) (b800).
- `c4mp edit --from <file>`: a relative path now resolves against the folder you run the command from (before: against `--repo`); `edit insert --after/--before` leaves one blank line between the new code and the element (test cases keep the text as given) (b907).
- `plan show <element>` prints a `metadata:` section with the element's other metadata keys (role, sprint, signature, ...); `--json` and MCP `plan_show` add `metadata` beside `meta` (b911).
- `deps <folder>` (a repo folder) answers for the c-item that claims that folder (the closest parent claim when the folder itself is not claimed) instead of "no element matches" (b902).
- `check` now warns when a relation has a source or target that is no plan element (any relation, not only
  screen/command/route/tool ones), and when an `extend` names an fqn that is no plan element (new rule
  `extend-target-missing`) (b727).
- `history` now exits 1 when any commit fails to record (for example a read-only .c4mp folder), instead of exiting 0
  with "N failed" (b722).
- `diff`, `history`, `snapshots`, `status` and the other snapshot commands now print errors as
  `error: <code>: <message>` like every other command; a bad snapshot ref says what is wrong (no snapshot for that
  commit, not a real date, no snapshots yet) instead of listing every id, and an uppercase commit prefix works (b732).
- A config value of the wrong type (an ignore item that is not a string; `store`, `sprint` or `architectureDir` that is
  not a string or null) is now refused with a message naming the key, in every command (b739).
- `--lang ,`, `--lang ""` and `"languages": []` are now refused with a clear error instead of scanning nothing or
  falling back to typescript (b744).
- A misspelled or unknown config key now prints a warning naming the key and the nearest known key; it is still
  ignored (b741).
- The scan now warns about a folder it cannot read (`cannot read folder <path>: <code>`) and a symlink it skips
  (`skipped symlink <path>`), instead of skipping them silently (b746).
- MCP `search` now refuses `ext` given as a string (`invalid: ext must be an array of extensions`) instead of
  ignoring it and searching every file type (b737).
- With `C4MP_DEBUG` (or `C4PM_DEBUG`) set, debug lines now go to stderr, so `check --format json`,
  `diff --format json` and `config show` still print valid JSON (b745).
- `check` now reports a dead link (`dead-link`, warning) when a linked file or folder was moved or deleted, even if
  the element still has other links that work (planned and abandoned elements are skipped) (b481, b26).
- The `plan-unmatched` finding names the first 5 components and then "and N more", instead of every id (b121).
- Plan standard 1.13: the reader reports cut-off blocks and comments, skips one leading byte order mark and caps
  nesting at 500 levels (b716-b720); the check rule changes of b727 and b481.

### Fixed
- The third-party notices list the grammar licences again (missing since the grammars were built from npm-packed sources, b800): the npm package ships `THIRD-PARTY-NOTICES.txt` (web-tree-sitter and the packages of all nine `grammars/*.wasm`, with `grammars/licenses/`), the zip's and the binaries' notices list tree-sitter-typescript for `typescript.wasm` and `tsx.wasm` (b1073).
- `plan show` finds a function, class, method or type element by its fqn or name (before: "no element matches" although the listing showed it) (b902); `plan remove` finds them too (b1016).
- An unclosed `{` in a specification or views block (or a relation body) now gives the plan issue
  `unclosed { (opened at line N)` instead of silently hiding the rest of the file (b716).
- An unclosed `/*` comment now gives the plan issue `unterminated block comment (opened at line N)`; before, the rest
  of the file vanished without a word (b717).
- A missing closing `}` is now always reported, also for the model block, as `expected } (opened at line N)` (b718).
- A plan file that starts with a UTF-8 byte order mark now reads normally (one leading BOM is skipped); plan edits
  leave an existing BOM in place (b719).
- Plans nested more than 500 levels deep no longer crash every command with "Maximum call stack size exceeded": the
  too-deep block is reported and skipped (b720).
- A config file saved with a UTF-8 byte order mark is now read instead of refused as invalid JSON (b748).
- An empty history lock left by a killed process no longer blocks `history` for 30 minutes: an empty lock older than
  5 seconds is taken over (b733).
- Rewriting board.json no longer drops an unknown item key named `constructor`, `toString` or `__proto__` (b778).
- `plan generate` keeps a store, screen, region or other element you wrote in its own `extend` block of
  architecture.c4 or a container file; before, a re-run dropped it (b685).
- Source files with old Mac line ends (a lone `\r`) are now read correctly (right functions, line ranges, `show` and
  `search` lines), and `c4mp edit` refuses them with a clear message instead of editing the wrong lines (b742).
- `diff` names the file when `--a`/`--b` is a folder or does not exist, and `diff --write` into a missing folder says
  `cannot write <file>: folder does not exist`, instead of raw EISDIR/ENOENT text (b736).
- `c4mp lsp` (and so the VS Code extension) no longer dies when the config `languages` names a language that is not
  installed (e.g. `rust` with the single-file binary) or whose pack does not load: it skips that entry with one stderr
  line (`c4mp lsp: language 'rust' skipped: ...`) and one editor warning naming the fix (`c4mp languages add rust`),
  and serves the findings of the languages that loaded. Every other command still stops with the error (b1223).
- VS Code extension: "Who are you?" accepts a typed name (a `Use "<name>"` row; an owner that matches stays first)
  (b1222); the extension shows the C4MP icon in the side bar and in the Extensions list.
- `scripts/build-binary.sh` no longer stops without a message when the built binary holds no home path (b1221).

## 0.11.0 (2026-11-26)

### Added
- `c4mp migrate`: moves an old `.c4pm/` folder to `.c4mp/` (`git mv` in a git repo) and fixes the text in its
  `.gitignore`; dry run by default, `--yes` to apply; refuses when both folders exist (Phase 35).
- The page carries the C4MP brand: a favicon, a small tent-4 badge in the header, and the C, M, P loading spinner on
  the first load of a served page and while the live map rebuilds.

### Changed
- Licence: the engine is now Apache-2.0 (was FSL-1.1-MIT); `LICENSE` and `package.json` say so.
- The product is renamed from C4PM to C4MP ("camp"): "C4MP: your crew, your map, your plan, in one camp." (Phase 35)
  - Command `c4mp`. The `c4pm` command still works as an alias for 2 versions and prints a note that it was renamed.
  - Data folder `.c4mp/` for new repos. A repo with an old `.c4pm/` folder keeps working in it (reads and writes stay
    there, so one repo's data is never split) and prints a one-line note until you run `c4mp migrate`. If both
    folders exist, `.c4mp/` wins with a warning.
  - `c4mp install` installs `c4mp` plus a `c4pm` alias next to it; git hooks call `c4mp` and fall back to `c4pm`;
    `install-hooks` replaces an old c4pm hook block.
  - Config file `.c4mprc.json` (an old `.c4pmrc.json` is still read when the new one is missing); cache folders and the
    export file name (`c4mp-<repo>-<date>.html`) say c4mp; the viewer's saved settings move to `c4mp.*` keys (old
    `c4pm.*` values are still read).
  - Environment variables `C4MP_*`. The old `C4PM_*` names are still read.
  - Page file `c4mpView.html`, export folder `C4MP/`, layout download `c4mp-layout.json`.
  - MCP server name `c4mp`.
  - User folder `~/.c4mp`; `~/.c4pm` is used when `~/.c4mp` does not exist.
  - The guides are now `Document/C4MP-AI-Guide.md`, `C4MP-Board-Guide.md` and `C4MP-C4-Guide.md`.

## 0.10.1 (2026-11-25)

### Added
- `c4pm serve --link`: prints this repo's served-page link (the kept port and the remembered key) and whether a server
  answers on it: `running`, `running, busy (rebuilding?)`, `another server answers on this port` or `not running`.
  Starts nothing, makes no key. The page that opens without its key names the command (b939).
- `c4pm install` finds every other `c4pm` (each PATH folder, `/usr/local/bin`, `/opt/homebrew/bin`, `~/.local/bin`):
  for each it asks remove / back up (renamed `c4pm-<version>`) / leave, then offers to put its own folder first on
  PATH. A copy in a folder you cannot write gets the exact `sudo` command printed; a Homebrew copy gets
  `brew uninstall c4pm` printed and is never touched. `--old remove|backup|leave` for scripts (b938).

### Fixed
- `c4pm install` stopped at "Already installed: same version" without checking PATH, so an older `c4pm` earlier on
  PATH kept running; the same-version run now checks PATH and other copies too, and the last line names the `c4pm` the
  next shell will run (b938).

## 0.10.0 (2026-11-25)

### Added
- `c4pm serve`: the live map in your browser on 127.0.0.1 (a link with a key; the same port and key for a repo across
  restarts). The page reloads itself when the plan, board or code changes; a small light shows live or stopped
  (Phase 30).
- Editing in the served page: Edit layout + Save layout writes the layout line into the .c4 file; Kanban moves and the
  panel's Edit section save to the board; theme and viewer settings live in a personal settings file
  (`~/.c4pm/settings.json`; `C4PM_USER_DIR` moves it).
- Export in the settings: downloads a copy of the page and rewrites the page file; "Leave source code out" drops
  function source and the repo path. Same on the command line: `c4pm view --no-source`.
- Edit layout resizes a box from all four sides and all four corners; left and top keep the contents in place (b925).
- `--repo` is optional on every command: without it, c4pm uses the folder that holds `.c4pm`, found from the working
  folder (else the git root, else the working folder) (b936).
- Shared code with the `foundation` role (helpers, types) is drawn with its own tinted look (b908); a box subtitle
  ends in "+N more" when it is cut (b909, b912); board cards without an owner show an `unassigned` tag (b910).
- `c4pm sim upgrade`: rewrite the refs of existing s-items as uids (b899).
- `outline`, `find`, `show`, `plan link` / `resolve-link`, `check` and `c4pm edit` reach functions declared inside a
  function (TypeScript/JavaScript, Python) as `outer.inner` (b782, b787). The map and the call graph are unchanged.
- `outline` and `show` read `.json` (keys, arrays as `[i]`), `.md` (headings) and `.c4` files (plan elements and test
  blocks), named `a › b`, without the code scan; `show` also reads a plan file outside the repo (b683).
- `c4pm plan unlink <target> <path[#name]>` removes a link line through the plan write gate.
- An unknown key in `board add --from-file` and `plan set` says which key it most likely meant
  (`tag` -> `did you mean 'tags'?`).
- `board add --json` (single item) prints one JSON object; the new id is in `minted`.
- `board set --append-description` / `--prepend-description` (and `-file` forms) add text after / before the
  description, one blank line between; only one description option per call.
- `board set --add-tag/--remove-tag/--add-depends/--remove-depends/--remove-doc` (with the existing `--add-doc`):
  change one value of a list; removing a value that is not there is a note, exit 0.
- `board archive <board>`, `board unarchive <board>` and `board delete <board>` (an empty board only; refused while it
  holds items, which are listed). `board list --all` also lists archived boards, marked archived.

### Changed
- A repo can hold several program folders side by side (Phase 34): run c4pm from the folder that holds `.c4pm`. When
  that folder has no package.json name, the one project under `.c4pm/projects/` names the project (history and
  snapshot paths too) (b927, b934).
- Map (claim mode): a folder c4pm finds as a program (package.json, Cargo.toml) is drawn as the plan container that
  links it or claims its code, not as a second box; an empty found program no plan element stands for is not drawn
  (b933).
- Rebuilding a saved layout grows the top box to cover boxes resized past it, as the live page does (b937).
- Sims store uids only (b899): a sim command stores every ref as the uid of its plan element; a code `path#name` not
  in the plan yet is first added to it (done, owner, `#name` link) in the same write. `--owner` on sim step add/set,
  stage add and apply; MCP `sim_apply` takes `owner`.
- `board add|set|list` take `--tags` (the JSON key); `--tag` still works, hidden from help (both in one call are
  refused). `board list --tags a,b` lists items with every tag.
- `board set --doc` together with `--add-doc` in one call is now refused (as every replace flag with the add/remove
  flags of the same field).
- `board move` of a nested item moves it alone; its nest links become dependencies, the parent waiting for the child
  (was refused). A top-level item still moves with everything nested under it.

### Fixed
- `board add --board <archived>` added the item to an archived board; now refused with the unarchive hint (as
  `--from-file` and `board move`). Without `--board`, the add goes to the only OPEN board.

## 0.9.1 (2026-11-19)

### Added
- Releases carry `SHA256SUMS`: one sha256 line per release file (`scripts/sha256sums.sh`), checked with
  `shasum -a 256 -c SHA256SUMS` or `sha256sum -c SHA256SUMS` in the release folder.
- An Intel Mac binary (`c4pm-<version>-darwin-x64`), self-tested under Rosetta when the release is built.
- One-line install script `install.sh` (macOS, Linux: `curl -fsSL <release>/install.sh | sh`): downloads the binary
  for the platform, checks it against `SHA256SUMS` and runs its `c4pm install` (no sudo; env `C4PM_RELEASE_BASE`,
  `C4PM_VERSION`). Its Windows twin `scripts/install.ps1` ships with the first release that has a Windows binary.
- The map page shows a small "Made with C4PM" link (bottom-right, to the public releases page; hidden in `&bare`
  windows, present mode, and on a phone while the sim strip shows).
- The release zip and the release folder carry LICENSE (FSL-1.1-MIT).
- Map page: inside a box, arrows between files that import each other; a box with more than 20 shows only the arrows
  of the selected card.

### Changed
- The release zip carries no source maps.
- New one-line description: "Architecture-first project tool: zoomable C4 map, task boards, simulations".
- 0.9.1 ships macOS (Apple Silicon, Intel) and Linux x64 binaries; Windows comes in a later release.
- make-release.sh builds the targets named in C4PM_RELEASE_TARGETS (default: all four).

## 0.9.0 (2026-11-18)

### Added
- Simulations (s-items, Phase 25): flows (ordered steps across the arch, io and storage views, each with an optional
  call `from -> to` and reply) and journeys (stages), one file each in `.c4pm/projects/<repoId>/sim/s-<N>.json`.
  `c4pm sim list|show|add|set|remove|step|stage|apply` (dry run, `--yes` writes, one guarded write); MCP tools
  `sim_list`, `sim_show`, `sim_apply`, `sim_remove` (the first MCP write tools); `check` rules `sim-parse`,
  `sim-target-missing`, `sim-stage-missing`, `sim-step-unconnected` (accepts the step's call chain), `sim-step-unverified`.
- Map page, simulations: a Simulations section in the left panel (always shown, with its count, also "Simulations (0)"),
  the sim strip (steps as chips, play / pause / step, a **Depth** dropdown Context / Container / Component / Code that
  merges the steps to that level, default Code, merged steps play the sum of their seconds), lit boxes and arrows on the
  Architecture map with a whole-path fly, a sequence diagram (own window possible, `&depth=` in the link), present mode,
  and two-window present (map + IO window; the window that started present leads, Esc / Exit ends it everywhere).
  Lit components open their file and code boxes early so function names stay readable.
- Map page keeps the view across reloads: view, camera, selection, panel, tree, search, overlays, timeline, IO screen.
- C1 system context drawn like the demo: the system as one box with its people and outside systems around it, a second
  system as its own box, the technology line under outside systems, labels kept off region headers.
- Subregions can be moved and resized in edit mode; their place is saved with apply-layout.
- `c4pm plan apply-layout`: a layout file entry `null` removes that element's `layout` metadata (back to auto); `removeElementMetadata` in editMeta.
- Map page, edit mode: an **Auto arrange** button (next to Reset layout) puts the selected container (its boxes, frames
  and size; its top-left stays) or subregion (its frame and boxes) back to the automatic layout, as one undo step. The
  export then lists those boxes as `null` when the plan had a layout for them. The page data carries each box's auto
  rect (`autoLayout`) only when the plan has some saved layout (the layout then runs twice).
- `c4pm board rename <board> [--id <new-id>] [--name <text>]`: changes a board id and/or its display name; items keep their ids (dry run, `--yes` writes).
- THIRD-PARTY-NOTICES.txt (licences of the bundled packages and the Bun runtime) ships in the release zip and beside the binaries.
- `check` warns `folder-link-no-slash` when a link to a folder is written without the trailing `/`: such a link
  resolves but claims no files.
- `c4pm languages [--json]`: checks that each language grammar loads and parses (PASS/FAIL per language); `scripts/grammar-smoke.js` uses it.
- `c4pm deps <element> --files`: under each arrow, the import lines behind it (`file:line -> target file { names }`); MCP `deps` takes `files`.
- `c4pm deps <element> --compare <ref>`: per target box, the arrow weight at a stored snapshot and now, with new and gone arrows; the old files are mapped onto today's plan boxes. MCP `deps` takes `compare`.
- `c4pm plan upgrade [--yes] [--force] [--check] [--json]`: rewrites old plan words to the current plan standard (today
  the kind `layer` becomes `subregion`, also in a `specification` block). Dry run by default; safe to repeat.
- `check` rule `layer-upward` (warning): a code arrow from a component into a subregion above its own in the same
  container, by the plan's subregion order (first declared = top). A shared subregion is never its target.
- `check` rule `layer-skip` (warning, off by default): an entry point that skips the services, i.e. a code arrow from
  the top subregion that jumps over the second one (lower layers may jump); the message names a component in between that already calls the target. Turned on by the new config key `"layers": {"skip": true}`
  (env `C4PM_LAYERS_SKIP`).
- `c4pm plan path <from> <to> [--json]`: read-only, the layer-by-layer route from a component to a target (component
  or function): the layers between, the components there that already call the target, and a ready-made
  `c4pm plan add planned-fn <name> ...` command for each layer where one is missing.

### Changed
- `hooks` and `view` write the map page atomically (never a half-written c4pmView.html).
- `watch` sees changes in the `.c4pm` folder (plan, board, s-items); before, dot-folders were skipped.
- Binaries are built in a fixed folder, so every build embeds the same paths (no random temp path).
- A hook that runs long keeps its lock up to 6 hours (was 30 minutes); a lock whose process is gone is still taken over.
- `last-hook.txt` labels its memory field `maxRSS <n> MB`: on macOS it leaves out compressed and swapped pages.
- Plan standard 1.9 (was 1.8): the plan kind `layer` is now `subregion`. c4pm still reads `layer` as `subregion` (old plans
  stay valid, a file may mix both words) and writes `subregion` (`plan add layer` adds a subregion).
- The check rule `layer-misplaced` is now `subregion-misplaced`; an ack written with the old id still hides the finding.
- `deps --json` and the MCP `deps` tool give `"level": "subregion"` where they gave `"layer"`; the map's tree, panel and
  frame labels say Subregion.
- imports.json entries carry the `language` that read the file.
- `plan ids` and `plan apply-layout` edit each file in one pass (b721): on a 2000-element plan `plan ids --yes` takes
  0.5 s (was 23.7 s) and `apply-layout` 0.46 s (was 32.1 s); 5000 elements take 0.5 s and 0.7 s. The written bytes are
  the same. `editMetadataBatch` in editMeta plans every edit on the file read once, with the code the single edits use.

### Fixed
- `board add --from-file` accepts `--board-name` to name a new board (an existing board refuses it, as the single-item add does); one `pickAddBoard` serves both (b565).
- JS/TS functions assigned to a property (`res.cookie = function`, `exports.x = ...`, `Foo.prototype.x = ...`, arrow forms) are indexed: `res.cookie` is a method, `exports.x` a function, `Foo.prototype.x` is `Foo.x`; the disk parse cache format is 2 (b567).
- `plan add` never writes a keyword as an element id: a default id that is a plan keyword (`title`, `description`, ...) becomes `<id>_<kind>` (`title_field`) and the dry run says so; an explicit keyword `--id` is refused (b694).
- A lone word on its own line in a `.c4` file hid the next line silently (an element could vanish or get the wrong
  parent). It now gives a parse issue (`stray word '<id>'`) and the next line is read normally.
- The README's "Where data goes" and language list match what c4pm does today.
- Output piped into a reader that stops early (`c4pm guide ai | head`) no longer prints an `EPIPE` stack on stderr;
  c4pm stops quietly with exit code 0.
- `check` now reports `broken-function` for a done `type` link to a missing interface, enum, trait or protocol in
  Rust, C#, PHP, C++ and Swift files too (before: TypeScript only). Python lists no types, so it stays skipped there.
- `plan generate` keeps every existing block as written (comments, hand-written lines); it only adds elements the plan does not have. Links and technology of existing elements are no longer refreshed from the scan.
- `view` reads each source file once for its code snippets; memory no longer grows with (functions x file size), so a 20k-line file takes 206 MB instead of running out of memory (b585).
- Folder mode (no plan): `find`, `outline` and `show` no longer exit 1 with "Owner 'unassigned' is not a component of the snapshot" on a test file alone in its folder (`tests/test_x.py`); its owner shows as Unassigned (b705, regression of b509).
- `show` header prints the claim repo-relative (`(claim folder src/query/)`), not as the plan text relative to the plan file (`../../../../Project/src/query/`); `show --json` / MCP `show` add `how.claim.path` (repo-relative), `how.claim.link` keeps the raw plan text (b665).
- `find` (CLI and MCP) lists source hits before test-file hits of the same match tier (test files: config `tests.globs`); exact > prefix > substring still comes first, so library code is no longer cut by `--limit` behind tests (b580).
- `diff` sees edits that keep the line count (`return x + 1` -> `return x * 2`, `const f` -> `export const f`): snapshots store a content hash per file and function (`hash`, 16 hex chars of sha1, CRLF read as LF); a snapshot from before compares by line count as before; the disk parse cache format is 3 (b568, b582).
- C++ files with export / namespace macros (`FMT_EXPORT class`, `NLOHMANN_JSON_NAMESPACE_BEGIN`, `class JSON_API name`, `FMT_CONSTEXPR inline`) no longer parse as errors with no elements: a file with parse errors is read again with such macros blanked (line numbers kept), kept when it has fewer errors; a clean file is read as before (new `retryMacros` in `defineLanguage`); the disk parse cache format is 4 (b573).
- C++ nested classes and member template classes (`struct Outer { struct Inner {...}; template<class T> struct Tmpl {...}; }`) are indexed, under their plain name with their own methods (`Inner`, `Inner.innerMethod`), as in C# and Swift (b575).
- `check` and `diff` output piped into another program (`check --format json | jq`) is no longer cut at 8 KB: no command ends with `process.exit` after printing any more (b706).
- `check` / `diff`: an unknown `--format`, `--min-severity` or `--fail-on` value is now refused (exit 1, the allowed values listed); before, `--min-severity critcal` hid every finding so `--fail-on critical` exited 0 with a critical present (b707).
- `history --max abc|-1|2.5`, `history --since not-a-date` and `watch --debounce soon` are now refused (exit 1, the reason on stderr, nothing written); before, a bad `--max` snapshotted every commit. All numeric options share one parser (`numberOpt` / `wholeNumberOpt` in src/cliHelp.ts) (b708).
- `board list --status bogus` / `--kind bogus` is now refused (exit 1, the allowed values listed), with the same check and text as `board add` / `set` (`kindProblem` / `statusProblem` in src/board/fields.ts); before, it printed an empty list with exit 0 (b709).
- `diff --a/--b` with a file that is not a snapshot.json (another JSON, an array, not JSON) says `invalid: <file> is not a c4pm snapshot.json (<why>)`, exit 1, instead of a raw `Cannot read properties of undefined` (b710).
- `check --format json` with no plan prints `[]` on stdout (the "no .c4 files found" note on stderr) instead of the plain-text note, so scripts parsing the array keep working (b566).
- Top-level `c4pm --help` lists every language `--lang` reads (built from the language registry) instead of "TypeScript/JavaScript and Python"; the AI and C4 guides no longer say other languages are not parsed (b570).
- `--repo` to a missing folder, a typo or a file is now refused for every command (`error: invalid: --repo is not a directory: <path>`, or the JSON error object with `--json` / `--format json`; exit 1); before, read commands exited 0, `init` created the folder and `board add --yes` wrote a phantom project. A `--repo` that would start a new project while the anchor holds others prints a `note:` on stderr naming them (b564).
- A writer killed between its temp write and the rename no longer leaves `<file>.<pid>.<ms>.tmp` behind for good: the next atomic write of that file removes the temp files whose pid is no longer running (`removeStaleTemps` in src/util/fsAtomic.ts) (b725).
- `plan generate`, `plan apply-layout`, `plan ids`, `plan remove` (the write and its rollback) and `snapshot` (the four data JSON files) now write through `writeAtomic` (temp file + rename) instead of `fs.writeFileSync`, which empties the file first: a kill mid-write can no longer leave a cut or empty file (b724).
- A write that fails (read-only `.c4pm`, full disk, ...) says `cannot write <file>: permission denied` (or `read-only file system`, `disk full`, `folder does not exist`), naming the file instead of its `.tmp` temp file (`writeError` in src/util/fsAtomic.ts; the fs `code` is kept). `plan remove`, `plan ids`, `plan generate`, `plan apply-layout` and `snapshot` now print their failure as `error: invalid: <message>` through the same printer as the board and plan-edit commands (`emitThrown` -> `emitFailure` in src/cli/common.ts); before, the raw message had no `error:` prefix. Exit code stays 1 (b723).
- A query whose scan fails (`error: scan-failed: <message>`) keeps the original error as `cause`, so its stack is no longer lost; the printed error is unchanged. The `Maximum call stack size exceeded` it hid on `--repo <git root>` comes from the plan parser's nesting recursion (b720) on a 2000-level stress `.c4` file that the repo-wide plan fallback picks up (b728).
- A `history` run killed mid-run (SIGINT, SIGKILL) no longer leaves its `$TMPDIR/c4pm-export-*` folder (a full export of one commit) for 24 h: export folders are now named `c4pm-export-<pid>-XXXXXX`, and the next run removes those whose pid is not running (`removeStaleExports` in src/scan/historyRun.ts, with `isAlive` now exported from src/util/fileLock.ts and also used by `removeStaleTemps`). Old names keep the 24 h rule (b735).

### Docs
- Board guide: `git config diff.algorithm histogram` makes `board.json` diffs about 3 times smaller.

## 0.8.2 (2026-11-10)

### Added
- Fast queries: `find`, `show`, `outline`, `search`, `deps`, `calls` and `callers` keep their parse results in a cache
  in your user cache folder (macOS `~/Library/Caches/c4pm`, Linux `~/.cache/c4pm`, Windows `%LOCALAPPDATA%\c4pm\Cache`),
  so a query on an unchanged repo takes about 1.3 s instead of 9 s. Your repo is not touched. `C4PM_CACHE_DIR=<folder>`
  moves the cache, `C4PM_CACHE_DIR=off` turns it off. The MCP server starts warm from the same cache.
- `c4pm edit replace | insert | remove <file#name>`: edit a function, class, method or test case by its name.
  A dry run shows the diff; `--yes` writes. The edit is refused if it adds parse errors or if the file changed since
  it was read. The new text comes from `--from <file>` or stdin. A test case is named like `test/a.test.ts#suite > case`;
  removing a test case that a plan `test` block names removes that block too. See "Edit code and tests" in `c4pm guide ai`.
- `scripts/bench-query.sh`: times each query command, cold and warm.

### Changed
- A file written by c4pm keeps its mode (an executable script stays executable) and is written through a symlink
  instead of replacing it.

## 0.8.1 (2026-11-10)

### Fixed
- Person and External were drawn inside the system box, beside its containers. They now sit beside the system on a
  new top level, "C1 · System context". A plan without a person or external looks the same as before.
- Containers inside an `external` (for example a cloud provider's services) are drawn inside that external. Before,
  they were drawn as your own containers, or merged into one of yours with the same name.

### Changed
- A release is one folder per version: `Release/<version>/` holds the zip and the three binaries (macOS arm64,
  Linux x64, Windows x64).
- `paths.ts` counts as a Reader (layer L1) in `layers.json`, matching the plan.

## 0.8.0 (2026-11-09)

### Added
- Storage view (Phase 23): stores, records and fields from the plan and from the code (SQL migrations, Drizzle
  schemas), with their own panel, tree, search and check rules. `find` and `outline` return records.
- Wireframes in the IO view (Phase 20): screens drawn from wireframe HTML boxes; `c4pm plan wireframe <screen>`
  writes a starter wireframe; wireframe check rules.

### Changed
- Git hooks use far less memory and time (Phase 29): the parse cache is keyed by file content, hooks scan only the
  final state of a commit or merge, one hook runs at a time (file lock), and history writes are atomic. A hook used
  up to 6.5 GB before; it now stays under about 600 MB. Re-run `c4pm install-hooks` after installing this version.

### Fixed
- IO view readability: screen rows use the full width, arrows leave by the nearest edge, region names never cover a box.
- The view switch keeps its short labels (Arch / IO / Storage) at narrow widths.

## 0.7.1 (2026-11-06)

### Added
- Tests attached to c-items (Phase 26): each test case is a code element (kind `test`) for TypeScript/JavaScript,
  Python, Rust, C#, PHP, C++ and Swift, and sits on the lowest c-item it tests. `plan show`, `show` and the board
  list the tests to run and to write; the map shows a test count; `plan add test` and `plan remove --test`.
- `c4pm plan move` and `c4pm plan rename`: move or rename a plan element and every reference to it.
- Layers (Phase 28): a container can group its components in layers, drawn as frames; a shared layer is drawn as a
  side column.

### Changed
- The code was reorganised into layers (Foundation, Readers, Engines, Services, Entry) behind the same commands; no
  command changed.

## 0.7.0 (2026-11-02)

### Added
- CLI commands, API routes and MCP tools as IO view entries (`command`, `route`, `tool` kinds), drawn as cards.
- `--view arch|io|storage` on `plan show`, `plan tree`, `plan unplanned` and `plan generate`.
- SQL migrations reader for the storage kinds.

### Changed
- IO view cards grow to fit their rows; edge labels stay in the gap between cards.

## 0.6.0 (2026-11-01)

### Added
- IO view (front view): screens, their parts and the navigation between them, with its own panel and tree; open a
  view in its own window.
- Storage kinds in the plan: `store`, `record`, `field` (`plan add --meta`); Drizzle schema reader.
- Settings popup (theme, search start mode, help text); drag to resize the side panels.

### Changed
- Commands that edit plan items moved under `c4pm plan` (`plan add`, `plan set`, `plan link`, ...). The old names
  still work as hidden aliases.

### Fixed
- A saved region size now comes back exactly after reload.

## 0.5.3 (2026-10-25)

### Added
- `c4pm install` / `c4pm uninstall` for the single-file binary.
- Plan standard 1.0 with a conformance test corpus.

## 0.5.2 (2026-10-25)

### Added
- Single-file binaries (no Node needed), built with Bun.
- More languages: Rust, C#, PHP and C++ (functions, classes, methods), with their manifests and default ignored folders.
- `c4pm calls` and `c4pm callers` (function call graph, TypeScript/JavaScript) and `c4pm search` (text search),
  also as MCP tools. Names / Content switch in the map's search box.
- Person and external drawn on the architecture map, with their relations.
- Board Dashboard view (counts per status, kind, owner, tag; overdue and blocked items).

### Changed
- License: Functional Source License 1.1 with MIT future license (FSL-1.1-MIT).

### Fixed
- Parse failures are shown in `status` and `check` instead of passing silently.
- `type`, `interface` and `enum` are indexed; code inside IIFE wrappers is found.
- The stub detector no longer flags throw helpers and intentional no-ops.
- One shared ignore matcher, also used for `.c4` discovery, warns about patterns that match nothing.

## 0.5.1 (2026-10-24)

### Added
- Board items carry a description, documents, outcome and size; new kinds `decision` and `question`.
- Board edge tabs (Top and Board) like the side panels.

### Fixed
- The board view keeps its scroll position when it redraws.

## 0.5.0 (2026-10-23)

### Added
- Tools for AI agents (Phase 15): `find`, `show`, `outline`, `deps`, `check`, `status` and the `c4pm mcp` server.
- Boards (Phase 16): tasks, features, issues and bugs on boards, linked to plan elements; Kanban and list views.
- Plan-editing commands for AI agents (Phase 18): `tree`, `unplanned`, `add`, `set`, `link`, `relate`, and the
  board commands (`board add`, `set`, `move`, `show`, `tree`, ...), all dry run unless `--yes`.
- The AI guide (`c4pm guide ai`).

## 0.4.0 (2026-10-17)

### Added
- Every map box says where it comes from (scanned folder, plan file and lines, both, or made up).
- A stable `uid` for each system, container and component in the `.c4` files; `c4pm ids`, `element` and a dry-run `remove`.
- Files of languages without a parser (Java, Go, ...) appear at file level.
- The built-in guide (`c4pm guide`).

### Changed
- New tree layout: each map region is sized to fit its own children; bubbles have a standard size.
- `languages` and `ignore` in `.c4pm/config.json` are used by every scan.

## 0.3.0 (2026-10-12)

### Added
- Viewer panels: left tree with a Files tab, right detail panel (plan lines, owners, used by, depends on, declared
  relations), narrow-screen layout with collapsible panels.

### Changed
- `package.json` is the only place the version is set.

### Fixed
- Scanned source text can no longer break the page template.
- A system id that equals one of its children's ids no longer collides.

## 0.2.0 (2026-10-11)

First packaged version (portable zip). Phases 1 to 12:

### Added
- Scan a code base (TypeScript/JavaScript, Python) into snapshots, and compare two snapshots (drift).
- `.c4` plan files, checked against the code; claim-based ownership (a plan element owns the code its links point at).
- Zoomable map page (`c4pm view`): blueprint renderer, layout editing saved to the plan.
- `.c4pm/` (project data) and `C4PM/` (generated pages) folders; history per git commit; git hooks.

## 0.1.0 (2026-09-29)

Start of the project. Not released.
