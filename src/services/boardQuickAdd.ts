/**
 * b1163: `board quick-add <file|->`: many board items from plain lines, one item per line, for people and agents who do
 * not want to write JSON. A thin translator: the lines become `add` ops of a board ops file (board apply, b442), checked
 * by parseBoardApplyOps and folded and written by applyBoardOps, so there is no second writer: one dry run, one guarded
 * write, all or nothing, and a re-run skips the items already there (same title and kind on that board).
 *
 * Grammar, per line (blank lines and lines starting with # are skipped; line numbers count every line):
 *   [indent] [- | * ] [[ ] | [x]] [[kind]] title | owner | priority | depends
 * - Fields after the title are optional; an empty field is not set. A title cannot hold `|`.
 * - indent: 2 spaces per level; a line one level deeper than the item line above it is a child of the nearest item
 *   line one level up (its parent). Tabs are refused.
 * - `- `, `* ` and a markdown task box `[ ]` are dropped; `[x]` makes the item done. `[kind]` (task, bug, ...) sets the
 *   kind of that line (else --kind, default task).
 * - priority: high, medium or low. depends: a comma list of ids, `@prev` (the item line before), `@<n>` (the item on
 *   line n of this file, earlier lines only) and `title:<text>` (the one item with that title).
 * A bad line refuses all as `line N: <reason>`; refusals of the apply engine (`ops[i]: ...`) are renamed to the line.
 * L3: imports nothing from src/cli/.
 */
import { applyBoardOps, parseBoardApplyOps } from './boardBatch';
import type { BoardApplyOp } from './boardBatch';
import type { BoardOpOutcome } from './boardEdit';
import type { BulkOk } from '../board/ops';
import { kindProblem, priorityProblem } from '../board/fields';
import { PREV_REF, refName } from '../board/refs';

/** The defaults of every line: the board (undefined = the only open board, as board add) and the kind (default task). */
export interface QuickAddDefaults { board?: string; kind?: string }

/** The checked ops plus, per op index, the line it came from. */
export type QuickAddParse = { ops: BoardApplyOp[]; lineOf: number[] } | { error: string };

export const QUICK_ADD_DEFAULT_KIND = 'task';
const MAX_FIELDS = 4;
const INDENT = 2;
const lineRef = (n: number): string => `L${n}`;

interface QuickLine { line: number; level: number; title: string; kind: string; done: boolean; owner?: string; priority?: string; depends: string[]; parentLine?: number }

/** Refs to other lines: `@n` -> the line number n, else undefined. */
const lineNumberRef = (name: string): number | undefined => (/^\d+$/.test(name) ? Number(name) : undefined);

/** One non-empty, non-comment line (its text without the newline) to a QuickLine, or the reason it is refused. */
function readLine(raw: string, line: number, kindDefault: string): Omit<QuickLine, 'parentLine'> | string {
  const indent = /^[ \t]*/.exec(raw)![0];
  if (indent.includes('\t')) return 'indent with spaces (2 per level), not tabs';
  if (indent.length % INDENT !== 0) return `indent of ${indent.length} spaces; use ${INDENT} spaces per level`;
  let body = raw.trim().replace(/^[-*]\s+/, '');
  let done = false;
  const box = /^\[( |x|X)\]\s*/.exec(body);
  if (box) { done = box[1] !== ' '; body = body.slice(box[0].length); }
  let kind = kindDefault;
  const k = /^\[([^\]]*)\]\s*/.exec(body);
  if (k) {
    kind = k[1].trim();
    const bad = kindProblem(kind);
    if (bad) return bad;
    body = body.slice(k[0].length);
  }
  const parts = body.split('|').map((p) => p.trim());
  if (parts.length > MAX_FIELDS) return `${parts.length} fields, at most ${MAX_FIELDS} (title | owner | priority | depends); a title cannot hold '|'`;
  const [title, owner = '', priority = '', depends = ''] = parts;
  if (title === '') return 'no title (the first field)';
  if (priority !== '') {
    const bad = priorityProblem(priority);
    if (bad) return bad;
  }
  return {
    line, level: indent.length / INDENT, title, kind, done,
    ...(owner !== '' ? { owner } : {}),
    ...(priority !== '' ? { priority } : {}),
    depends: depends.split(',').map((d) => d.trim()).filter((d) => d !== ''),
  };
}

/** A depends token to the ops-file form (`@n` -> `@L<n>`), or the reason it is refused. `items` = item lines so far. */
function dependsToken(token: string, items: ReadonlyMap<number, QuickLine>, line: number): string | { error: string } {
  const name = refName(token);
  if (name === undefined) return token;   // an id or title:<text>: the apply engine resolves and checks it
  if (name === PREV_REF) return items.size > 0 ? token : { error: `'@prev' names the item line before, and there is none` };
  const n = lineNumberRef(name);
  if (n === undefined) return { error: `'${token}': use @prev, @<line number>, an id or title:<text>` };
  if (n >= line) return { error: `'${token}' names line ${n}; only an earlier line can be named` };
  if (!items.has(n)) return { error: `'${token}': line ${n} is not an item (blank or a # comment)` };
  return `@${lineRef(n)}`;
}

/**
 * b1163: the lines of a quick-add file to checked board apply ops (nothing needs the board yet). Each item line is one
 * `add` op (title, kind, board, owner, priority, status done for `[x]`, parent `@L<p>` for an indented line, depends);
 * a line named by a later line (`@n` or as a parent) gets the ref `L<n>`. The first bad line refuses all:
 * `line N: <reason>`. No item line at all is refused too.
 */
export function parseQuickAdd(text: string, defaults: QuickAddDefaults = {}): QuickAddParse {
  const kindDefault = (defaults.kind ?? QUICK_ADD_DEFAULT_KIND).trim();
  const badKind = kindProblem(kindDefault);
  if (badKind) return { error: `--${badKind}` };
  const items = new Map<number, QuickLine>();
  const stack: number[] = [];   // stack[level] = the line of the latest item at that level
  const named = new Set<number>();
  const raws = text.split(/\r?\n/);
  for (let i = 0; i < raws.length; i++) {
    const line = i + 1;
    const raw = raws[i];
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
    const at = (m: string): { error: string } => ({ error: `line ${line}: ${m}` });
    const read = readLine(raw, line, kindDefault);
    if (typeof read === 'string') return at(read);
    if (read.level > stack.length) {
      return at(stack.length === 0 ? 'indented, but no item line above it to be its parent' : `indented ${read.level - stack.length + 1} levels deeper than the item line above; one level (${INDENT} spaces) per step`);
    }
    const item: QuickLine = { ...read, depends: [] };
    if (read.level > 0) { item.parentLine = stack[read.level - 1]; named.add(item.parentLine); }
    for (const token of read.depends) {
      const d = dependsToken(token, items, line);
      if (typeof d !== 'string') return at(d.error);
      const n = /^@L(\d+)$/.exec(d);
      if (n) named.add(Number(n[1]));
      item.depends.push(d);
    }
    stack.length = read.level;
    stack.push(line);
    items.set(line, item);
  }
  if (items.size === 0) return { error: 'no items: every line is empty or a # comment' };

  const lineOf = [...items.keys()];
  const ops = [...items.values()].map((q) => ({
    op: 'add',
    ...(named.has(q.line) ? { ref: lineRef(q.line) } : {}),
    title: q.title,
    kind: q.kind,
    ...(defaults.board !== undefined ? { board: defaults.board } : {}),
    ...(q.done ? { status: 'done' } : {}),
    ...(q.owner !== undefined ? { owner: q.owner } : {}),
    ...(q.priority !== undefined ? { priority: q.priority } : {}),
    ...(q.parentLine !== undefined ? { parent: `@${lineRef(q.parentLine)}` } : {}),
    ...(q.depends.length > 0 ? { depends: q.depends.join(',') } : {}),
  }));
  const parsed = parseBoardApplyOps(JSON.stringify({ schemaVersion: 1, ops }));
  if (typeof parsed === 'string') return { error: onLines(parsed, lineOf) };
  return { ops: parsed, lineOf };
}

/** `ops[i]` -> `line N` (the line op i came from); the internal ` (ref L<n>)` of an op label is dropped. */
function onLines(text: string, lineOf: readonly number[]): string {
  return text
    .replace(/ops\[(\d+)\]/g, (whole, i: string) => (lineOf[Number(i)] !== undefined ? `line ${lineOf[Number(i)]}` : whole))
    .replace(/ \(ref L\d+\)/g, '');
}

/**
 * b1163: quick-add through the board apply engine: parseQuickAdd, then applyBoardOps (one dry run, ONE guarded write
 * with `yes`, all or nothing, items already there skipped). Messages, reasons and change lines name lines, not ops;
 * the count line says items; each minted entry carries its `line`.
 */
export function quickAddItems(repoRoot: string, text: string, defaults: QuickAddDefaults, yes: boolean): BoardOpOutcome {
  const parsed = parseQuickAdd(text, defaults);
  if ('error' in parsed) return { error: parsed.error, reasons: [] };
  const { ops, lineOf } = parsed;
  const outcome = applyBoardOps(repoRoot, ops, yes);
  if ('error' in outcome) return { error: onLines(outcome.error, lineOf), reasons: outcome.reasons.map((r) => onLines(r, lineOf)) };
  const minted = ((outcome.result as Partial<BulkOk>).minted ?? []).map((m) => ({ index: m.index, id: m.id, line: lineOf[m.index] }));
  const skipped = ops.length - minted.length;
  const head = `${ops.length} item${ops.length === 1 ? '' : 's'}: ${minted.length} to add, ${skipped} already there`;
  const lines = [head, ...outcome.result.lines.slice(1).map((l) => onLines(l, lineOf))];
  const result: BulkOk = { file: outcome.result.file, lines, minted };
  return { ...outcome, result };
}
