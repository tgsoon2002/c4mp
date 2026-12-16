// Adapter: open a file at a line in the column next to the map. The checks are in openSource.ts.
import * as vscode from 'vscode';
import { otherColumn } from './openSource';

export async function openFileBeside(uri: vscode.Uri, line: number, mapColumn: vscode.ViewColumn | undefined, beside: boolean): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(uri);
  const pos = new vscode.Position(Math.max(0, line - 1), 0);
  await vscode.window.showTextDocument(doc, {
    selection: new vscode.Range(pos, pos),
    preview: true,
    preserveFocus: false,
    viewColumn: beside ? (otherColumn(mapColumn) as vscode.ViewColumn) : undefined,
  });
}
