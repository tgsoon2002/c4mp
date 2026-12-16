// Where the extension saves its settings (adapter).
import * as vscode from 'vscode';

/**
 * Saves c4mp.autoStart (b1286) for this user: it is a personal choice, not one for everybody who opens the repo. When the
 * workspace settings already hold a value, that value wins in VS Code, so then it is changed there.
 */
export async function saveAutoStart(on: boolean): Promise<void> {
  const config = vscode.workspace.getConfiguration('c4mp');
  const inWorkspace = config.inspect<boolean>('autoStart')?.workspaceValue !== undefined;
  await config.update('autoStart', on, inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
}

/**
 * True when this window has no workspace settings, and then says so: only a window with a folder or a saved workspace file
 * has them, in any other window VS Code refuses the write with a raw error. `what` is the thing to save ("the port").
 */
export function refuseWithoutFolder(what: string): boolean {
  if ((vscode.workspace.workspaceFolders ?? []).length > 0 || vscode.workspace.workspaceFile !== undefined) return false;
  void vscode.window.showErrorMessage(`Open a folder first (File > Open Folder...): ${what} is saved in its settings.`);
  return true;
}
