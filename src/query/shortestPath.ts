import type { ComponentEdge } from '../types';
import type { QueryContext } from './context';
import { byWeightThenId, resolveComponent } from './planPath';

/**
 * b1030: `c4mp path <a> <b>`: the shortest chain of code arrows (snapshot.componentEdges) between two components, any
 * container, layers ignored. Breadth-first; among equal-length paths the heavier arrow is tried first, then the id.
 * a -> b first; when that has no path, b -> a (the result says which). Read-only.
 */

export interface PathHop { from: string; to: string; weight: number }

export type ShortestDirection = 'forward' | 'reverse' | 'none';

export interface ShortestPathResult {
  from: string;
  to: string;
  direction: ShortestDirection;
  /** In walking order: for `reverse` the chain starts at `to` and ends at `from`. [] when direction is none (or from == to). */
  hops: PathHop[];
  length: number;
}

/** The hops of the shortest chain `start` -> `goal` over `edges`, or null when `goal` is not reachable. */
function bfs(edges: ComponentEdge[], start: string, goal: string): PathHop[] | null {
  const out = new Map<string, ComponentEdge[]>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    const list = out.get(e.from) ?? [];
    list.push(e);
    out.set(e.from, list);
  }
  const via = new Map<string, ComponentEdge>();   // node -> the arrow that first reached it
  const seen = new Set<string>([start]);
  const queue = [start];
  for (let i = 0; i < queue.length && !seen.has(goal); i++) {
    const next = (out.get(queue[i]) ?? []).slice().sort((a, b) => byWeightThenId({ id: a.to, w: a.weight }, { id: b.to, w: b.weight }));
    for (const e of next) {
      if (seen.has(e.to)) continue;
      seen.add(e.to);
      via.set(e.to, e);
      queue.push(e.to);
    }
  }
  if (!seen.has(goal)) return null;
  const hops: PathHop[] = [];
  for (let at = goal; at !== start; at = via.get(at)!.from) {
    const e = via.get(at)!;
    hops.unshift({ from: e.from, to: e.to, weight: e.weight });
  }
  return hops;
}

/** The shortest chain of arrows between two components (uid, id, fqn, local id or title). See the file comment. */
export function shortestPath(ctx: QueryContext, fromInput: string, toInput: string): ShortestPathResult {
  const from = resolveComponent(ctx, fromInput).id;
  const to = resolveComponent(ctx, toInput).id;
  const edges = ctx.snapshot.componentEdges;
  const forward = bfs(edges, from, to);
  if (forward) return { from, to, direction: 'forward', hops: forward, length: forward.length };
  const reverse = bfs(edges, to, from);
  if (reverse) return { from, to, direction: 'reverse', hops: reverse, length: reverse.length };
  return { from, to, direction: 'none', hops: [], length: 0 };
}
