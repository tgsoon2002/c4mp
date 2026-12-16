// The argv of the two board writes. Pure: no `vscode` import. newItem.ts and moveItem.ts (adapters) use it.
export type MoveStatus = 'planned' | 'in-progress' | 'done';
export type NewKind = 'task' | 'bug' | 'feature' | 'issue';

/** Task first, then Bug, Feature, Issue (K, b1137). `decision` and `question` are left out on purpose. */
export const NEW_ITEM_KINDS: readonly NewKind[] = ['task', 'bug', 'feature', 'issue'];
export const MOVE_STATUSES: readonly MoveStatus[] = ['planned', 'in-progress', 'done'];

export interface NewItemForm {
  title: string;
  kind: NewKind;
  status: MoveStatus;
  me: string | null;
  board: string;
}

export function newItemArgv(repo: string, f: NewItemForm): string[] {
  return ['board', 'add', '--repo', repo, '--title', f.title, '--kind', f.kind, '--status', f.status, ...(f.me ? ['--owner', f.me] : []), '--board', f.board, '--yes'];
}

/** `board set --status` moves an item between statuses; `board move` would change its board (not wanted). */
export function statusArgv(repo: string, id: string, status: MoveStatus): string[] {
  return ['board', 'set', id, '--status', status, '--repo', repo, '--yes'];
}

export const ITEM_ID = /^b[0-9]+$/;
