// Right-click status change (adapter): `c4mp board set <id> --status <s> --repo <repo> --yes`. Never --outcome, never `board move`.
import * as vscode from 'vscode';
import { statusArgv } from './boardWrite';
import type { MoveStatus } from './boardWrite';
import { failureLine, failureLog } from '../runC4mp';
import { boundRun, repoOf } from './sideContext';
import type { SideDeps } from './sideContext';
import { log } from '../output';

export { statusArgv } from './boardWrite';

/** `current` is the status the page last showed for this id, or null when unknown; the same status runs nothing. */
export async function moveItem(deps: SideDeps, arg: { id: string; status: MoveStatus }, current: string | null): Promise<boolean> {
  if (current === arg.status) return false;
  const run = boundRun(deps);
  const repo = repoOf(deps);
  if (!run || repo === null) {
    void vscode.window.showErrorMessage('c4mp is not ready. Run "C4MP: Show Version".');
    return false;
  }
  const r = await run(statusArgv(repo, arg.id, arg.status));
  if (r.code !== 0) {
    log(failureLog(r));
    void vscode.window.showErrorMessage(failureLine(r));
    return false;
  }
  return true;
}
