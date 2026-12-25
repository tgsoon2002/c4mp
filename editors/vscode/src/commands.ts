// Command registration and the S1 command bodies. Later slices replace the stubs.
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { userDirCandidates } from '../../../src/util/projectSignature';
import { COMMANDS } from './commandTable';
import { MIN_C4MP } from './c4mpBinary';
import type { C4mpCommand } from './c4mpBinary';
import { findProjectFolder } from './projectFolder';
import type { ProjectInput } from './projectFolder';
import type { ProjectState } from './projectState';
import { failureLine, failureLog, runC4mp } from './runC4mp';
import { log, showLog } from './output';
import { refuseWithoutFolder } from './workspaceSetting';
import type { LspSession } from './lspSession';
import { checkMessage } from './statusBarText';
import type { MapPanelHandle } from './mapPanel';
import { exportMap } from './exportMap';
import { reportProblem } from './reportProblem';

export { COMMANDS } from './commandTable';

export interface CommandDeps {
  state: ProjectState;
  /**
   * Starts the engine when it is off (c4mp.autoStart) and resolves after its first refresh: every command waits for it, else
   * it would say "No .c4mp folder found" right after the start.
   */
  ready?(): Promise<void>;
  /** Re-reads settings, binary and project folder, and updates the state. */
  refresh(): Promise<void>;
  /** The c4mp program found by the last refresh, or null. */
  getCommand(): C4mpCommand | null;
  extensionVersion: string;
  /** The running language server session (E11), or null: Check Project then uses the CLI. */
  getSession?(): LspSession | null;
  /** The map tab (E12a): Open Map and Reload Map. */
  map?: MapPanelHandle;
  /** Handlers from later slices (side view: newItem, openItem, changeMe, moveItem*); they replace the stubs. */
  extraHandlers?: Record<string, (...args: unknown[]) => unknown>;
}

const RECENT_KEY = 'c4mp.recentFolders';
const BROWSE = 'Browse...';
const PROJECT_FOLDER = 'the project folder';

export function projectInput(setting: string, activeFile: string | null): ProjectInput {
  const isDir = (p: string): boolean => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  return {
    setting,
    workspaceFolders: (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
    activeFile,
    home: os.homedir(),
    userDirs: userDirCandidates(process.env, os.homedir()),
    exists: (p) => fs.existsSync(p),
    isDir,
    listDirs: (p) => {
      try {
        return fs.readdirSync(p).filter((n) => isDir(path.join(p, n)));
      } catch {
        return [];
      }
    },
  };
}

function stub(title: string): () => void {
  return () => void vscode.window.showInformationMessage(`C4MP: ${title} is not built yet (Phase 17 E12)`);
}

async function errorWithLog(message: string): Promise<void> {
  const pick = await vscode.window.showErrorMessage(message, 'Show log');
  if (pick === 'Show log') showLog();
}

export function registerCommands(context: vscode.ExtensionContext, deps: CommandDeps): void {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();

  async function initPlanHere(): Promise<void> {
    const cmd = deps.getCommand();
    if (!cmd) return void vscode.window.showErrorMessage('c4mp was not found. Install it or set c4mp.path.');
    if (refuseWithoutFolder(PROJECT_FOLDER)) return;
    const dir = deps.state.get().project.repo ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!dir) return void vscode.window.showErrorMessage('Add a folder to this workspace first (File > Add Folder to Workspace...).');
    const pick = await vscode.window.showInformationMessage(`Create a .c4mp plan folder in ${dir}?`, { modal: true }, 'Create');
    if (pick !== 'Create') return;
    try {
      const r = await runC4mp(cmd, ['init', '--repo', dir], { cwd: dir, timeoutMs: 60000 });
      if (r.code !== 0) {
        log(failureLog(r));
        return await errorWithLog(failureLine(r));
      }
    } catch (e) {
      log(String(e));
      return await errorWithLog(e instanceof Error ? e.message : String(e));
    }
    const inWorkspace = (vscode.workspace.workspaceFolders ?? []).some((f) => f.uri.fsPath === dir);
    if (!inWorkspace) await vscode.workspace.getConfiguration('c4mp').update('projectFolder', dir, vscode.ConfigurationTarget.Workspace);
    await deps.refresh();
    void vscode.window.showInformationMessage(`Created .c4mp in ${dir}`);
  }

  async function setProjectFolder(): Promise<void> {
    if (refuseWithoutFolder(PROJECT_FOLDER)) return;
    const snap = deps.state.get();
    const recent = context.globalState.get<string[]>(RECENT_KEY, []);
    const candidates = snap.project.repo === null ? snap.project.candidates : [];
    const items = [...new Set([...candidates, ...recent])].map((p) => ({ label: p }));
    items.push({ label: BROWSE });
    const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Folder that holds .c4mp' });
    if (!pick) return;
    let chosen = pick.label;
    if (chosen === BROWSE) {
      const uris = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false });
      if (!uris || uris.length === 0) return;
      chosen = uris[0].fsPath;
    }
    const found = findProjectFolder(projectInput(chosen, null));
    if (found.repo === null) {
      void vscode.window.showErrorMessage(`No .c4mp folder in '${chosen}'. Pick the folder that holds .c4mp, or the .c4mp folder itself, or use "Init Plan Here".`);
      return;
    }
    await vscode.workspace.getConfiguration('c4mp').update('projectFolder', chosen, vscode.ConfigurationTarget.Workspace);
    await context.globalState.update(RECENT_KEY, [found.repo, ...recent.filter((r) => r !== found.repo)].slice(0, 8));
    await deps.refresh();
  }

  function showVersion(): void {
    const snap = deps.state.get();
    const base = `c4mp ${snap.version ?? 'not found'} - extension ${deps.extensionVersion}`;
    void vscode.window.showInformationMessage(snap.binary === 'too-old' ? `${base} (needs c4mp ${MIN_C4MP} or newer)` : base);
  }

  async function checkProject(): Promise<void> {
    const cmd = deps.getCommand();
    const snap = deps.state.get();
    if (!cmd || snap.project.repo === null) return void vscode.window.showErrorMessage(snap.project.repo === null && snap.binary === 'ok' ? snap.project.message : 'c4mp is not ready. Run "C4MP: Show Version".');
    const level = snap.settings.problemsLevel;
    const session = deps.getSession?.() ?? null;
    if (session) {
      try {
        const line = checkMessage(level, await session.check());
        log(line);
        void vscode.window.showInformationMessage(line);
        await vscode.commands.executeCommand('workbench.actions.view.problems');
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        log(msg);
        if (/timed out/.test(msg)) void vscode.window.showInformationMessage('The check took longer than 60 s. It keeps running; the Problems panel updates when it ends.');
        else await errorWithLog(msg);
      }
      return;
    }
    try {
      const r = await runC4mp(cmd, ['check', '--repo', snap.project.repo, '--format', 'json', '--min-severity', level], { cwd: snap.project.repo, timeoutMs: 120000, extraArgs: snap.settings.extraArgs });
      // `c4mp check --format json` prints a top-level array of { severity, rule, id, message }.
      let data: { severity?: string }[];
      try {
        data = JSON.parse(r.stdout) as { severity?: string }[];
      } catch {
        // a failing c4mp prints nothing (or text) on stdout: show why it failed instead of a JSON parse error
        log(failureLog(r));
        return await errorWithLog(failureLine(r));
      }
      const list = Array.isArray(data) ? data : [];
      const count = (s: string): number => list.filter((f) => f.severity === s).length;
      const line = `${list.length} findings at ${level} and up (${count('critical')} critical, ${count('warning')} warning)`;
      log(line);
      void vscode.window.showInformationMessage(line);
    } catch (e) {
      log(String(e));
      await errorWithLog(e instanceof Error ? e.message : String(e));
    }
  }

  async function exportMapCommand(): Promise<void> {
    const cmd = deps.getCommand();
    const repo = deps.state.get().project.repo;
    await exportMap({
      repo: cmd ? repo : null,
      pickChoice: async (choices) => (await vscode.window.showQuickPick(choices.map((c) => ({ label: c.label, choice: c }))))?.choice,
      pickFile: async (defaultPath, filters) => (await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(defaultPath), filters }))?.fsPath,
      run: (args, withProgress) => {
        const go = (): Promise<{ code: number | null; stderr: string }> => runC4mp(cmd as NonNullable<typeof cmd>, args, { cwd: repo as string, timeoutMs: 300000 });
        return withProgress ? Promise.resolve(vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'C4MP: exporting the map...' }, go)) : go();
      },
      showError: errorWithLog,
      showDone: async (file) => {
        const pick = await vscode.window.showInformationMessage(`Exported to ${file}`, 'Reveal in folder', 'Open');
        if (pick === 'Reveal in folder') await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(file));
        else if (pick === 'Open') await vscode.env.openExternal(vscode.Uri.file(file));
      },
    });
  }

  async function reportProblemCommand(): Promise<void> {
    const cmd = deps.getCommand();
    const snap = deps.state.get();
    const repo = snap.project.repo;
    await reportProblem({
      repo: cmd ? repo : null,
      info: { extensionVersion: deps.extensionVersion, c4mpVersion: snap.version, os: `${process.platform} ${process.arch}`, vscodeVersion: vscode.version },
      run: async (args) => {
        if (!cmd) throw new Error('c4mp was not found');
        return runC4mp(cmd, args, { cwd: repo ?? process.cwd(), timeoutMs: 60000 });
      },
      askText: () => Promise.resolve(vscode.window.showInputBox({ prompt: 'What happened?' })),
      offerIssues: async (message, url) => {
        const pick = await vscode.window.showInformationMessage(message, 'Open issues page');
        if (pick === 'Open issues page') await vscode.env.openExternal(vscode.Uri.parse(url));
      },
      showError: errorWithLog,
      showSaved: async (p) => {
        const pick = await vscode.window.showInformationMessage(`Report saved: ${p}`, 'Open');
        if (pick === 'Open') await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(p));
      },
    });
  }

  handlers.set('c4mp.start', () => undefined); // ready() below is all it does
  handlers.set('c4mp.init', initPlanHere);
  handlers.set('c4mp.setProjectFolder', setProjectFolder);
  handlers.set('c4mp.version', showVersion);
  handlers.set('c4mp.check', checkProject);
  if (deps.map) {
    const map = deps.map;
    handlers.set('c4mp.openMap', () => map.reveal());
    handlers.set('c4mp.reloadMap', () => map.reload());
  }
  handlers.set('c4mp.export', exportMapCommand);
  handlers.set('c4mp.report', reportProblemCommand);
  for (const [id, fn] of Object.entries(deps.extraHandlers ?? {})) handlers.set(id, fn);

  for (const c of COMMANDS) {
    const body = handlers.get(c.id) ?? stub(c.title.replace(/^C4MP: /, ''));
    context.subscriptions.push(
      vscode.commands.registerCommand(c.id, async (...args: unknown[]) => {
        await deps.ready?.();
        return body(...args);
      }),
    );
  }
}
