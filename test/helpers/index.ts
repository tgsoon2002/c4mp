/**
 * Shared test helpers (TR-0, b358). Read this before writing setup code in a test: most setup already exists here.
 * Import from the module itself (e.g. './helpers/tmp'), or from './helpers' for the TR-0 ones re-exported below.
 *
 * Files and folders: tmp.ts
 *   tmpDir(prefix)            new empty temp folder (real path), removed after the test file. Use instead of
 *                             mkdtempSync + realpathSync + rmSync / try-finally cleanup.
 *   makeTree(root, {rel: text})  write several files (folders made); returns root. makeTree(tmpDir(), {...}) = a repo.
 *   readJson(file)            parsed JSON of a file.
 *   listing(dir, {mtime?})    sorted `rel:size` (or `rel:mtimeMs`) of everything under dir: "wrote nothing" checks.
 * Fixtures: fixtures.ts
 *   FIXTURES, fixture(name)   path of test/fixtures/<name> (read only).
 *   copyFixture(name, prefix?)       tmpDir holding a copy of the fixture: use when the test writes into it.
 *   copyFixtureInto(name, dir, {clear?})  copy a fixture into an existing folder; clear keeps only .git.
 * Git: gitRepo.ts
 *   gitInit(dir)              git init + test user; returns dir. gitInit(makeTree(tmpDir(), files)) = repo with files.
 *   gitCommit(dir, msg, {date?, files?})  add (-A or files) + commit (fixed author/committer date); returns the sha.
 *   git(dir, args, env?)      any other git call, trimmed stdout.
 * In-process CLI: cliCapture.ts
 *   captureCli(register, prefix?)  a runner `(args) => Promise<CliRun>` for the commands `register` adds; captures
 *                             console.log/error and the exit code. runPlanCli (planEditHarness), runBoardCli
 *                             (boardHarness) and runSimCli (simHarness) are made with it: use those or make one, never
 *                             a new console-capture copy. For the built CLI as a child process use runCli (runCli.ts).
 *   captureConsole(fn)        console.log/error lines while a plain function runs, plus its return value.
 * Plan and view model without a repo: viewModelBuild.ts
 *   planFrom(text, file?)     plan text -> Plan (elements sorted by id).
 *   snapshotFor(plan, spec?)  buildSnapshot of a fake scan; spec = BuildInput fields (meta merged over META,
 *                             containers default [WEB_CONTAINER]); snapshotInput(spec) gives the BuildInput only.
 *   META, WEB_CONTAINER, container(id, name), fn(name, s, e), outline(file, elements)  scan input literals.
 *   findNode(root, id), allNodes(root), viewNode(id, kind, children?, extra?)  ViewNode trees (layout tests too).
 * Board items and repos: boardItems.ts (TR-3 b361), boardHarness.ts (TR-1 b359)
 *   boardItem(id, over?)      a full BoardItem (title `T <id>`, task, planned, empty lists) with `over` on top: use it
 *                             instead of a local it1/item builder. rawBoardItem(id, over?) = id/title/kind/status only
 *                             (parser tests). oneBoardFile(items) = { schemaVersion 1, board main 'Main' }.
 *   makeBoardRepo(prefix, board?, {plan?})  tmpDir repo (.git marker) with a plan and board/board.json (START_BOARD;
 *                             null = no file, a string = raw text); returns { root, file, text(), data() }.
 *                             runBoardCli(args) = `c4mp board <args>` in process (captureCli).
 * Side-panel fake DOM (vm tests of viewer/panel.js): viewer-harness.ts, with loadPanelScripts (panelScripts.ts)
 *   el(tag), textNode(t), panelDocument(els)  elements (makeElement) and a fake document for the sandbox.
 *   runPanel(data, {mode?, globals?, document?, map?, els?})  (panelScripts.ts, TR-5 b363) the panel parts in a vm on
 *                             these elements with a fake C4PM_MAP; returns { sandbox, panel, els, select(node), calls
 *                             ['fly:id','sel:id'], selected }. Use it instead of a local sandbox/document/C4PM_MAP.
 *   text(e), all(root, pred), byClass(root, cls)  read what the panel built. textNoHtml(e) = text without innerHTML
 *                             (code lines, bar labels); tag(e) = lower-case tag name.
 *   mk(id, kind, name, children?, extra?)   ViewModel node literal for panel fixtures.
 *   settle(h)                 run a runViewerScripts result's frames until the camera settles.
 * Whole viewer page in the fake DOM (runViewerScripts): viewer-harness.ts (TR-6 b364)
 *   loadViewer(modelOrHtml, {hash?, extraIds?, globals?})  renderViewHtml(model) (or a page string) run in the harness;
 *                             hash gives location = fakeLocation(hash). Returns the HarnessResult plus w (window) and loc.
 *   SETTINGS_IDS, SEARCH_IDS  the usual extraIds (settings popover; search mode toggle + hint).
 *   win(h), byId(h, id)       the page window (any) and an element by id. settleAsync(n?) lets pending promises run.
 *   fakeLocation(hash), fakeStorage(store?)  a location at file:///x.html#..., a localStorage on a plain object (__s).
 *   all(root, pred) / byClass(root, cls) above work on page elements too (plain text nodes skipped).
 * Older helpers (unchanged): planEditHarness (makeRepo: a tmpDir, no cleanup needed; writeSource; listing and CliRun re-exported), boardHarness
 *   (also START_BOARD, PLAN_WITH_UIDS), runCli (child-process CLI), nav-view, viewer-board-fixture, chrome,
 *   simHarness, sim-view, storage-view, tests-fixture.
 * npm pack: npmPack.ts (b1322)
 *   npmPackJson(packDir, destDir)  `npm pack --json` of a package folder, run in a temp copy (npm reads "#" in a path as a URL
 *                             fragment, so a checkout under "#Work" breaks a direct pack). Used by packs/<id>/test/pack.test.ts.
 * Watchers: simulatedWatch.ts (b1214)
 *   simulatedWatch(intervalMs?)  an fs.watch stand-in (WatchTuning.watch, startProjectWatch tuning) that reads the
 *                             folder and emits fs.watch-like events: watcher tests that must not depend on fs.watch.
 * Not here: viewer-harness and the older helpers are not re-exported (import them by file), so this entry stays light.
 */
export * from './tmp';
export * from './fixtures';
export * from './gitRepo';
export * from './cliCapture';
export * from './viewModelBuild';
export * from './boardItems';
