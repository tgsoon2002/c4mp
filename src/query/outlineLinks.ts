import type { PlanElement } from '../types';
import { readBoard, itemsLinkedTo } from './board';
import { callersOf } from './calls';
import type { QueryContext } from './context';
import { QueryError } from './errors';
import type { FileOutlineResult, OutlineElement } from './find';

// Phase 17 N3: `outline <file> --with callers,items`: per function, how many callers and which board items link it,
// in one scan (the editor's CodeLens needs both for every function of the opened file).

export type OutlineWith = 'callers' | 'items';

/** `callers`, `items` or `callers,items`; any other word is refused (invalid). */
export function parseWith(text: string): Set<OutlineWith> {
  const out = new Set<OutlineWith>();
  for (const raw of text.split(',')) {
    const w = raw.trim();
    if (w !== 'callers' && w !== 'items') throw new QueryError('invalid', `--with takes callers, items or both, got '${w}'`);
    out.add(w);
  }
  return out;
}

const CALLABLE = new Set<string>(['function', 'method']);
const PLANNED = new Set<string>(['function', 'method', 'class', 'type']);

/** The plan element (a planned function, method, class or type) that links `file#name`. */
function planElementFor(ctx: QueryContext, file: string, name: string): PlanElement | undefined {
  return ctx.plan?.elements.find((el) => PLANNED.has(el.kind) && el.links.some((l) => l.path === file && l.name === name));
}

/**
 * Adds `callers` (number of distinct callers; `unresolved` when untraced calls by the same name exist) to each function
 * and method, and `items` (ids of the board items linking the element's uid) to each element a plan element links.
 * No board file: items []. An outline without the options is returned unchanged.
 */
export function withLinks(ctx: QueryContext, outline: FileOutlineResult, wanted: ReadonlySet<OutlineWith>): FileOutlineResult {
  if (wanted.size === 0) return outline;
  const board = wanted.has('items') ? readBoard(ctx.repoRoot) : null;
  const decorate = (e: OutlineElement): OutlineElement => {
    const extra: Pick<OutlineElement, 'callers' | 'unresolved' | 'items'> = {};
    if (wanted.has('callers') && CALLABLE.has(e.kind)) {
      try {
        const r = callersOf(ctx, `${outline.path}#${e.name}`);
        extra.callers = r.callers.length;
        if (r.unresolved > 0) extra.unresolved = r.unresolved;
      } catch (err) {
        if (!(err instanceof QueryError)) throw err; // ambiguous (same name twice in the file): no count
      }
    }
    if (wanted.has('items') && PLANNED.has(e.kind)) {
      const uid = planElementFor(ctx, outline.path, e.name)?.metadata.uid;
      extra.items = board && board.state === 'ok' && uid ? itemsLinkedTo(board.data, uid).map((h) => h.item.id) : [];
    }
    return { ...e, ...extra, ...(e.children ? { children: e.children.map(decorate) } : {}) };
  };
  return { ...outline, elements: outline.elements.map(decorate) };
}
