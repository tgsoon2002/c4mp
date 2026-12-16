// The vscode side of the serve controller (E12b): messages, settings, the real child process, and the four command bodies.
// The logic is in serveController.ts and serveProcess.ts (no `vscode` import there).
import * as vscode from 'vscode';
import type { ProjectState } from './projectState';
import type { C4mpCommand } from './c4mpBinary';
import { applyServePort, createServeController, SERVE_TEXT } from './serveController';
import type { ServeController } from './serveController';
import { probeEmbedded, serveLinkInfo, startServe } from './serveProcess';
import { validatePort } from './settings';
import { showLog } from './output';
import { refuseWithoutFolder } from './workspaceSetting';

const START_TIMEOUT_MS = 90000;

export interface ServeAdapter {
  controller: ServeController;
  /** Handlers for c4mp.serve.start, c4mp.serve.stop, c4mp.serve.copyLink, c4mp.changePort. */
  handlers: Record<string, (...args: unknown[]) => unknown>;
  /** What the side bar's setPort message calls. */
  applyPort(port: number): Promise<void>;
  dispose(): Promise<void>;
}

export function createServeAdapter(deps: { state: ProjectState; getCommand(): C4mpCommand | null; log(line: string): void }): ServeAdapter {
  const config = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration('c4mp');
  const settingPort = (): number => {
    const p = config().get<number>('serve.port', 0);
    return typeof p === 'number' && Number.isInteger(p) && p >= 0 && p <= 65535 ? p : 0;
  };
  const say = (text: string): void => void vscode.window.showInformationMessage(text);

  const controller = createServeController({
    getRepo: () => deps.state.get().project.repo,
    getCommand: deps.getCommand,
    settings: () => ({ port: settingPort(), stopOnClose: config().get<boolean>('serve.stopOnClose', true) }),
    remote: () => vscode.env.remoteName !== undefined,
    linkInfo: (cmd, repo) => serveLinkInfo(cmd, repo),
    probeEmbedded: (link) => probeEmbedded(link),
    spawn: (cmd, repo, port) => startServe(cmd, repo, { port, extraArgs: deps.state.get().settings.extraArgs, timeoutMs: START_TIMEOUT_MS, log: deps.log }),
    log: deps.log,
    notices: {
      say,
      refused: (info) => {
        const buttons = ['Open static map', ...(info.canStopIt ? ['Stop it and start again'] : [])];
        void vscode.window.showWarningMessage(SERVE_TEXT.refused, ...buttons).then((pick) => {
          if (pick === 'Open static map') void vscode.commands.executeCommand('c4mp.openMap');
          else if (pick === 'Stop it and start again') void controller.takeOver({ port: settingPort() });
        });
      },
      startFailed: (e) => {
        const buttons = e.kind === 'port-in-use' ? ['Change port...', 'Show log'] : ['Show log'];
        void vscode.window.showErrorMessage(e.kind === 'timeout' ? SERVE_TEXT.timeout : e.message, ...buttons).then((pick) => {
          if (pick === 'Change port...') void vscode.commands.executeCommand('c4mp.changePort');
          else if (pick === 'Show log') showLog();
        });
      },
      stoppedBySelf: (code) => {
        void vscode.window.showWarningMessage(SERVE_TEXT.stoppedBySelf(code), 'Show log').then((pick) => {
          if (pick === 'Show log') showLog();
        });
      },
    },
  });

  const PORT = 'the port';
  const applyPort = async (port: number): Promise<void> => {
    if (refuseWithoutFolder(PORT)) return;
    await applyServePort(
      {
        controller,
        saveSetting: (p) => Promise.resolve(config().update('serve.port', p, vscode.ConfigurationTarget.Workspace)),
        say,
      },
      port,
    );
  };

  const handlers: Record<string, (...args: unknown[]) => unknown> = {
    'c4mp.serve.start': () =>
      vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'C4MP: starting the live serve...' }, () => controller.start({ port: settingPort() })),
    'c4mp.serve.stop': () => controller.stop(),
    'c4mp.serve.copyLink': async () => {
      const link = controller.link();
      if (!controller.state().running || link === null) return say(SERVE_TEXT.notRunning);
      await vscode.env.clipboard.writeText(link);
      say(SERVE_TEXT.copied);
    },
    'c4mp.changePort': async () => {
      if (refuseWithoutFolder(PORT)) return; // before it asks
      const current = controller.state().port ?? settingPort();
      const text = await vscode.window.showInputBox({
        prompt: 'Port for the live serve',
        value: current > 0 ? String(current) : '',
        validateInput: (t) => validatePort(t.trim()) ?? undefined,
      });
      if (text === undefined) return;
      await applyPort(Number(text.trim()));
    },
  };

  return { controller, handlers, applyPort, dispose: () => controller.dispose() };
}
