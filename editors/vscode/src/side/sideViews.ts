// The six side views and the message router wiring (adapter). Pure parts: sideHtml.ts, router.ts, boardData.ts.
import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { MIN_C4MP, RELEASE_URL } from '../c4mpBinary';
import { resolveOpenAt } from '../openSource';
import { isKnownProblemUri } from '../problemsStore';
import type { ProblemsStore } from '../problemsStore';
import { buildTree, firstCodeLink, systemId } from './archSection';
import type { TreeRow } from './archSection';
import { outlineKey, parseOutline, repoRelative } from './fileSection';
import type { OutlineJson } from './fileSection';
import { readMe } from '../me';
import type { MeState } from '../me';
import { showLog } from '../output';
import { filterBoard, ownersSeen, parseBoardList } from './boardData';
import type { BoardChips, BoardItem } from './boardData';
import type { MoveStatus } from './boardWrite';
import { meRows } from './meRows';
import { moveItem } from './moveItem';
import { newItem } from './newItem';
import { pickMe } from './pickMe';
import { rerunOnce } from './rerunOnce';
import { openItemDoc, openPlanDoc, registerPlanDocs } from './planDoc';
import { CtxMemory, MOVE_COMMAND_STATUS, isRepoPath, resolveMoveId, routeMessage } from './router';
import type { Action } from './router';
import { failureLine } from '../runC4mp';
import { refuseWithoutFolder, saveAutoStart } from '../workspaceSetting';
import { boundRun, repoOf } from './sideContext';
import type { SideDeps } from './sideContext';
import { htmlShell, renderArch, renderBoard, renderChecks, renderFile, renderOff, renderSettings, renderYou } from './sideHtml';
import type { BoardView, ServeViewState } from './sideHtml';

const THEME_KEY = 'c4mp.theme';
const VIEW_IDS = ['c4mp.you', 'c4mp.settings', 'c4mp.board', 'c4mp.checks', 'c4mp.file', 'c4mp.arch'] as const;
type ViewId = (typeof VIEW_IDS)[number];

/** Default serve state until E12b brings the real one. */
const STOPPED: ServeViewState = { running: false, port: null, owned: false, embedded: false };

export interface SideHandle {
  /** Command handlers for ids that registerCommands would otherwise stub. */
  handlers: Record<string, (...args: unknown[]) => unknown>;
  refresh(): Promise<void>;
}

export function registerSideViews(context: vscode.ExtensionContext, deps: SideDeps & { problems?: ProblemsStore; serveState?: () => ServeViewState; onServeChange?: (listener: () => void) => { dispose(): void }; applyServePort?: (port: number) => Promise<void>; onTheme?: (choice: 'auto' | 'light' | 'dark') => void }): SideHandle {
  const views = new Map<ViewId, vscode.WebviewView>();
  const ctxMem = new CtxMemory();
  const chips: BoardChips = { who: 'mine', status: { 'in-progress': false, planned: false } };
  let items: BoardItem[] = [];
  let boardError: string | null = null;
  let me: MeState = { me: null, source: 'none' };
  let asked = false; // first-run picker: once per window, in memory only
  let revealedSettings = false;
  // More (optional): This file, Architecture
  let fileOutline: OutlineJson | null = null;
  let fileMessage: string | undefined;
  let fileRunning = false;
  let fileAgain = false;
  let generation = 0; // bumped when the project changes: the outline cache is dropped
  const outlineCache = new Map<string, OutlineJson>();
  let archRows: TreeRow[] = [];
  let archMessage: string | undefined;
  let archRunning = false;
  let archAgain = false;
  const openArch = new Set<string>();

  const nonce = (): string => crypto.randomBytes(16).toString('base64').replace(/[^A-Za-z0-9]/g, 'x');
  const theme = (): 'auto' | 'light' | 'dark' => {
    const t = context.globalState.get<string>(THEME_KEY, 'auto');
    return t === 'light' || t === 'dark' ? t : 'auto';
  };
  const serve = (): ServeViewState => deps.serveState?.() ?? STOPPED;

  function notice(): string | undefined {
    const s = deps.state.get();
    if (s.binary === 'missing') return 'c4mp was not found. Install it (one line on the release page) or choose the file.';
    if (s.binary === 'too-old') return `c4mp ${s.version ?? '?'} found; this extension needs ${MIN_C4MP} or newer`;
    return undefined;
  }

  function render(id: ViewId): void {
    const view = views.get(id);
    if (!view) return;
    const snap = deps.state.get();
    const n = nonce();
    const off = snap.binary === 'off';
    let body: string;
    if (off && id !== 'c4mp.settings') body = renderOff();
    else if (id === 'c4mp.you') body = notice() ? '' : renderYou(me);
    else if (id === 'c4mp.settings') {
      body = renderSettings({ project: snap.project, serve: serve(), theme: theme(), level: snap.settings.problemsLevel, versions: { c4mp: snap.version, ext: deps.extensionVersion }, notice: notice(), autoStart: snap.settings.autoStart, off });
      const sv = serve();
      view.description = sv.running && sv.port !== null ? `:${sv.port}` : snap.project.repo === null ? 'setup' : '';
    } else if (id === 'c4mp.board') {
      const bv: BoardView = { notice: notice(), noProject: snap.project.repo === null, error: boardError ?? undefined, owners: ownersSeen(items) };
      body = renderBoard(filterBoard(items, me.me, chips), chips, me.me, bv);
    } else if (notice() || snap.project.repo === null) body = '<div class="row dim">No project yet. Pick a .c4mp folder in Settings and tools.</div>';
    else if (id === 'c4mp.checks') body = renderChecks(deps.problems ? deps.problems.all('info') : [], snap.settings.problemsLevel);
    else if (id === 'c4mp.file') body = renderFile(fileOutline, items, fileMessage);
    else body = renderArch(archRows, openArch, archMessage);
    view.webview.html = htmlShell(body, n);
  }
  const renderAll = (): void => VIEW_IDS.forEach(render);
  const serveSub = deps.onServeChange?.(() => render('c4mp.settings'));
  if (serveSub) context.subscriptions.push(serveSub);

  const load = rerunOnce(async () => {
    const run = boundRun(deps);
    if (!run) {
      items = [];
      boardError = null;
      me = { me: null, source: 'none' };
      return;
    }
    try {
      const r = await run(['board', 'list', '--json']);
      if (r.code !== 0) throw new Error(failureLine(r));
      items = parseBoardList(r.stdout);
      boardError = null;
    } catch (e) {
      items = [];
      boardError = e instanceof Error ? e.message : String(e);
    }
    me = await readMe(run);
  });

  async function refresh(): Promise<void> {
    let ask: { run: NonNullable<ReturnType<typeof boundRun>>; owners: string[] } | null = null;
    try {
      await load(); // a refresh that arrives mid-run makes load() run once more (rerunOnce); it is not dropped
      const run = boundRun(deps);
      const owners = ownersSeen(items);
      if (run && boardError === null && !asked && meRows(me.me, me.source, owners).ask) {
        asked = true;
        ask = { run, owners };
      }
    } finally {
      renderAll();
      if (!revealedSettings && deps.state.get().project.repo === null) {
        revealedSettings = true;
        void vscode.commands.executeCommand('c4mp.settings.focus');
      }
    }
    if (ask) {
      // First-run picker: asked after the single flight is released, so other refreshes are not lost while it is open.
      const picked = await pickMe(ask.run, ask.owners, me);
      if (picked) me = picked;
      renderAll();
    }
  }

  async function changeMe(): Promise<void> {
    const run = boundRun(deps);
    if (!run) return void vscode.window.showErrorMessage('c4mp is not ready. Run "C4MP: Show Version".');
    const picked = await pickMe(run, ownersSeen(items), me);
    if (picked) me = picked;
    renderAll();
  }

  async function doMove(arg: unknown, status: MoveStatus | null): Promise<void> {
    const id = resolveMoveId(arg, ctxMem, Date.now());
    const st = status ?? (typeof arg === 'object' && arg !== null && typeof (arg as { status?: unknown }).status === 'string' ? ((arg as { status: string }).status as MoveStatus) : null);
    if (id === null) return void vscode.window.showInformationMessage('Right-click a row of My board.');
    if (st !== 'planned' && st !== 'in-progress' && st !== 'done') return;
    const current = items.find((i) => i.id === id)?.status ?? null;
    if (await moveItem(deps, { id, status: st }, current)) await refresh();
  }

  async function doNewItem(): Promise<void> {
    if (await newItem(deps, me.me)) await refresh();
  }

  async function openItem(arg: unknown): Promise<void> {
    const id = typeof arg === 'string' ? arg : (arg as { id?: unknown } | undefined)?.id;
    const repo = repoOf(deps);
    if (typeof id === 'string' && repo !== null) await openItemDoc(repo, id);
  }

  /** Reads the outline of the active file (cached per file, mtime and project generation); one run at a time. */
  async function refreshFile(): Promise<void> {
    if (fileRunning) {
      fileAgain = true;
      return;
    }
    fileRunning = true;
    try {
      do {
        fileAgain = false;
        await loadFile();
        render('c4mp.file');
      } while (fileAgain);
    } finally {
      fileRunning = false;
    }
  }

  async function loadFile(): Promise<void> {
    const repo = repoOf(deps);
    const run = boundRun(deps);
    const doc = vscode.window.activeTextEditor?.document;
    fileOutline = null;
    fileMessage = undefined;
    if (repo === null || !run) return;
    const rel = doc && doc.uri.scheme === 'file' ? repoRelative(repo, doc.uri.fsPath) : null;
    if (rel === null) {
      fileMessage = 'Open a file of this project.';
      return;
    }
    let mtime = 0;
    try {
      mtime = fs.statSync(doc!.uri.fsPath).mtimeMs;
    } catch {
      // keep 0: no cache hit across saves is the safe side
    }
    const key = outlineKey(rel, mtime, generation);
    const hit = outlineCache.get(key);
    if (hit) {
      fileOutline = hit;
      return;
    }
    try {
      const r = await run(['outline', rel, '--json', '--with', 'items', '--repo', repo]);
      if (r.code !== 0) {
        fileMessage = failureLine(r);
        return;
      }
      fileOutline = parseOutline(r.stdout);
      if (outlineCache.size > 50) outlineCache.clear();
      outlineCache.set(key, fileOutline);
    } catch (e) {
      fileMessage = e instanceof Error ? e.message : String(e);
    }
  }

  /** Reads the plan tree once per project or plan change; one run at a time. */
  async function refreshArch(): Promise<void> {
    if (archRunning) {
      archAgain = true;
      return;
    }
    archRunning = true;
    try {
      do {
        archAgain = false;
        await loadArch();
        render('c4mp.arch');
      } while (archAgain);
    } finally {
      archRunning = false;
    }
  }

  async function loadArch(): Promise<void> {
    const repo = repoOf(deps);
    const run = boundRun(deps);
    archRows = [];
    archMessage = undefined;
    if (repo === null || !run) return;
    try {
      const shown = await run(['plan', 'show', '--repo', repo]);
      const sys = shown.code === 0 ? systemId(shown.stdout) : null;
      if (sys === null) {
        archMessage = shown.code === 0 ? 'No plan yet.' : failureLine(shown);
        return;
      }
      const r = await run(['plan', 'tree', 'c1', sys, '-r', '--format', 'json', '--max-nodes', '5000', '--repo', repo]);
      if (r.code !== 0) {
        archMessage = failureLine(r);
        return;
      }
      archRows = buildTree(r.stdout);
      if (openArch.size === 0 && archRows.length > 0) openArch.add(archRows[0].id);
    } catch (e) {
      archMessage = e instanceof Error ? e.message : String(e);
    }
  }

  async function openAt(file: string, line: number): Promise<void> {
    const repo = repoOf(deps);
    if (repo === null) return;
    // the same real-path check as the map's open request: a symlink inside the repo that points outside is refused
    const target = resolveOpenAt(repo, file, Math.max(1, Math.trunc(line) || 1), fs.realpathSync, fs.existsSync);
    if (!target) return;
    const pos = new vscode.Position(target.line - 1, 0);
    await vscode.window.showTextDocument(vscode.Uri.file(target.path), { selection: new vscode.Range(pos, pos) });
  }

  /** Alt+click on an Architecture row: the first code link of the element. */
  async function openComponentFile(id: string): Promise<void> {
    const repo = repoOf(deps);
    const run = boundRun(deps);
    if (repo === null || !run) return;
    try {
      const r = await run(['plan', 'show', id, '--json', '--repo', repo]);
      const link = r.code === 0 ? firstCodeLink(r.stdout) : null;
      if (link === null) return void vscode.window.showInformationMessage('This component has no code link.');
      if (link.folder) return void (await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(path.join(repo, link.path))));
      await openAt(link.path, link.line ?? 1);
    } catch (e) {
      void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    }
  }

  async function showProblem(a: { uri: string; line: number; character: number; endLine: number; endCharacter: number }): Promise<void> {
    if (!deps.problems || !isKnownProblemUri(deps.problems, a.uri)) return; // only a URI the store knows
    const sel = new vscode.Range(a.line, a.character, a.endLine, a.endCharacter);
    await vscode.window.showTextDocument(vscode.Uri.parse(a.uri), { selection: sel });
  }

  async function planForFile(file: string): Promise<void> {
    const msg = await openPlanDoc(deps, file);
    if (msg !== null) void vscode.window.showInformationMessage(msg);
  }

  async function act(a: Action): Promise<void> {
    switch (a.t) {
      case 'chip':
        if (a.who) chips.who = a.who;
        if (a.status) chips.status[a.status] = !chips.status[a.status];
        render('c4mp.board');
        return;
      case 'item':
        return openItem(a.id);
      case 'newItem':
        return doNewItem();
      case 'command':
        await vscode.commands.executeCommand(a.id);
        return;
      case 'changeMe':
        return changeMe();
      case 'level':
        if (refuseWithoutFolder('the problems level')) return;
        await vscode.workspace.getConfiguration('c4mp').update('problems.level', a.value, vscode.ConfigurationTarget.Workspace);
        return;
      case 'theme':
        await context.globalState.update(THEME_KEY, a.value);
        render('c4mp.settings');
        deps.onTheme?.(a.value);
        return;
      case 'autoStart':
        return saveAutoStart(a.on);
      case 'setPort':
        await deps.applyServePort?.(a.port);
        return;
      case 'showLog':
        return showLog();
      case 'releasePage':
        void vscode.env.openExternal(vscode.Uri.parse(RELEASE_URL));
        return;
      case 'planForFile':
        return planForFile(a.file);
      case 'openAt':
        return openAt(a.file, a.line);
      case 'reveal':
        await vscode.commands.executeCommand('c4mp.reveal', { id: a.id });
        return;
      case 'arch':
        if (a.alt) return openComponentFile(a.id);
        await vscode.commands.executeCommand('c4mp.reveal', { id: a.id });
        return;
      case 'archToggle':
        if (!openArch.delete(a.id)) openArch.add(a.id);
        render('c4mp.arch');
        return;
      case 'problem':
        return showProblem(a);
    }
  }

  for (const id of VIEW_IDS) {
    const provider: vscode.WebviewViewProvider = {
      resolveWebviewView(view) {
        views.set(id, view);
        view.webview.options = { enableScripts: true };
        view.webview.onDidReceiveMessage((m: unknown) => {
          const a = routeMessage(m, ctxMem, Date.now());
          if (a) void act(a);
        });
        view.onDidDispose(() => views.delete(id));
        render(id);
        void refresh();
        if (id === 'c4mp.file') void refreshFile();
        if (id === 'c4mp.arch') void refreshArch();
      },
    };
    context.subscriptions.push(vscode.window.registerWebviewViewProvider(id, provider));
  }

  registerPlanDocs(context, deps);

  // board.json changes (any board) refresh the list after 300 ms
  let timer: NodeJS.Timeout | undefined;
  const watcher = vscode.workspace.createFileSystemWatcher('**/.c4mp/**/board.json');
  const later = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void refresh(), 300);
  };
  watcher.onDidChange(later);
  watcher.onDidCreate(later);
  watcher.onDidDelete(later);
  context.subscriptions.push(
    watcher,
    deps.state.onDidChange(() => {
      generation++;
      outlineCache.clear();
      void refresh();
      void refreshArch();
      void refreshFile();
    }),
    { dispose: () => timer && clearTimeout(timer) },
  );
  // Plan checks follow the language server's findings; This file follows the active editor and saves; Architecture follows the plan files
  if (deps.problems) context.subscriptions.push(deps.problems.onDidChange(() => render('c4mp.checks')));
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(() => void refreshFile()),
    vscode.workspace.onDidSaveTextDocument(() => {
      void refreshFile();
    }),
  );
  const planWatcher = vscode.workspace.createFileSystemWatcher('**/*.c4');
  let planTimer: NodeJS.Timeout | undefined;
  const planLater = (): void => {
    if (planTimer) clearTimeout(planTimer);
    planTimer = setTimeout(() => {
      generation++;
      outlineCache.clear();
      void refreshArch();
      void refreshFile();
    }, 500);
  };
  planWatcher.onDidChange(planLater);
  planWatcher.onDidCreate(planLater);
  planWatcher.onDidDelete(planLater);
  context.subscriptions.push(planWatcher, { dispose: () => planTimer && clearTimeout(planTimer) });
  context.subscriptions.push(vscode.window.onDidChangeActiveColorTheme(() => render('c4mp.settings')));

  const handlers: SideHandle['handlers'] = {
    'c4mp.newItem': doNewItem,
    'c4mp.openItem': openItem,
    'c4mp.changeMe': changeMe,
    'c4mp.planForFile': (arg: unknown) => {
      const file = typeof arg === 'string' ? arg : (arg as { file?: unknown } | undefined)?.file;
      if (isRepoPath(file)) return planForFile(file);
      return void vscode.window.showInformationMessage('Open a file of this project, then use "Show plan for this file".');
    },
    'c4mp.moveItem': (arg: unknown) => doMove(arg, null),
  };
  for (const [cmd, status] of Object.entries(MOVE_COMMAND_STATUS)) handlers[cmd] = (arg: unknown) => doMove(arg, status);
  return { handlers, refresh };
}
