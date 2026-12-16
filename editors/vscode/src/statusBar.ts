// The status bar item: serve state and problem count; click opens the Plan checks section. The text is pure (statusBarText.ts).
import * as vscode from 'vscode';
import type { ProjectState } from './projectState';
import type { ProblemsStore } from './problemsStore';
import { statusBarText } from './statusBarText';

export { statusBarText, checkMessage, CHOOSE_BINARY_COMMAND } from './statusBarText';

export interface ServeStateSource {
  get(): { running: boolean; port: number | null };
  onDidChange?(listener: () => void): { dispose(): void };
}

export function registerStatusBar(context: vscode.ExtensionContext, deps: { state: ProjectState; store: ProblemsStore; serve?: ServeStateSource }): void {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  const render = (): void => {
    const snap = deps.state.get();
    const c = deps.store.counts();
    const t = statusBarText({
      binary: snap.binary,
      project: snap.project.repo !== null,
      serve: deps.serve?.get() ?? { running: false, port: null },
      counts: c,
    });
    item.text = t.text;
    item.tooltip = t.tooltip;
    item.command = t.command;
    item.show();
  };
  const subs = [deps.state.onDidChange(render), deps.store.onDidChange(render)];
  const serveSub = deps.serve?.onDidChange?.(render);
  context.subscriptions.push(item, { dispose: () => subs.forEach((s) => s.dispose()) }, { dispose: () => serveSub?.dispose() });
  render();
}
