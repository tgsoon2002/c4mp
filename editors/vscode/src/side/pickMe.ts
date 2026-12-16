// "Who are you?" picker (adapter). The pure rules are in meRows.ts.
import * as vscode from 'vscode';
import { readMe, setMe } from '../me';
import type { MeState, RunFn } from '../me';
import { TYPE_A_NAME, meRows, nameOfTypedRow, pickRows, typedRow, validateMeName } from './meRows';

export { meRows } from './meRows';

/** Shows the picker; saves with `c4mp config set me`. Resolves to the new state, or null when cancelled (nothing saved). */
export async function pickMe(run: RunFn, owners: string[], current: MeState): Promise<MeState | null> {
  const rows = meRows(current.me, current.source, owners).rows;
  // The typed text is offered as a row (`Use "<text>"`), so Enter accepts a name no row matches (b1222).
  // pickRows puts it after an owner that contains the text, so Enter does not steal that owner.
  const itemsFor = (value: string): vscode.QuickPickItem[] => pickRows(value, rows).map((label) => ({ label }));
  const qp = vscode.window.createQuickPick<vscode.QuickPickItem>();
  qp.title = 'Who are you?';
  qp.placeholder = current.me ? `Now: ${current.me}. Type your name or pick one` : 'Type your name or pick one';
  qp.ignoreFocusOut = true; // views that load take the focus; only Esc or an answer closes the list (b1279)
  qp.items = itemsFor('');
  const pick = await new Promise<string | undefined>((resolve) => {
    qp.onDidChangeValue((value) => {
      qp.items = itemsFor(value);
    });
    qp.onDidAccept(() => {
      const label = qp.selectedItems[0]?.label ?? (qp.value.trim() === '' ? null : typedRow(qp.value, rows));
      if (label === null) return;
      resolve(label);
      qp.hide();
    });
    qp.onDidHide(() => resolve(undefined));
    qp.show();
  });
  qp.dispose();
  if (pick === undefined) return null;
  let name = rows.includes(pick) ? pick : (nameOfTypedRow(pick) ?? pick);
  if (pick === TYPE_A_NAME) {
    const typed = await vscode.window.showInputBox({ title: 'Who are you?', ignoreFocusOut: true, prompt: 'Your name as it appears on board items', validateInput: (t) => validateMeName(t) });
    if (typed === undefined) return null;
    name = typed.trim();
  }
  try {
    await setMe(run, name);
  } catch (e) {
    void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    return null;
  }
  return readMe(run);
}
