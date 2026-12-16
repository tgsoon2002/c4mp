// The message router: the webview posts only `{ c4mp: string, ... }` from a fixed list; anything else is dropped.
// Pure: no `vscode` import. sideViews.ts (adapter) acts on the returned Action.
import { COMMANDS } from '../commandTable';
import { validatePort } from '../settings';
import { ITEM_ID } from './boardWrite';

export type Action =
  | { t: 'chip'; who?: 'mine' | 'all'; status?: 'in-progress' | 'planned' }
  | { t: 'item'; id: string }
  | { t: 'newItem' }
  | { t: 'command'; id: string }
  | { t: 'changeMe' }
  | { t: 'level'; value: 'critical' | 'warning' | 'info' }
  | { t: 'theme'; value: 'auto' | 'light' | 'dark' }
  | { t: 'autoStart'; on: boolean }
  | { t: 'setPort'; port: number }
  | { t: 'showLog' }
  | { t: 'releasePage' }
  | { t: 'planForFile'; file: string }
  | { t: 'openAt'; file: string; line: number }
  | { t: 'reveal'; id: string }
  | { t: 'arch'; id: string; alt: boolean }
  | { t: 'archToggle'; id: string }
  | { t: 'problem'; uri: string; line: number; character: number; endLine: number; endCharacter: number };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
/** A plan element id (fqn): letters, digits, `_`, `.`, `-`; at most 300. */
const isPlanId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 300 && /^[A-Za-z0-9_.-]+$/.test(v);
/** A repo-relative path from a webview: not empty, not absolute, no `..` segment, no drive, no NUL. */
export function isRepoPath(v: unknown): v is string {
  if (typeof v !== 'string' || v === '' || v.length > 1000 || v.includes('\0')) return false;
  if (v.startsWith('/') || v.startsWith('\\') || /^[A-Za-z]:/.test(v)) return false;
  return !v.split(/[\\/]/).some((s) => s === '..');
}

/** The id of the last right-clicked row, kept 10 s (the fallback when the menu command gets no argument). */
export class CtxMemory {
  private id: string | null = null;
  private at = 0;
  set(id: string, now: number): void {
    this.id = id;
    this.at = now;
  }
  get(now: number): string | null {
    return this.id !== null && now - this.at <= 10_000 ? this.id : null;
  }
}

const has = (list: readonly string[], v: unknown): v is string => typeof v === 'string' && list.includes(v);

/** Returns the Action to run, or null (dropped, or handled here: `ctx` only fills `ctxMem`). */
export function routeMessage(msg: unknown, ctxMem: CtxMemory, now: number): Action | null {
  if (typeof msg !== 'object' || msg === null) return null;
  const m = msg as Record<string, unknown>;
  switch (m.c4mp) {
    case 'chip':
      if (has(['mine', 'all'], m.who)) return { t: 'chip', who: m.who as 'mine' | 'all' };
      if (has(['in-progress', 'planned'], m.status)) return { t: 'chip', status: m.status as 'in-progress' | 'planned' };
      return null;
    case 'item':
      return typeof m.id === 'string' && ITEM_ID.test(m.id) ? { t: 'item', id: m.id } : null;
    case 'newItem':
      return { t: 'newItem' };
    case 'command':
      return typeof m.id === 'string' && COMMANDS.some((c) => c.id === m.id) ? { t: 'command', id: m.id } : null;
    case 'changeMe':
      return { t: 'changeMe' };
    case 'level':
      return has(['critical', 'warning', 'info'], m.value) ? { t: 'level', value: m.value as 'critical' | 'warning' | 'info' } : null;
    case 'theme':
      return has(['auto', 'light', 'dark'], m.value) ? { t: 'theme', value: m.value as 'auto' | 'light' | 'dark' } : null;
    case 'autoStart':
      return typeof m.on === 'boolean' ? { t: 'autoStart', on: m.on } : null;
    case 'setPort':
      return typeof m.port === 'number' && validatePort(String(m.port)) === null ? { t: 'setPort', port: m.port } : null;
    case 'showLog':
      return { t: 'showLog' };
    case 'releasePage':
      return { t: 'releasePage' };
    case 'planForFile':
      return isRepoPath(m.file) ? { t: 'planForFile', file: m.file } : null;
    case 'openAt':
      return isRepoPath(m.file) && isNum(m.line) ? { t: 'openAt', file: m.file, line: m.line } : null;
    case 'reveal':
      return isPlanId(m.id) ? { t: 'reveal', id: m.id } : null;
    case 'arch':
      return isPlanId(m.id) ? { t: 'arch', id: m.id, alt: m.alt === true } : null;
    case 'archToggle':
      return isPlanId(m.id) ? { t: 'archToggle', id: m.id } : null;
    case 'problem':
      return typeof m.uri === 'string' && isNum(m.line) && isNum(m.character) && isNum(m.endLine) && isNum(m.endCharacter)
        ? { t: 'problem', uri: m.uri, line: m.line, character: m.character, endLine: m.endLine, endCharacter: m.endCharacter }
        : null;
    case 'ctx':
      if (typeof m.id === 'string' && ITEM_ID.test(m.id)) ctxMem.set(m.id, now);
      return null;
    default:
      return null;
  }
}

export const MOVE_COMMAND_STATUS: Readonly<Record<string, 'planned' | 'in-progress' | 'done'>> = {
  'c4mp.moveItem.planned': 'planned',
  'c4mp.moveItem.inProgress': 'in-progress',
  'c4mp.moveItem.done': 'done',
};

/** The item id for c4mp.moveItem: the argument (string `id`, from the context object or direct call), else the last `ctx` id (10 s), else null. */
export function resolveMoveId(arg: unknown, ctxMem: CtxMemory, now: number): string | null {
  const id = typeof arg === 'object' && arg !== null ? (arg as { id?: unknown }).id : undefined;
  if (typeof id === 'string' && ITEM_ID.test(id)) return id;
  return ctxMem.get(now);
}
