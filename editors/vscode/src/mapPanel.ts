// The map tab (E12a): the static page in a webview, open a file beside it, "you are here", theme.
// Thin wiring around the pure modules (webviewHtml, mapMessages, openSource). E12b adds the live mode.
import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { ProjectState } from './projectState';
import { failureLine, failureLog } from './runC4mp';
import type { RunResult } from './runC4mp';
import { escapeHtml, liveWrapperHtml, pagePathFrom, staticPageHtml } from './webviewHtml';
import type { BannerSpec } from './webviewHtml';
import { hereFor, hereMessage, openMapMode, parsePageMessage, revealMessage, settingMessage } from './mapMessages';
import { checkOpenRequest } from './openSource';
import { openFileBeside } from './openBeside';
import { themeValueFor } from './side/themeChoice';
import { showLog } from './output';

export type RunFn = (args: string[], opts: { cwd: string; timeoutMs: number; signal?: AbortSignal }) => Promise<RunResult>;

/** The serve state Open Map needs. E12b supplies the real one; `start` is only called for `c4mp.serve.autoStart`. */
export interface ServeStateSource {
  state(): { running: boolean; embedded: boolean; port?: number | null };
  /** The link of the running serve (carries a key; kept in memory, never logged). */
  link?(): string | null;
  start?(opts: { port: number }): Promise<void>;
  onDidChange?(listener: (s: { running: boolean; embedded: boolean; port?: number | null }) => void): { dispose(): void };
}

export interface MapDeps {
  state: ProjectState;
  run: RunFn;
  /** Starts the engine when it is off (c4mp.autoStart): awaited before a button of the map's banner acts. */
  ready?(): Promise<void>;
  serve: ServeStateSource;
  log(line: string): void;
}

export interface MapPanelHandle {
  reveal(): void;
  here(file: string | null): void;
  revealId(id: string): void;
  setTheme(choice: 'auto' | 'light' | 'dark'): void;
  reload(): Promise<void>;
  dispose(): void;
}

const THEME_KEY = 'c4mp.theme';
const STATIC_BANNER: BannerSpec = {
  text: 'Serve is stopped. Showing the last snapshot.',
  actions: [{ label: 'Start live serve', action: 'startServe' }],
};

export function staticPagePath(storageDir: string, repo: string): string {
  const hash = crypto.createHash('sha1').update(repo).digest('hex').slice(0, 12);
  return path.join(storageDir, hash, 'c4mpView.html');
}

/** Newest modification time in the plan folder (two levels), 0 when there is none. */
function newestPlanMtime(repo: string): number {
  let newest = 0;
  const walk = (dir: string, depth: number): void => {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const p = path.join(dir, n);
      try {
        const st = fs.statSync(p);
        if (st.mtimeMs > newest) newest = st.mtimeMs;
        if (st.isDirectory() && depth < 2) walk(p, depth + 1);
      } catch {
        /* skip */
      }
    }
  };
  walk(path.join(repo, '.c4mp'), 0);
  return newest;
}

function errorPage(text: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body style="font:14px sans-serif;padding:16px"><p>${escapeHtml(text)}</p></body></html>`;
}

export function openMapPanel(context: vscode.ExtensionContext, deps: MapDeps): MapPanelHandle {
  let panel: vscode.WebviewPanel | null = null;
  let currentRepo: string | null = null;
  let shown: 'live' | 'static' | null = null;
  let userStatic = false;
  const disposables: vscode.Disposable[] = [];

  const repoOf = (): string | null => deps.state.get().project.repo;
  const choice = (): 'auto' | 'light' | 'dark' => {
    const t = context.globalState.get<string>(THEME_KEY, 'auto');
    return t === 'light' || t === 'dark' ? t : 'auto';
  };
  const post = (msg: unknown): void => void panel?.webview.postMessage(msg);

  function sendTheme(): void {
    post(settingMessage('theme', themeValueFor(vscode.window.activeColorTheme.kind, choice())));
  }
  function sendHere(): void {
    const repo = currentRepo;
    post(hereMessage(repo ? hereFor(repo, vscode.window.activeTextEditor && { uri: vscode.window.activeTextEditor.document.uri }) : null));
  }

  /** The live wrapper on the running embedded serve. False when there is no link to show (the caller falls back to the static page). */
  function showLive(): boolean {
    const link = deps.serve.link?.() ?? null;
    const port = deps.serve.state().port ?? null;
    if (!panel || link === null || port === null) return false;
    panel.webview.html = liveWrapperHtml({
      url: link,
      port,
      nonce: crypto.randomBytes(16).toString('hex'),
      banner: { text: `Live from c4mp serve (embedded) - http://127.0.0.1:${port}`, actions: [] },
    });
    shown = 'live';
    return true;
  }

  async function buildStaticPage(repo: string, file: string): Promise<{ ok: true } | { ok: false; error: string }> {
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'C4MP: building the map...', cancellable: true }, async (_p, token) => {
      const ac = new AbortController();
      token.onCancellationRequested(() => ac.abort());
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const r = await deps.run(['view', '--repo', repo, '--out', file], { cwd: repo, timeoutMs: 180000, signal: ac.signal });
        if (r.code !== 0) {
          deps.log(failureLog(r));
          return { ok: false as const, error: failureLine(r, 'c4mp view failed') };
        }
        return pagePathFrom(r.stdout) ? { ok: true as const } : { ok: false as const, error: 'c4mp view printed no page path' };
      } catch (e) {
        deps.log(String(e));
        return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
      }
    });
  }

  async function showStatic(repo: string, force: boolean): Promise<void> {
    if (!panel) return;
    const file = staticPagePath(context.globalStorageUri.fsPath, repo);
    let fresh = false;
    try {
      fresh = !force && fs.statSync(file).mtimeMs >= newestPlanMtime(repo);
    } catch {
      fresh = false;
    }
    if (!fresh) {
      const r = await buildStaticPage(repo, file);
      if (!panel) return;
      if (!r.ok) {
        panel.webview.html = errorPage(`The map could not be built: ${r.error}`);
        void vscode.window.showErrorMessage(`The map could not be built: ${r.error}`, 'Show log').then((p) => {
          if (p === 'Show log') showLog();
        });
        return;
      }
    }
    panel.webview.html = staticPageHtml(fs.readFileSync(file, 'utf8'), STATIC_BANNER);
    shown = 'static';
  }

  async function handleMessage(raw: unknown): Promise<void> {
    const msg = parsePageMessage(raw);
    const repo = currentRepo;
    if (!msg || !repo) return;
    switch (msg.c4mp) {
      case 'ready':
        sendHere();
        sendTheme();
        return;
      case 'open': {
        const r = checkOpenRequest(msg, repo, (p) => fs.realpathSync(p), (p) => fs.existsSync(p));
        if ('error' in r) {
          vscode.window.setStatusBarMessage(`C4MP: cannot open '${msg.file}': ${r.error}`, 5000);
          return;
        }
        const beside = vscode.workspace.getConfiguration('c4mp').get<boolean>('map.openBeside', true);
        await openFileBeside(vscode.Uri.file(path.join(repo, r.file)), r.line, panel?.viewColumn, beside);
        return;
      }
      case 'banner':
        await deps.ready?.();
        if (msg.action === 'rebuild') await showStatic(repo, true);
        else if (msg.action === 'useStatic') {
          userStatic = true;
          await showStatic(repo, false);
        } else await vscode.commands.executeCommand('c4mp.serve.start');
        return;
      case 'revealFailed':
        vscode.window.setStatusBarMessage('C4MP: that item is not on the current map view', 4000);
        return;
      case 'openUrl':
        await vscode.env.openExternal(vscode.Uri.parse(msg.url));
        return;
    }
  }

  async function open(): Promise<void> {
    const repo = repoOf();
    if (!repo) {
      void vscode.window.showErrorMessage('No .c4mp folder found. Run "C4MP: Init Plan Here" or "C4MP: Set Project Folder...".');
      return;
    }
    if (panel && currentRepo === repo) {
      panel.reveal();
      return;
    }
    panel?.dispose();
    currentRepo = repo;
    userStatic = false;
    panel = vscode.window.createWebviewPanel('c4mp.map', 'C4MP Map', vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [],
      enableForms: false,
    });
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'c4mp-mark.svg');
    const mine = panel;
    mine.onDidDispose(() => {
      if (panel === mine) {
        panel = null;
        shown = null;
      }
    }, null, disposables);
    mine.webview.onDidReceiveMessage((m) => void handleMessage(m).catch((e) => deps.log(String(e))), null, disposables);
    const cfg = vscode.workspace.getConfiguration('c4mp');
    const mode = openMapMode(deps.serve.state(), cfg.get<boolean>('serve.autoStart', false), vscode.env.remoteName !== undefined);
    if (mode === 'start-then-live' && deps.serve.start) {
      try {
        await deps.serve.start({ port: cfg.get<number>('serve.port', 0) });
      } catch (e) {
        deps.log(String(e));
      }
    }
    const st = deps.serve.state();
    const live = mode === 'live' || (mode === 'start-then-live' && st.running && st.embedded);
    if (!(live && showLive())) await showStatic(repo, false);
    sendTheme();
    sendHere();
  }

  disposables.push(
    vscode.window.onDidChangeActiveTextEditor(() => sendHere()),
    vscode.window.onDidChangeActiveColorTheme(() => sendTheme()),
  );
  const serveSub = deps.serve.onDidChange?.((s) => {
    const repo = currentRepo;
    if (!panel || !repo) return;
    if (shown === 'live' && !s.running) void showStatic(repo, false).catch((e) => deps.log(String(e)));
    else if (shown === 'static' && s.running && s.embedded && !userStatic && vscode.env.remoteName === undefined) showLive();
  });
  if (serveSub) disposables.push(serveSub);

  return {
    reveal: () => void open(),
    here: (file) => post(hereMessage(file)),
    revealId: (id) => post(revealMessage(id)),
    setTheme: () => sendTheme(),
    reload: async () => {
      const repo = repoOf();
      if (!repo || !panel) return open();
      currentRepo = repo;
      await showStatic(repo, true);
    },
    dispose: () => {
      panel?.dispose();
      for (const d of disposables.splice(0)) d.dispose();
    },
  };
}
