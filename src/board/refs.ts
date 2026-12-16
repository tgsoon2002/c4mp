/**
 * b442 / b1162: how a board write names an item it cannot know the id of yet, ONE resolver for every front door:
 * `board apply` (boardBatch.ts), `board add --from-file` (expandBulk, ops.ts) and the single `board add` (boardEdit.ts).
 * - `@x`: the item made in the same call with `"ref": "x"`; `@prev`: the item made just before (in file order).
 *   A single `board add` is one item, so it has no `@` names (b1162: refused, pointing to --from-file / board apply).
 * - `title:<text>`: the ONE existing item with that title (trimmed, case-insensitive); none or several are refused,
 *   the candidates listed.
 * Pure, no fs.
 */
import type { BoardFile } from '../types';
import { CMD_NAME } from '../constants';

/** The name of `@prev`: the item made just before. */
export const PREV_REF = 'prev';
const TITLE_PREFIX = 'title:';

/** `@x` -> `x`; anything else -> undefined. */
export function refName(token: string): string | undefined {
  const t = token.trim();
  return t.startsWith('@') ? t.slice(1) : undefined;
}

/**
 * The id `@name` stands for: `@prev` = `prev` (the item made just before), else the id `refs` minted for that name.
 * Undefined = no such item yet (the caller says why in its own words: `ops[i]`, `items[i]`).
 */
export function resolveRef(name: string, refs: ReadonlyMap<string, string>, prev: string | undefined): string | undefined {
  return name === PREV_REF ? prev : refs.get(name);
}

/** Every `@name` of a comma list (`"@api, b3, @prev"` -> ['api', 'prev']). */
export function refsOfList(value: string): string[] {
  return value.split(',').map(refName).filter((n): n is string => n !== undefined);
}

/** A comma list with each `@name` replaced by `idOf(name)` (the other parts trimmed, kept). */
export function substituteRefs(value: string, idOf: (name: string) => string): string {
  return value.split(',').map((p) => { const n = refName(p); return n !== undefined ? idOf(n) : p.trim(); }).join(',');
}

/** `title:Login API` -> `Login API`; anything else -> undefined. */
export function titleQuery(token: string): string | undefined {
  const t = token.trim();
  return t.toLowerCase().startsWith(TITLE_PREFIX) ? t.slice(TITLE_PREFIX.length).trim() : undefined;
}

/**
 * b1162: the id of the ONE item titled `title` in the whole file (trimmed, case-insensitive). None or several:
 * `{ error, candidates }` (candidates: `id  board  title`, for several the matches, for none the items whose title
 * contains the text, at most 10).
 */
export function itemIdByTitle(file: BoardFile, title: string): { id: string } | { error: string; candidates: string[] } {
  const want = title.trim().toLowerCase();
  if (want === '') return { error: `'title:' needs a title after it`, candidates: [] };
  const all = file.boards.flatMap((b) => b.items.map((item) => ({ board: b.id, item })));
  const line = (m: (typeof all)[number]): string => `${m.item.id}  ${m.board}  ${m.item.title}`;
  const hits = all.filter((m) => m.item.title.trim().toLowerCase() === want);
  if (hits.length === 1) return { id: hits[0].item.id };
  if (hits.length > 1) return { error: `'title:${title.trim()}' matches ${hits.length} items; use the id`, candidates: hits.map(line) };
  const near = all.filter((m) => m.item.title.toLowerCase().includes(want)).slice(0, 10);
  return { error: `'title:${title.trim()}' matches no item${near.length > 0 ? '; titles that contain it:' : ''}`, candidates: near.map(line) };
}

/** b1162: why a single `board add` cannot take `@name` (one item, nothing made before it in the same call). */
export function singleAddRefProblem(flag: string, name: string): string {
  return `${flag} '@${name}': a single board add makes one item, so there is no ${name === PREV_REF ? 'item made before it' : `item with "ref": "${name}"`} in the same call. ` +
    `Put the items in one file: ${CMD_NAME} board add --from-file items.json ("ref" + "@${name}") or ${CMD_NAME} board apply ops.json; or use the id (or title:<text>)`;
}
