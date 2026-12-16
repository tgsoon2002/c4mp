import type { ViewModel, ViewNode } from '../types';
import { BEAN, gridCols, HEAD, PAD, SLOT } from '../view/arrange';
import { readEnv } from '../env';
import { log } from '../log';

/**
 * b574: the compact form of a big page's data (the "packed" page). The viewer gets the very same object: the page
 * decodes it before any other script runs (viewer/unpack.js, inlined in the data slot), so JSON.stringify of the decoded
 * data is byte for byte the plain data. Only the node trees (model.root, navView.root, storageView.root) are packed:
 *  - a node is an array [shape index, ...values] and its key names live once in the `shapes` table (they were about a
 *    quarter of a big page);
 *  - a value the decoder can compute from the node, its parent or the layout constants is left out and its key is
 *    marked with the rule in the shape (`bubble~b`, `scale~p`, `file~p`, ...). A rule is used only when it gives
 *    exactly the stored value (===), so a node the layout or an overlay changed keeps its own value;
 *  - a few common constant values sit in the shape (`callsAvailable=false`, `children=[]`, and the node's `kind`);
 *  - `#cols` (a hidden value, not a key of the node): the column count of the node's arrangeSlots grid, for x~g / y~g.
 * Rules (decoder order, see viewer/unpack.js): file~p (the parent's file), id~pn (parent id + '.' + name), file~id
 * (= id), id~fn (file + '#' + name), id~f (= file), scale~p (the parent's scale), w~s / h~s (SLOT.w / SLOT.h x scale),
 * x~g / y~g (the parent's grid slot, as arrangeSlots and layoutTree.place compute it), bubble~b (the layout's bubble: BEAN
 * x the parent's scale, centred in the node), headerH~s (HEAD x scale), weight~l (endLine - line + 1), detail~kw
 * (`<kind> · <n> line(s)`), detail~w (`<n> line(s)` of the weight).
 * Small pages stay plain (PACK_MIN_NODES), so their bytes do not change; C4MP_PAGE_PACK=1 / 0 forces it on / off.
 */
export const PACK_FORMAT = 1;
/** Pages with fewer nodes than this (all three trees) stay plain. About 2,500 files of typical code. */
export const PACK_MIN_NODES = 20000;

/** The packed page data: `data` is the page data with each packed tree root replaced by its packed node. */
export interface PackedPage {
  c4mpPacked: number;
  slot: [number, number];
  bean: [number, number];
  head: number;
  pad: number;
  shapes: string[][];
  roots: string[];   // the packed paths: 'root', 'navView.root', 'storageView.root'
  data: Record<string, unknown>;
}

type Packed = unknown[];

const CONSTANTS: unknown[] = [false, true, '', 0, null];

function lineCount(n: number): string {
  return n === 1 ? '1 line' : `${n} lines`;
}

/** Number of nodes of the page's trees (children and subregions), for the PACK_MIN_NODES test. */
export function pageNodeCount(model: ViewModel): number {
  let n = 0;
  const walk = (node: ViewNode): void => {
    n++;
    for (const c of node.children ?? []) walk(c);
    for (const c of node.subregions ?? []) walk(c);
  };
  for (const root of [model.root, model.navView?.root, model.storageView?.root]) if (root) walk(root);
  return n;
}

/** Whether `view` writes this model as a packed page: C4MP_PAGE_PACK=1 / 0 forces it, else PACK_MIN_NODES nodes or more. */
export function shouldPackPage(model: ViewModel): boolean {
  const env = readEnv('PAGE_PACK');
  if (env === '1') return true;
  if (env === '0') return false;
  return pageNodeCount(model) >= PACK_MIN_NODES;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Where arrangeSlots + layoutTree.place put child i of `count` (a grid of `cols` columns, standard SLOT) whose region is
 * c.w x c.h, inside `parent`: the same arithmetic, in the same order, so the result is the same double.
 */
function gridPos(i: number, count: number, cols: number, parent: ViewNode, c: ViewNode): { x: number; y: number } {
  const rows = Math.ceil(count / cols);
  const inLastRow = count - (rows - 1) * cols;
  const row = Math.floor(i / cols);
  const col = i % cols;
  const centre = row === rows - 1 ? ((cols - inLastRow) * SLOT.w) / 2 : 0;
  const sx = PAD + 0 + col * SLOT.w + centre;   // gridSlots (dx = dy = 0)
  const sy = HEAD + PAD + 0 + row * SLOT.h;
  const K = parent.scale as number;
  const slotX = parent.x + sx * K;              // place
  const slotY = parent.y + sy * K;
  return { x: slotX + (SLOT.w * K - c.w) / 2, y: slotY + (SLOT.h * K - c.h) / 2 };
}

/**
 * Packs the page data (pageData of the model). noSource: also leaves out every ViewNode.code and sets repoPath to ''
 * (what withoutSource does to a plain page). Does not change `data`.
 */
export function packPageData(data: Record<string, unknown>, opts: { noSource?: boolean } = {}): PackedPage {
  const shapes: string[][] = [];
  const shapeIndex = new Map<string, number>();
  const shapeOf = (keys: string[]): number => {
    const k = keys.join('\n');
    let i = shapeIndex.get(k);
    if (i === undefined) {
      i = shapes.length;
      shapes.push(keys);
      shapeIndex.set(k, i);
    }
    return i;
  };

  // `grid`: where the parent's grid puts this node (gridPos), when the parent's children are in its arrangeSlots grid
  const packNode = (node: ViewNode, parent: ViewNode | null, grid: { x: number; y: number } | null): Packed => {
    const n = node as unknown as Record<string, unknown>;
    const p = parent as unknown as Record<string, unknown> | null;
    const has = (k: string): boolean => Object.prototype.hasOwnProperty.call(n, k) && n[k] !== undefined;
    const rule = new Map<string, string>();
    // file / id: see the decoder order in the header; never file~id together with id~fn / id~f (a cycle)
    if (has('file') && p && p.file === n.file) rule.set('file', 'p');
    if (typeof n.id === 'string' && typeof n.name === 'string') {
      if (p && typeof p.id === 'string' && n.id === `${p.id}.${n.name}`) rule.set('id', 'pn');
      else if (typeof n.file === 'string' && n.id === `${n.file}#${n.name}`) rule.set('id', 'fn');
      else if (typeof n.file === 'string' && n.id === n.file && rule.get('file') === 'p') rule.set('id', 'f');
      if (has('file') && !rule.has('file') && n.file === n.id && (!rule.has('id') || rule.get('id') === 'pn')) rule.set('file', 'id');
    }
    const scale = finite(n.scale) ? n.scale : undefined;
    if (p && scale !== undefined && p.scale === scale) rule.set('scale', 'p');
    if (scale !== undefined && finite(n.w) && n.w === SLOT.w * scale) rule.set('w', 's');
    if (scale !== undefined && finite(n.h) && n.h === SLOT.h * scale) rule.set('h', 's');
    if (grid && finite(n.x) && n.x === grid.x) rule.set('x', 'g');
    if (grid && finite(n.y) && n.y === grid.y) rule.set('y', 'g');
    if (scale !== undefined && finite(n.headerH) && n.headerH === HEAD * scale) rule.set('headerH', 's');
    const b = n.bubble as Record<string, unknown> | undefined;
    if (p && b && finite(p.scale) && finite(n.x) && finite(n.y) && finite(n.w) && finite(n.h)
        && Object.keys(b).join() === 'x,y,w,h') {
      const bw = BEAN.w * p.scale;
      const bh = BEAN.h * p.scale;
      if (b.x === n.x + (n.w - bw) / 2 && b.y === n.y + (n.h - bh) / 2 && b.w === bw && b.h === bh
          && finite(b.x) && finite(b.y)) rule.set('bubble', 'b');
    }
    if (finite(n.weight) && finite(n.line) && finite(n.endLine) && n.weight === n.endLine - n.line + 1) rule.set('weight', 'l');
    if (typeof n.detail === 'string' && finite(n.weight)) {
      if (typeof n.kind === 'string' && n.detail === `${n.kind} · ${lineCount(n.weight)}`) rule.set('detail', 'kw');
      else if (n.detail === lineCount(n.weight)) rule.set('detail', 'w');
    }

    const keys: string[] = [];
    const values: unknown[] = [0];
    for (const k of Object.keys(n)) {
      const v = n[k];
      if (v === undefined || typeof v === 'function') continue;   // JSON.stringify leaves these out
      if (opts.noSource && k === 'code') continue;
      if (/[~=#]/.test(k) || k === '__proto__') throw new Error(`packPageData: key ${k} cannot be packed`);
      const r = rule.get(k);
      if (r) { keys.push(`${k}~${r}`); continue; }
      if (k === 'children' && Array.isArray(v)) {
        if (v.length === 0) { keys.push('children=[]'); continue; }
        const kids = packChildren(node, v as ViewNode[]);
        if (kids.cols > 0) { keys.push('#cols'); values.push(kids.cols); }
        keys.push(k);
        values.push(kids.packed);
        continue;
      }
      if ((CONSTANTS.includes(v) && !Object.is(v, -0)) || (k === 'kind' && typeof v === 'string')) {
        keys.push(`${k}=${JSON.stringify(v)}`);
        continue;
      }
      keys.push(k);
      values.push(v);
    }
    values[0] = shapeOf(keys);
    return values;
  };

  // The packed children of `node`. cols: the column count of node's arrangeSlots grid (gridCols of the child count) when
  // some child sits where that grid puts it (the hidden `#cols`, in front of `children`), else 0.
  const packChildren = (node: ViewNode, kids: ViewNode[]): { cols: number; packed: Packed[] } => {
    const cols = finite(node.x) && finite(node.y) && finite(node.scale) ? gridCols(kids.length, SLOT) : 0;
    const grids = kids.map((c, i) => (cols > 0 && finite(c.w) && finite(c.h) ? gridPos(i, kids.length, cols, node, c) : null));
    const used = grids.some((g, i) => g !== null && (kids[i].x === g.x || kids[i].y === g.y));
    return { cols: used ? cols : 0, packed: kids.map((c, i) => packNode(c, node, used ? grids[i] : null)) };
  };

  const out: Record<string, unknown> = { ...data };
  if (opts.noSource) out.repoPath = '';
  const roots: string[] = [];
  if (out.root) { out.root = packNode(out.root as ViewNode, null, null); roots.push('root'); }
  for (const view of ['navView', 'storageView']) {
    const v = out[view] as { root?: ViewNode } | undefined;
    if (v && v.root) { out[view] = { ...v, root: packNode(v.root, null, null) }; roots.push(`${view}.root`); }
  }
  log('view', 'packed page data', { shapes: shapes.length, roots });
  return {
    c4mpPacked: PACK_FORMAT, slot: [SLOT.w, SLOT.h], bean: [BEAN.w, BEAN.h], head: HEAD, pad: PAD, shapes, roots, data: out,
  };
}
