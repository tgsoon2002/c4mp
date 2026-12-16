import { parseC4 } from '../../src/plan/parser';
import { buildSnapshot } from '../../src/snapshot/build';
import type { BuildInput, CodeElement, Container, FileOutline, Plan, Snapshot, SnapshotMeta, ViewKind, ViewNode } from '../../src/types';

// TR-0 (b358): plan text -> Plan -> Snapshot -> view model, without a repo on disk; and walking a ViewNode tree.
// Before, 9 view-* files had their own planFrom, 7 their own snapshotFor, 16 their own find(node, id).

/** The plan file name planFrom uses unless told otherwise (a plan file in `plans/`, links relative to it). */
export const C4_FILE = '../plans/arch.c4';

/** Parses plan text (as the file `file`) into a Plan; elements sorted by id, as parsePlan does. */
export function planFrom(text: string, file = C4_FILE): Plan {
  const r = parseC4(text, file);
  return { files: [file], elements: r.elements.sort((a, b) => a.id.localeCompare(b.id)), relations: r.relations, issues: r.issues };
}

/** Snapshot meta of a fake repo (repoName 'Claim App', fixed createdAt, no git). */
export const META: SnapshotMeta = { tool: 'c4pm@0.1.0', repoPath: '/test/repo', repoName: 'Claim App', createdAt: '2026-01-01T00:00:00.000Z', git: null };

/** A container at the repo root ('.', Node.js, package.json). */
export const container = (id: string, name: string): Container => ({ id, name, path: '.', tech: 'Node.js', manifest: 'package.json' });

/** The container most view tests use: `web` 'Web'. */
export const WEB_CONTAINER: Container = container('web', 'Web');

/** A function element from line `s` to `e`. */
export const fn = (name: string, s: number, e: number): CodeElement =>
  ({ name, kind: 'function', startLine: s, endLine: e, lineCount: e - s + 1 });

/** A parsed file with these elements; lineCount defaults to the last element's end line. */
export const outline = (file: string, elements: CodeElement[], lineCount = Math.max(0, ...elements.map((x) => x.endLine))): FileOutline =>
  ({ file, lineCount, parseError: false, elements });

/** BuildInput fields to set; `meta` is merged over META; containers default to [WEB_CONTAINER], the rest to []. */
export type SnapshotSpec = Partial<Omit<BuildInput, 'meta'>> & { meta?: Partial<SnapshotMeta> };

/** The BuildInput of a fake scan (see SnapshotSpec). */
export function snapshotInput(spec: SnapshotSpec = {}): BuildInput {
  const { meta, ...rest } = spec;
  return {
    containers: [WEB_CONTAINER], components: [], outlines: [], imports: [], componentEdges: [], fileEdges: [],
    ...rest,
    meta: { ...META, ...meta },
  };
}

/** buildSnapshot of snapshotInput(spec) against `plan` (claim or folder mode, as the plan's links say). */
export function snapshotFor(plan: Plan, spec: SnapshotSpec = {}): Snapshot {
  return buildSnapshot(snapshotInput(spec), plan);
}

/** A bare ViewNode (weight 1, no rect) for layout and panel tests. */
export const viewNode = (id: string, kind: ViewKind, children: ViewNode[] = [], extra: Partial<ViewNode> = {}): ViewNode =>
  ({ id, kind, name: id, detail: '', weight: 1, children, x: 0, y: 0, w: 0, h: 0, callsAvailable: false, ...extra });

/** `root` and every node under it, depth first (parent before children). */
export const allNodes = (root: ViewNode): ViewNode[] => [root, ...root.children.flatMap(allNodes)];

/** The node with this id in the tree under `root` (root included), or undefined. */
export function findNode(root: ViewNode, id: string): ViewNode | undefined {
  if (root.id === id) return root;
  for (const c of root.children) {
    const f = findNode(c, id);
    if (f) return f;
  }
  return undefined;
}
