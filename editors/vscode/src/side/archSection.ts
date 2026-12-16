// Architecture section data: `plan tree c1 <system> -r --format json` to rows. Pure: no `vscode` import.
export interface TreeRow {
  id: string;
  label: string;
  kind: string;
  status: string | null;
  depth: number;
  hasChildren: boolean;
}

/** Rows kept in the tree: containers, components, planned code functions (code-only functions live under "This file"). */
const KEPT = new Set(['system', 'container', 'component', 'function', 'method']);

/** Max rows drawn; the rest shows as one row. */
export const MAX_ROWS = 2000;

interface RawNode {
  id?: unknown;
  label?: unknown;
  kind?: unknown;
  status?: unknown;
  parent?: unknown;
}

/** The first `[system]` id of `plan show` text (lines like `  c4mp  [system] C4PM`), or null. */
export function systemId(planShowText: string): string | null {
  const m = /^\s*(\S+)\s+\[system\]/m.exec(planShowText);
  return m ? m[1] : null;
}

/**
 * Depth-first rows, parents before children, input order kept among siblings. A node of another kind and everything
 * below it is dropped. Throws `Error('plan tree has a cycle')` when a parent chain loops; `Error('not a plan tree')`
 * for another shape.
 */
export function buildTree(planTreeJson: string): TreeRow[] {
  const data = JSON.parse(planTreeJson) as { nodes?: RawNode[] } | null;
  if (!data || !Array.isArray(data.nodes)) throw new Error('not a plan tree');
  const nodes = data.nodes.filter((n) => typeof n.id === 'string') as (RawNode & { id: string })[];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parentOf = (n: RawNode): string | null => (typeof n.parent === 'string' && byId.has(n.parent) ? n.parent : null);
  for (const n of nodes) {
    const seen = new Set<string>([n.id]);
    for (let p = parentOf(n); p !== null; p = parentOf(byId.get(p) as RawNode)) {
      if (seen.has(p)) throw new Error('plan tree has a cycle');
      seen.add(p);
    }
  }
  const kids = new Map<string | null, (RawNode & { id: string })[]>();
  for (const n of nodes) {
    const k = typeof n.kind === 'string' ? n.kind : '';
    if (!KEPT.has(k)) continue;
    const p = parentOf(n);
    kids.set(p, [...(kids.get(p) ?? []), n]);
  }
  const rows: TreeRow[] = [];
  const walk = (parent: string | null, depth: number): void => {
    for (const n of kids.get(parent) ?? []) {
      rows.push({ id: n.id, label: typeof n.label === 'string' ? n.label : n.id, kind: n.kind as string, status: typeof n.status === 'string' ? n.status : null, depth, hasChildren: (kids.get(n.id) ?? []).length > 0 });
      walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}

/** The rows shown for the open set: a row shows when every ancestor is open (the depth-first order makes this one pass). */
export function visibleRows(rows: TreeRow[], open: ReadonlySet<string>): TreeRow[] {
  const out: TreeRow[] = [];
  const stack: boolean[] = []; // stack[d]: the node at depth d is shown and open
  for (const r of rows) {
    stack.length = r.depth;
    const shown = r.depth === 0 || stack[r.depth - 1] === true;
    if (shown) out.push(r);
    stack[r.depth] = shown && open.has(r.id);
  }
  return out;
}

/** The first code link of `plan show <id> --json` as a repo-relative path (links are relative to the plan file's folder). Null: none, or it leaves the repo. */
export function firstCodeLink(planShowJson: string): { path: string; line: number | null; folder: boolean } | null {
  const data = JSON.parse(planShowJson) as { links?: unknown; plan?: { file?: unknown } } | null;
  const link = data && Array.isArray(data.links) && typeof data.links[0] === 'string' ? data.links[0] : null;
  const planFile = data && data.plan && typeof data.plan.file === 'string' ? data.plan.file : null;
  if (link === null || planFile === null) return null;
  const [rawPath, frag] = link.split('#');
  const parts = planFile.replace(/\\/g, '/').split('/').slice(0, -1);
  for (const seg of rawPath.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  const lines = frag !== undefined ? /^L(\d+)/.exec(frag) : null;
  return { path: parts.join('/'), line: lines ? Number(lines[1]) : null, folder: rawPath.endsWith('/') };
}
