// Entry point: read settings, find c4mp, check its version, find the project folder, register commands.
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import { checkVersion, findC4mp, MIN_C4MP, RELEASE_URL } from './c4mpBinary';
import type { C4mpCommand } from './c4mpBinary';
import { findProjectFolder } from './projectFolder';
import { ProjectState } from './projectState';
import type { StateSnapshot } from './projectState';
import { readSettings } from './settings';
import { runC4mp } from './runC4mp';
import { registerCommands, projectInput } from './commands';
import { getOutput, log } from './output';
import { registerSideViews } from './side/sideViews';
import { registerProblems } from './problems';
import { registerCodeLens } from './codeLens';
import { openMapPanel } from './mapPanel';
import { createServeAdapter } from './serveAdapter';
import { registerStatusBar, CHOOSE_BINARY_COMMAND } from './statusBar';
import { createEngine } from './engine';

/** Longer than the time limit of `c4mp --version` (15 s), the only slow part of a refresh. */
const FIRST_REFRESH_MAX_MS = 20000;

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(getOutput());
  const config = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration('c4mp');
  const settings = readSettings((k) => config().get(k), log);
  const ext = vscode.extensions.getExtension('tgsoon2002.c4mp');
  const extensionVersion: string = (ext?.packageJSON as { version?: string } | undefined)?.version ?? '0.0.0';
  const state = new ProjectState({
    binary: settings.autoStart ? 'missing' : 'off',
    version: null,
    project: { repo: null, reason: 'none', candidates: [], message: 'No .c4mp folder found.' },
    settings,
  });
  let command: C4mpCommand | null = null;

  async function chooseFile(): Promise<void> {
    const uris = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false });
    if (!uris || uris.length === 0) return;
    await config().update('path', uris[0].fsPath, vscode.ConfigurationTarget.Global);
    await refresh();
  }

  async function warn(message: string, withRelease: boolean): Promise<void> {
    const buttons = withRelease ? ['Choose c4mp file', 'Open release page'] : ['Choose c4mp file'];
    const pick = await vscode.window.showWarningMessage(message, ...buttons);
    if (pick === 'Choose c4mp file') await chooseFile();
    else if (pick === 'Open release page') void vscode.env.openExternal(vscode.Uri.parse(RELEASE_URL));
  }

  async function refresh(): Promise<void> {
    const s = readSettings((k) => config().get(k), log);
    const active = vscode.window.activeTextEditor?.document.uri.fsPath ?? null;
    const project = findProjectFolder(projectInput(s.projectFolder, active));
    if (!engine.running()) {
      command = null;
      state.set({ binary: 'off', version: null, project, settings: s });
      return;
    }
    command = findC4mp({
      setting: s.path,
      platform: process.platform,
      home: os.homedir(),
      localAppData: process.env.LOCALAPPDATA,
      pathVar: process.env.PATH ?? '',
      exists: (p) => fs.existsSync(p),
    });
    let binary: StateSnapshot['binary'] = 'missing';
    let version: string | null = null;
    if (command) {
      try {
        const cwd = project.repo ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? os.homedir();
        const r = await runC4mp(command, ['--version'], { cwd, timeoutMs: 15000 });
        const v = checkVersion(r.stdout, MIN_C4MP);
        version = v.version;
        binary = v.ok ? 'ok' : 'too-old';
      } catch (e) {
        log(`c4mp --version failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (!engine.running()) return; // switched off while c4mp answered: the refresh of that switch has set the state
    state.set({ binary, version, project, settings: s });
    if (binary === 'missing') {
      void warn('c4mp was not found. Install it (one line on the release page) or choose the file.', true);
    } else if (binary === 'too-old') {
      void warn(`c4mp ${version ?? '?'} found; this extension needs ${MIN_C4MP} or newer`, false);
    } else if (project.repo !== null && project.legacy) {
      void vscode.window.showInformationMessage('This repo still uses .c4pm; run c4mp migrate.');
    }
  }

  const engine = createEngine({ refresh, maxMs: FIRST_REFRESH_MAX_MS, log });
  const serve = createServeAdapter({ state, getCommand: () => command, log });
  disposeServe = () => serve.dispose();
  const map = openMapPanel(context, {
    state,
    log,
    serve: {
      state: () => serve.controller.state(),
      link: () => serve.controller.link(),
      start: (o) => serve.controller.start(o),
      onDidChange: (l) => serve.controller.onDidChange(l),
    },
    ready: () => engine.start(),
    run: (args, opts) => {
      if (!command) return Promise.reject(new Error(engine.running() ? 'c4mp was not found' : 'C4MP is off in this window. Click "C4MP: off" in the status bar to start it.'));
      return runC4mp(command, args, { ...opts, extraArgs: state.get().settings.extraArgs });
    },
  });
  context.subscriptions.push({ dispose: () => map.dispose() });
  registerCodeLens(context, { state, getCommand: () => command, extensionVersion });
  const problems = registerProblems(context, { state, getCommand: () => command });
  const side = registerSideViews(context, {
    state,
    problems: problems.store,
    getCommand: () => command,
    extensionVersion,
    onTheme: (c) => map.setTheme(c),
    serveState: () => ({ ...serve.controller.state(), remote: vscode.env.remoteName !== undefined }),
    onServeChange: (l) => serve.controller.onDidChange(() => l()),
    applyServePort: (p) => serve.applyPort(p),
  });
  registerStatusBar(context, {
    state,
    store: problems.store,
    serve: { get: () => serve.controller.state(), onDidChange: (l) => serve.controller.onDidChange(() => l()) },
  });
  context.subscriptions.push(vscode.commands.registerCommand(CHOOSE_BINARY_COMMAND, chooseFile));
  registerCommands(context, {
    state,
    ready: () => engine.start(),
    refresh,
    getCommand: () => command,
    getSession: problems.getSession,
    map,
    extensionVersion,
    extraHandlers: {
      ...side.handlers,
      ...serve.handlers,
      'c4mp.restartServer': () => problems.restart(),
      'c4mp.reveal': (arg: unknown) => {
        const id = typeof arg === 'string' ? arg : (arg as { id?: unknown } | undefined)?.id;
        if (typeof id === 'string') map.revealId(id);
      },
      'c4mp.showChecks': async () => {
        await vscode.commands.executeCommand('c4mp.checks.focus');
        await vscode.commands.executeCommand('workbench.actions.view.problems');
      },
    },
  });
  const settingsChanged = (): void => void engine.settingsChanged(readSettings((k) => config().get(k)).autoStart);
  context.subscriptions.push(
    state,
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('c4mp')) settingsChanged();
    }),
  );
  settingsChanged();
}

let disposeServe: (() => Promise<void>) | null = null;

/** Window close: stops a serve this window started (c4mp.serve.stopOnClose), never one started in a terminal. */
export async function deactivate(): Promise<void> {
  const d = disposeServe;
  disposeServe = null;
  if (d) await d();
}
