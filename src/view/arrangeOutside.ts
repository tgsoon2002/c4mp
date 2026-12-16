import type { ViewEdge, ViewNode } from '../types';
import { log } from '../log';
import { EXT_BOX, OUT_GAP, OUT_ITEM_GAP, OUT_MIN_W, PERSON_BOX, SLOT } from './arrange';

// C1 B1 (b831): the C1 system context, laid out like the Phase 25 demo (demo-lines-ref.html 1665-1680). layoutTree lays the
// system out as the root (exactly as when it has no actors), then placeOutside puts the holder's other children around it:
//   - persons in a row ABOVE the system, each centred over the boxes it uses;
//   - externals (and any other outside item) in a row BELOW the system, each centred under the boxes it talks to;
//   - EXT-3 (b330): an external that holds containers is a box of its own in a column BESIDE the system (right of it, and of
//     the row below; top-aligned, one under the other in holder order), sized by the caller (`boxes`: layoutTree measures it),
//     so its services read near a container's size and the relations cross between the two boxes;
//   - the holder's rect is the union of the system and every outside item, so Fit frames them all.
// Rules the demo does not have (real data, PLAN.md section 3):
//   - "the boxes it uses" are the C1 boxes: an edge end deep inside the system counts as its top box (the system's direct
//     child, a container), an edge on the system itself counts as the system; edges between two outside items are not used;
//   - an item with no such edge goes at the end of its row, in holder (plan) order; a row with none of them is centred;
//   - the items of a row are ordered by their wanted centre (ties: holder order); one that would overlap moves right, and
//     the row is pushed back left so overlaps never carry it past the system's right edge (an item may still stick out
//     past an edge by up to half its width, to sit centred on a box near that edge, as the demo's gateway under API);
//   - a row is never wider than the system: its items narrow down to OUT_MIN_W, then the row wraps (row 0 nearest the system);
//   - p42 (b1230, K Q1): every 'system' child is an OWN system. layoutTree lays them out in a row (ours first at the origin,
//     the others to its right, SYS_GAP apart, top-aligned); placeOutside works on that group: "the system" above means the
//     group (its union rect, the C1 boxes of every own system, rows as wide as the group). Systems never go in a row.
//   - p42 L5b (b1238): a row keeps to the own systems its items talk to (its box), not the whole group; a row wider than
//     that box is centred on it and spreads both ways, past the group's edges if it must (the holder grows). One system:
//     the box is the group, so nothing changes.
// Units: arrange.ts's PERSON_BOX, EXT_BOX, OUT_GAP, OUT_ITEM_GAP, OUT_MIN_W are for a system SLOT.w wide (the demo's), times
// u = OUR system's world width / SLOT.w. Each item's bubble is its rect (closed at C1). Only the outside items and the holder
// are written; the system subtrees are not touched.

type Rect = { x: number; y: number; w: number; h: number };

/** The system child of a C1 holder root (kind 'context', C1 A1), or null when `root` is no holder. */
export function holderSystem(root: ViewNode): ViewNode | null {
  if (root.kind !== 'context') return null;
  return root.children.find((c) => c.kind === 'system') ?? null;
}

/** p42 L1 (b1230): every own system child of a C1 holder root (kind 'system'), ours first (the model puts ours first,
 *  model.ts buildContextRoot); [] when `root` is no holder. A plan `system` is an own system, an `external` is not (K Q1). */
export function holderSystems(root: ViewNode): ViewNode[] {
  if (root.kind !== 'context') return [];
  return root.children.filter((c) => c.kind === 'system');
}

/**
 * Places the holder's outside items around the row of own `systems` (already laid out, ours first) and sets the holder's
 * rect. Mutates both. EXT-3 (b330): `boxes` = the items placed in the side column (right of the row) with their world
 * size (w, h); the others go in the rows (persons above, the rest below).
 */
export function placeOutside(holder: ViewNode, systems: ViewNode[], edges: ViewEdge[], boxes: Map<ViewNode, { w: number; h: number }> = new Map()): void {
  const ours = systems[0];
  const group = unionRect(systems);   // p42: the row of own systems, side by side
  const u = ours.w / SLOT.w;
  const outside = holder.children.filter((c) => !systems.includes(c));
  const persons = outside.filter((c) => c.kind === 'person');
  const below = outside.filter((c) => c.kind !== 'person' && !boxes.has(c));
  const beside = outside.filter((c) => boxes.has(c));
  const top = new Map<string, ViewNode>();
  const systemOf = new Map<ViewNode, ViewNode>();   // p42 L5b: each C1 box -> the own system it is in
  for (const s of systems) for (const [id, box] of topBoxes(s)) { top.set(id, box); systemOf.set(box, s); }
  const gap = OUT_ITEM_GAP * u;
  const placeRows = (items: ViewNode[], box: { w: number; h: number }, yOf: (row: number, h: number) => number): number => {
    const want = items.map((n) => {
      const c = wantedCentre(n, top, systemOf, edges);
      return c === null ? null : { at: c.at - group.x, lo: c.lo - group.x, hi: c.hi - group.x };
    });
    const rows = packRows(items, want, { w: box.w * u, gap, min: OUT_MIN_W * u, span: group.w });
    const h = box.h * u;
    rows.forEach((row, r) => row.forEach(({ node, x, w }) => setRect(node, { x: group.x + x, y: yOf(r, h), w, h }, ours.scale)));
    return rows.length;
  };
  const above = placeRows(persons, PERSON_BOX, (r, h) => group.y - OUT_GAP * u - h - r * (h + gap));
  const under = placeRows(below, EXT_BOX, (r, h) => group.y + group.h + OUT_GAP * u + r * (h + gap));
  // EXT-3 (b330): the side column, right of the row of own systems (p42) and of anything in the row below that sticks out
  // past its right edge; its boxes top-aligned with the row, one under the other in holder (plan) order.
  const colX = Math.max(group.x + group.w, ...below.map((n) => n.x + n.w)) + OUT_GAP * u;
  let colY = group.y;
  for (const n of beside) {
    const { w, h } = boxes.get(n)!;
    setRect(n, { x: colX, y: colY, w, h }, undefined);
    colY += h + gap;
  }
  const all = unionRect([...systems, ...outside]);
  holder.x = all.x;
  holder.y = all.y;
  holder.w = all.w;
  holder.h = all.h;
  holder.bubble = { ...all };
  holder.scale = ours.scale;
  delete holder.headerH;   // a holder is never drawn: no header band
  log('layout', 'outside', { holder: holder.id, systems: systems.map((s) => s.id), persons: persons.length, below: below.length, beside: beside.length, personRows: above, belowRows: under, w: holder.w, h: holder.h });
}

// Every id of the system subtree (and its subregions) -> its C1 box: the system's direct child it sits in, or the system itself.
function topBoxes(system: ViewNode): Map<string, ViewNode> {
  const out = new Map<string, ViewNode>([[system.id, system]]);
  const walk = (n: ViewNode, box: ViewNode): void => {
    out.set(n.id, box);
    (n.subregions ?? []).forEach((l) => out.set(l.id, box));
    n.children.forEach((c) => walk(c, box));
  };
  system.children.forEach((c) => walk(c, c));
  (system.subregions ?? []).forEach((l) => out.set(l.id, system));
  return out;
}

// The x centre (world) of the C1 boxes `item` has an edge with (either direction), and the x extent of the own systems
// those boxes are in (p42 L5b, the row's box: packRow); null when it has none.
function wantedCentre(item: ViewNode, top: Map<string, ViewNode>, systemOf: Map<ViewNode, ViewNode>, edges: ViewEdge[]): Want | null {
  const own = new Set<string>();
  const walk = (n: ViewNode): void => { own.add(n.id); n.children.forEach(walk); };
  walk(item);   // an external that holds containers: a relation on one of them counts for it
  const boxes = new Set<ViewNode>();
  for (const e of edges) {
    const other = own.has(e.from) ? e.to : own.has(e.to) ? e.from : null;
    const box = other !== null ? top.get(other) : undefined;
    if (box) boxes.add(box);
  }
  if (boxes.size === 0) return null;
  const xs = [...boxes];
  const x0 = Math.min(...xs.map((b) => b.x));
  const x1 = Math.max(...xs.map((b) => b.x + b.w));
  const sys = [...new Set(xs.map((b) => systemOf.get(b)!))];
  return { at: (x0 + x1) / 2, lo: Math.min(...sys.map((s) => s.x)), hi: Math.max(...sys.map((s) => s.x + s.w)) };
}

interface RowSpec {
  w: number;     // an item's width when the row has room
  gap: number;   // between two items, and between two rows
  min: number;   // the narrowest an item gets before the row wraps
  span: number;  // the row's width limit (the group's width); x is from the group's left edge
}

/** An item's wanted centre `at` and the x extent [lo, hi] of the own systems it talks to (x from the group's left edge). */
interface Want { at: number; lo: number; hi: number }

interface Placed { node: ViewNode; x: number; w: number }

// The rows of `items` (row 0 nearest the system), each item with its x from the group's left edge and its width.
// `want[i]` = item i's wanted centre and systems (null = no edge). See the rules at the top of this file.
function packRows(items: ViewNode[], want: (Want | null)[], spec: RowSpec): Placed[][] {
  if (items.length === 0) return [];
  const idx = items.map((_, i) => i);
  const related = idx.filter((i) => want[i] !== null).sort((a, b) => want[a]!.at - want[b]!.at || a - b);
  const order = [...related, ...idx.filter((i) => want[i] === null)];
  const fitW = (k: number): number => (spec.span - (k - 1) * spec.gap) / k;
  let perRow = order.length;
  let w = Math.min(spec.w, fitW(perRow));
  if (w < spec.min) {
    perRow = Math.max(1, Math.floor((spec.span + spec.gap) / (spec.min + spec.gap)));
    w = Math.min(spec.w, fitW(perRow));
  }
  w = Math.max(1e-6, Math.min(w, spec.span));
  const rows: Placed[][] = [];
  for (let s = 0; s < order.length; s += perRow) rows.push(packRow(order.slice(s, s + perRow), items, want, w, spec));
  return rows;
}

// One row: each item as near its wanted centre as it can be, in order, never overlapping, inside the row's bounds (below).
function packRow(row: number[], items: ViewNode[], want: (Want | null)[], w: number, spec: RowSpec): Placed[] {
  const rowW = row.length * w + (row.length - 1) * spec.gap;
  const none = row.every((i) => want[i] === null);
  const wanted = row.map((i) => want[i]).filter((c): c is Want => c !== null);
  // p42 L5b (b1238): the row's box = the own systems its items talk to (the whole group when none). A row that fits stays
  // inside it, widened only to let an item sit centred on its box near an edge (demo: the gateway under API); a row pushed
  // right by overlaps is pushed back inside. A row wider than its box is centred on the box: it spreads both ways, past
  // the group's edges if it must (the holder grows), so items never sit under a system they do not talk to. One system:
  // the box is the group, which a row never passes in width (packRows): the same as before.
  const b0 = wanted.length > 0 ? Math.min(...wanted.map((c) => c.lo)) : 0;
  const b1 = wanted.length > 0 ? Math.max(...wanted.map((c) => c.hi)) : spec.span;
  const spread = rowW > b1 - b0 + 1e-9;
  const mid = (b0 + b1) / 2;
  const lo = Math.min(spread ? mid - rowW / 2 : b0, ...wanted.map((c) => c.at - w / 2));
  const hi = Math.max(spread ? mid + rowW / 2 : b1, ...wanted.map((c) => c.at + w / 2));
  const xs: number[] = [];
  let end = -Infinity;
  row.forEach((i, k) => {
    const at = want[i] !== null ? want[i]!.at - w / 2 : k === 0 && none ? (spec.span - rowW) / 2 : end + spec.gap;
    const x = Math.max(at, end + spec.gap);
    xs.push(x);
    end = x + w;
  });
  let limit = hi;
  for (let k = xs.length - 1; k >= 0; k--) {
    xs[k] = Math.min(xs[k], limit - w);
    limit = xs[k] - spec.gap;
  }
  let from = lo;
  for (let k = 0; k < xs.length; k++) {
    xs[k] = Math.max(xs[k], from);
    from = xs[k] + w + spec.gap;
  }
  return row.map((i, k) => ({ node: items[i], x: xs[k], w }));
}

function setRect(n: ViewNode, r: Rect, scale: number | undefined): void {
  n.x = r.x;
  n.y = r.y;
  n.w = r.w;
  n.h = r.h;
  n.bubble = { ...r };
  if (scale !== undefined) n.scale = scale;
  delete n.headerH;
}

/** p42 L1 (b1230): the rect that holds every given rect (the own-system group, the holder). `rects` is not empty. */
function unionRect(rects: Rect[]): Rect {
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.w));
  const y1 = Math.max(...rects.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
