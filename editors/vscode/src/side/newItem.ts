// "+ New item" (adapter): title -> kind -> status -> board, then `c4mp board add`. Esc at any step writes nothing.
import * as vscode from 'vscode';
import { parseBoardIds } from './boardData';
import { MOVE_STATUSES, NEW_ITEM_KINDS, newItemArgv } from './boardWrite';
import type { MoveStatus, NewKind } from './boardWrite';
import { failureLine, failureLog } from '../runC4mp';
import { boundRun, repoOf } from './sideContext';
import type { SideDeps } from './sideContext';
import { log } from '../output';

const STATUS_LABEL: Record<MoveStatus, string> = { planned: 'Planned', 'in-progress': 'In progress', done: 'Done' };
const cap = (s: string): string => s[0].toUpperCase() + s.slice(1);

/** Returns true when an item was added. */
export async function newItem(deps: SideDeps, me: string | null): Promise<boolean> {
  const run = boundRun(deps);
  const repo = repoOf(deps);
  if (!run || repo === null) {
    void vscode.window.showErrorMessage('c4mp is not ready. Run "C4MP: Show Version".');
    return false;
  }
  const title = await vscode.window.showInputBox({ title: 'New item', prompt: 'Title', validateInput: (t) => (t.trim() === '' ? 'A title is needed.' : null) });
  if (title === undefined) return false;
  const kind = await vscode.window.showQuickPick(
    NEW_ITEM_KINDS.map((k) => ({ label: cap(k), value: k as NewKind })),
    { title: 'New item: kind' },
  );
  if (!kind) return false;
  const status = await vscode.window.showQuickPick(
    MOVE_STATUSES.map((s) => ({ label: STATUS_LABEL[s], value: s })),
    { title: 'New item: status' },
  );
  if (!status) return false;
  let boards: string[];
  try {
    const r = await run(['board', 'list', '--json']);
    if (r.code !== 0) throw new Error(failureLine(r));
    boards = parseBoardIds(r.stdout);
  } catch (e) {
    void vscode.window.showErrorMessage(`Board could not be read: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
  if (boards.length === 0) {
    void vscode.window.showErrorMessage('No board in this project yet. Create one with: c4mp board add --board <id> --title ... --kind task --yes');
    return false;
  }
  let board = boards[0];
  if (boards.length > 1) {
    const pick = await vscode.window.showQuickPick(boards, { title: 'New item: board' });
    if (pick === undefined) return false;
    board = pick;
  }
  const r = await run(newItemArgv(repo, { title: title.trim(), kind: kind.value, status: status.value, me, board }));
  if (r.code !== 0) {
    log(failureLog(r));
    void vscode.window.showErrorMessage(failureLine(r));
    return false;
  }
  return true;
}
