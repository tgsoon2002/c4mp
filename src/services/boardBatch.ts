/**
 * b442: `board apply <file>` (alias `board batch`): many board changes from one ops file
 * `{ "schemaVersion": 1, "ops": [{ "op": "add" | "set" | "link" | ..., ... }] }`, the fields being the argument and option
 * names of the single board commands (camelCase as in --json, or the --kebab-case spelling). The ops are folded on ONE
 * opened board through the same builders as the single commands (addBoardItem, setBoardItem, linkBoardItem of
 * boardEdit.ts, the pure operations of board/ops.ts), each op seeing the file as the ops before it left it; then ONE
 * guarded write (runBoardOp: re-parse check, only with --yes, atomic). All or nothing: the first refused op refuses the
 * batch as `ops[i]: ...` and nothing is written. An op already done is skipped with a note, so a re-run of the same file
 * changes nothing (add: an item with the same title and kind on that board is "already there"). Ids are minted, so an
 * add may carry `"ref": "name"` and a later op names that item as `@name` (id, parent, depends and the
 * add/remove-depends lists); `@prev` is the item of the add just before (b1162 for the batch case).
 * The file reader is the shared one of util/opsFile.ts (envelope, schemaVersion, ops[i] errors, unknown keys).
 * L3: imports nothing from src/cli/.
 */
import type { BoardFile, Plan, UnresolvedTarget } from '../types';
import { checkOpKeys, readOpsText } from '../util/opsFile';
import type { OpEntry, OpShape } from '../util/opsFile';
import {
  BoardRefusal, addBoardItem, boardIdFor, editBase, linkBoardItem, openBoard, runBoardOp, setBoardItem,
} from './boardEdit';
import type { BoardEditBase, BoardFlags, BoardOpOutcome, OpenedBoard } from './boardEdit';
import {
  addGroup, createBoard, deleteBoard, findBoardGroup, isOpError, moveItem, orderGroups, removeGroup, removeItem, renameBoard, renameDocPaths, setBoardArchived,
} from '../board/ops';
import type { BulkMinted, OpError, OpOk } from '../board/ops';
import type { LookupItem } from '../util/lookup';
import { CMD_NAME } from '../constants';
import { refsOfList, resolveRef, substituteRefs } from '../board/refs';

/** The op names of a board ops file, in the order the help lists them. */
export const BOARD_APPLY_OPS = [
  'add', 'set', 'link', 'unlink', 'remove', 'move', 'create', 'rename', 'archive', 'unarchive', 'delete', 'group-add', 'group-remove', 'group-order', 'docs-rename',
] as const;
export type BoardApplyOpName = (typeof BOARD_APPLY_OPS)[number];

/** The add fields that name an item (so `@ref` is allowed there): comma lists for depends and the -depends lists. */
const ITEM_REF_KEYS = ['id', 'parent', 'depends', 'addDepends', 'removeDepends'];

/** Keys of each op: the single command's argument names (required) and option names (Commander's camelCase keys). */
const SHAPES: Record<BoardApplyOpName, OpShape> = {
  add: {
    required: ['title', 'kind'],
    strings: ['ref', 'board', 'boardName', 'status', 'owner', 'parent', 'depends', 'tags', 'link', 'start', 'due', 'group', 'descriptionFile', 'size', 'sprint', 'priority'],
    texts: ['description', 'outcome'],
    lists: ['doc'],
  },
  set: {
    required: ['id'],
    strings: ['status', 'title', 'owner', 'kind', 'parent', 'depends', 'tags', 'start', 'due', 'group', 'descriptionFile', 'appendDescriptionFile', 'prependDescriptionFile', 'size', 'sprint', 'priority'],
    texts: ['description', 'appendDescription', 'prependDescription', 'outcome'],
    lists: ['addDepends', 'removeDepends', 'addTag', 'removeTag', 'doc', 'addDoc', 'removeDoc'],
  },
  link: { required: ['id', 'target'] },
  unlink: { required: ['id', 'target'] },
  remove: { required: ['id'] },
  move: { required: ['id', 'board'] },
  create: { required: ['board'], strings: ['name'] },
  rename: { required: ['board'], strings: ['name', 'id'] },
  archive: { required: ['board'] },
  unarchive: { required: ['board'] },
  delete: { required: ['board'] },
  'group-add': { required: ['name'], strings: ['board'] },
  'group-remove': { required: ['name'], strings: ['board'] },
  'group-order': { required: ['names'], strings: ['board'] },
  'docs-rename': { required: ['old', 'new'] },   // b446
};
/** Keys that may also be given as a list (joined with commas, as the single command takes them). */
const COMMA_KEYS = ['depends', 'tags', 'link'];
/** Options of board apply itself: never per op. */
const APPLY_OPTIONS = ['yes', 'json', 'repo'];
const REF_RE = /^[A-Za-z0-9_-]+$/;

/** One checked op of a board ops file. `label` is how the report names it (`set b3`, `add task "Fix header"`). */
export interface BoardApplyOp {
  index: number;
  op: BoardApplyOpName;
  fields: Record<string, unknown>;
  label: string;
}

const camel = (k: string): string => k.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
const s = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function labelOf(op: BoardApplyOpName, f: Record<string, unknown>): string {
  if (op === 'add') return `add ${s(f.kind)} "${s(f.title)}"${f.ref !== undefined ? ` (ref ${s(f.ref)})` : ''}`;
  if (op === 'link' || op === 'unlink') return `${op} ${s(f.id)} ${s(f.target)}`;
  if (op === 'set' || op === 'remove') return `${op} ${s(f.id)}`;
  if (op === 'move') return `move ${s(f.id)} --board ${s(f.board)}`;
  if (op === 'docs-rename') return `docs-rename ${s(f.old)} ${s(f.new)}`;
  if (op.startsWith('group-')) return `${op} ${op === 'group-order' ? (f.names as string[]).join(',') : s(f.name)}${f.board !== undefined ? ` --board ${s(f.board)}` : ''}`;
  return `${op} ${s(f.board)}`;
}

/** The `@name` values of one op's item fields (comma lists split). */
function refsIn(f: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of ITEM_REF_KEYS) {
    const v = f[k];
    for (const x of Array.isArray(v) ? v : [v]) {
      if (typeof x === 'string') out.push(...refsOfList(x));
    }
  }
  return out;
}

/**
 * b442: the ops file text to checked ops (nothing needs the board yet). The first bad op i is refused as `ops[i]: ...`:
 * unknown op or key (did you mean), a missing or mistyped field, an option of board apply itself, a bad or repeated
 * ref, an `@name` no earlier add defines. Returns the message on error.
 */
export function parseBoardApplyOps(text: string): BoardApplyOp[] | string {
  const read = readOpsText(text, 'the ops file', BOARD_APPLY_OPS);
  if (!read.ok) return read.message;
  const ops: BoardApplyOp[] = [];
  const refs = new Set<string>();
  let anyAdd = false;
  for (const entry of read.ops) {
    const at = (m: string): string => `ops[${entry.index}]: ${m}`;
    const op = entry.op as BoardApplyOpName;
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entry.fields)) {
      if (APPLY_OPTIONS.includes(k)) return at(`'${k}' is an option of board apply itself, not of one op`);
      fields[camel(k)] = v;
    }
    const shape = SHAPES[op];
    for (const k of shape.lists ?? []) if (typeof fields[k] === 'string') fields[k] = [fields[k]];
    for (const k of COMMA_KEYS) if (Array.isArray(fields[k]) && (fields[k] as unknown[]).every((x) => typeof x === 'string')) fields[k] = (fields[k] as string[]).join(',');
    if (op === 'group-order') {
      if (typeof fields.names === 'string') fields.names = fields.names.split(',').map((x) => x.trim()).filter((x) => x !== '');
      const bad = checkOpKeys({ ...entry, fields }, { ...shape, required: [], lists: ['names'] });
      if (bad) return at(bad);
      if (!Array.isArray(fields.names) || fields.names.length === 0) return at(`'names' is required for group-order (a list or a comma list of every group)`);
    } else {
      const bad = checkOpKeys({ ...entry, fields } as OpEntry, shape);
      if (bad) return at(bad);
    }
    for (const name of refsIn(fields)) {
      if (name === 'prev' ? !anyAdd : !refs.has(name)) {
        return at(name === 'prev' ? `'@prev' names the item of the add before it, and no add comes before this op` : `'@${name}' names no earlier add with "ref": "${name}"`);
      }
    }
    if (op === 'add') {
      const ref = s(fields.ref);
      if (ref !== undefined) {
        if (!REF_RE.test(ref) || ref === 'prev') return at(`ref '${ref}' must be letters, digits, - or _ (and not 'prev')`);
        if (refs.has(ref)) return at(`ref '${ref}' is used by an earlier add`);
        refs.add(ref);
      }
      anyAdd = true;
    }
    if (op === 'set' && Object.keys(fields).length === 1) return at('set needs at least one field to change (status, title, addTag, ...)');
    if (op === 'rename' && fields.name === undefined && fields.id === undefined) return at(`rename needs 'name' and/or 'id' (the new id)`);
    ops.push({ index: entry.index, op, fields, label: labelOf(op, fields) });
  }
  return ops;
}

/** One op's result inside the fold. */
type Step = { next: BoardFile; lines: string[] } | { skip: string } | OpError;

/** Why a link target names no single plan element with a uid, as one refusal (the single command prints the same facts). */
function unresolvedError(target: string, u: UnresolvedTarget): OpError {
  if (u.reason === 'no-plan') return { error: `no plan found (${CMD_NAME} plan generate starts one)`, reasons: [] };
  const line = (m: LookupItem): string => `${m.uid ?? '(no uid)'}  ${m.fqn ?? m.id}  ${m.title}`;
  if (u.reason === 'none') return { error: `no element matches '${target}'`, reasons: u.closest.map(line) };
  if (u.reason === 'ambiguous') return { error: `'${target}' matches ${u.matches.length} elements, use a uid`, reasons: u.matches.map(line) };
  return { error: `'${u.item.fqn ?? u.item.id}' has no uid; run ${CMD_NAME} plan ids to give every element a uid`, reasons: [] };
}

/** An OpOk of ops.ts as a step: the same file back means nothing changed (already done). */
function fromOp(cur: BoardFile, r: OpOk | OpError, already: string): Step {
  if (isOpError(r)) return r;
  return r.file === cur ? { skip: already } : { next: r.file, lines: r.lines };
}

/** Replace `@name` in the item fields with the minted id (comma lists too; the one resolver of board/refs.ts). */
function withIds(fields: Record<string, unknown>, idOf: (name: string) => string): Record<string, unknown> {
  const out = { ...fields };
  const sub = (v: string): string => substituteRefs(v, idOf);
  for (const k of ITEM_REF_KEYS) {
    const v = out[k];
    if (typeof v === 'string') out[k] = sub(v);
    else if (Array.isArray(v)) out[k] = (v as string[]).map(sub);
  }
  return out;
}

/** The board an add goes to when the op names none: the only open board (as board add picks it); undefined = add decides (and refuses). */
function addBoardOf(cur: BoardFile, wanted: string | undefined): string | undefined {
  if (wanted !== undefined) return wanted.trim();
  const open = cur.boards.filter((b) => !b.archived);
  return open.length === 1 ? open[0].id : undefined;
}

/** One op on `cur`. Item writes reuse the single commands' builders on a base opened at `cur`. */
function stepOf(repoRoot: string, opened: OpenedBoard, cur: BoardFile, op: BoardApplyOp, f: BoardFlags, plan: () => Plan | null, today: string): Step & { id?: string } {
  const base: BoardEditBase = { opened: { ...opened, data: cur }, plan, batch: true };
  const id = s(f.id);
  const boardId = s(f.board);
  switch (op.op) {
    case 'add': {
      const title = (s(f.title) ?? '').trim();
      const kind = (s(f.kind) ?? '').trim();
      const on = addBoardOf(cur, boardId);
      const twin = cur.boards.filter((b) => b.id === on).flatMap((b) => b.items).find((i) => i.title === title && i.kind === kind);
      if (twin) return { skip: `board '${on}' already has ${twin.id} "${title}" (${kind})`, id: twin.id };
      const a = addBoardItem(repoRoot, f, base);
      return { next: a.next, lines: a.lines, id: a.item.id };
    }
    case 'set': {
      const c = setBoardItem(repoRoot, id!, f, base);
      return c.kind === 'nothing' ? { skip: ['no field changes', ...c.notes.map((n) => n.trim())].join('; ') } : { next: c.next, lines: c.lines };
    }
    case 'link':
    case 'unlink': {
      const c = linkBoardItem(repoRoot, id!, s(f.target)!, op.op === 'unlink', base);
      if (c.kind === 'unresolved') return unresolvedError(s(f.target)!, c);
      return c.kind === 'nothing' ? { skip: op.op === 'link' ? 'already linked' : 'not linked' } : { next: c.next, lines: c.lines };
    }
    case 'remove': {
      if (!cur.boards.some((b) => b.items.some((i) => i.id === id))) return { skip: `no item '${id}' (already removed)` };
      return fromOp(cur, removeItem(cur, id!, { today }), '');
    }
    case 'move': {
      const home = cur.boards.find((b) => b.items.some((i) => i.id === id));
      if (home && home.id === boardId) return { skip: `'${id}' is already in board '${boardId}'` };
      return fromOp(cur, moveItem(cur, id!, boardId!, { today }), '');
    }
    case 'create': {
      const there = cur.boards.find((b) => b.id === boardId?.trim());
      const name = s(f.name)?.trim();
      // a board of that id and name is "already created", also when a later op of the same file archived it (a re-run)
      if (there && (name === undefined || name === there.name)) return { skip: `board '${there.id}' already exists (${there.name})${there.archived ? ', archived' : ''}` };
      return fromOp(cur, createBoard(cur, boardId!, s(f.name), { today }), '');
    }
    case 'rename': {
      const to = { id: s(f.id), name: s(f.name) };
      const newId = to.id?.trim();
      const nameOk = (name: string): boolean => to.name === undefined || to.name.trim() === name;
      const there = cur.boards.find((b) => b.id === boardId);
      // done: the board already has that id and name, or (a re-run) it is gone and the new id carries the new name
      const renamed = there === undefined && newId !== undefined ? cur.boards.find((b) => b.id === newId) : undefined;
      const done = there !== undefined ? (newId === undefined || newId === there.id) && nameOk(there.name) : renamed !== undefined && nameOk(renamed.name);
      if (done) return { skip: `board '${(there ?? renamed)!.id}' already has that id and name` };
      return fromOp(cur, renameBoard(cur, boardId!, to, { today }), '');
    }
    case 'archive':
    case 'unarchive': {
      return fromOp(cur, setBoardArchived(cur, boardId!, op.op === 'archive', { today }), `board '${boardId}' is already ${op.op === 'archive' ? 'archived' : 'open'}`);
    }
    case 'delete': {
      if (!cur.boards.some((b) => b.id === boardId)) return { skip: `no board '${boardId}' (already deleted)` };
      return fromOp(cur, deleteBoard(cur, boardId!, { today }), '');
    }
    case 'group-add':
    case 'group-remove':
    case 'group-order': {
      const bid = boardIdFor(cur, boardId);
      if (typeof bid !== 'string') return bid;
      const board = cur.boards.find((b) => b.id === bid);
      const name = s(f.name) ?? '';
      if (op.op === 'group-add') {
        const g = board ? findBoardGroup(board, name) : undefined;
        if (g) return { skip: `board '${bid}' already has a group '${g.name}' (id ${g.id})` };
        return fromOp(cur, addGroup(cur, bid, name, { today }), '');
      }
      if (op.op === 'group-remove') {
        if (board && !findBoardGroup(board, name)) return { skip: `board '${bid}' has no group '${name}' (already removed)` };
        return fromOp(cur, removeGroup(cur, bid, name, { today }), '');
      }
      const r = orderGroups(cur, bid, f.names as string[], { today });
      if (isOpError(r)) return r;
      const before = board?.groups;
      const after = r.file.boards.find((b) => b.id === bid)?.groups;
      if (before !== undefined && JSON.stringify(before) === JSON.stringify(after)) return { skip: `the groups of board '${bid}' are already in that order` };
      return { next: r.file, lines: r.lines };
    }
    case 'docs-rename': {
      const r = renameDocPaths(cur, s(f.old)!, s(f.new)!, { today });
      return isOpError(r) || r.file !== cur ? fromOp(cur, r, '') : { skip: r.lines.join('; ') };
    }
  }
}

/**
 * b442: fold `ops` on the board of `repoRoot` and write the result ONCE (runBoardOp: the re-parse check, the guarded
 * atomic writer, only with `yes` and only when the file changed). The first refused op refuses the whole batch as
 * `ops[i]: ...` (its reasons kept) and nothing is written. The result lines: one count line, then per op `ops[i] <label>:`
 * and its change lines, or `ops[i] <label>: already done, skipped (...)`. `minted` lists every add: { index, id, ref? }.
 * Dry run and --yes on the same board and day give the same file: ids are minted from the file as the ops left it.
 */
export function applyBoardOps(repoRoot: string, ops: BoardApplyOp[], yes: boolean): BoardOpOutcome {
  const opened = openBoard(repoRoot);
  const plan = editBase(repoRoot, opened).plan;
  return runBoardOp(repoRoot, yes, (data, today) => {
    let cur = data;
    const refs = new Map<string, string>();
    let prev: string | undefined;
    const body: string[] = [];
    const minted: BulkMinted[] = [];
    let applied = 0;
    let skipped = 0;
    for (const op of ops) {
      const at = `ops[${op.index}]`;
      let step: Step & { id?: string };
      try {
        const f = withIds(op.fields, (name) => resolveRef(name, refs, prev)!);
        step = stepOf(repoRoot, opened, cur, op, f, plan, today);
      } catch (err) {
        if (!(err instanceof BoardRefusal)) throw err;
        const [message, ...rest] = err.message.split('\n');
        step = { error: message, reasons: rest.map((l) => l.trim()).filter(Boolean) };
      }
      if ('error' in step) return { error: `${at}: ${step.error} (${op.label}; nothing written)`, reasons: step.reasons };
      if (step.id !== undefined) {
        prev = step.id;
        const ref = s(op.fields.ref);
        if (ref !== undefined) refs.set(ref, step.id);
      }
      if ('skip' in step) {
        skipped++;
        body.push(`${at} ${op.label}: already done, skipped (${step.skip})`);
        continue;
      }
      applied++;
      if (op.op === 'add') minted.push({ index: op.index, id: step.id!, ...(s(op.fields.ref) !== undefined ? { ref: s(op.fields.ref) } : {}) });
      body.push(`${at} ${op.label}:`, ...step.lines.map((l) => `  ${l}`));
      cur = step.next;
    }
    const head = `${ops.length} op${ops.length === 1 ? '' : 's'}: ${applied} to apply, ${skipped} already done`;
    return { file: cur, lines: [head, ...body], minted };
  }, opened);
}
