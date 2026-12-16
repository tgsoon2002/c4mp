// "This file" section data: repo-relative path, outline parsing, the model the HTML shows. Pure: no `vscode` import.
import type { BoardItem } from './boardData';

export interface OutlineOwner {
  id: string;
  title: string;
  kind: string;
}

export interface OutlineElementJson {
  name: string;
  kind: string;
  startLine: number;
  endLine: number;
  owner?: OutlineOwner;
  callers?: number;
  unresolved?: number;
  items?: string[];
  children?: OutlineElementJson[];
}

export interface OutlineJson {
  path: string;
  elements: OutlineElementJson[];
}

/** The file's path below the project repo with `/` separators, or null (outside the repo, `..`, empty, other drive). */
export function repoRelative(repo: string, fsPath: string): string | null {
  const norm = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const r = norm(repo);
  const f = norm(fsPath);
  if (r === '' || f === '') return null;
  const win = /^[A-Za-z]:/.test(r) || /^[A-Za-z]:/.test(f);
  const eq = (a: string, b: string): boolean => (win ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (f.length <= r.length + 1 || !eq(f.slice(0, r.length), r) || f[r.length] !== '/') return null;
  const rel = f.slice(r.length + 1);
  if (rel.split('/').some((s) => s === '..' || s === '')) return null;
  return rel;
}

/** Parses `outline <file> --json`. Throws `Error('not an outline')` for another shape. */
export function parseOutline(json: string): OutlineJson {
  const data = JSON.parse(json) as { path?: unknown; elements?: unknown } | null;
  if (!data || typeof data.path !== 'string' || !Array.isArray(data.elements)) throw new Error('not an outline');
  return { path: data.path, elements: data.elements as OutlineElementJson[] };
}

/** The owner of an element, or null when nobody claims the code: c4mp then names one of two automatic owners (OwnerRef, src/query/owner.ts). */
export function realOwner(o: OutlineOwner | undefined): OutlineOwner | null {
  return !o || o.kind === 'unassigned' || o.kind === 'shared' ? null : o;
}

export interface FileFunction {
  name: string;
  kind: string;
  line: number; // 1-based
  items: BoardItem[];
}

export interface FileModel {
  path: string;
  owner: OutlineOwner | null;
  functions: FileFunction[];
}

const CALLABLE = new Set(['function', 'method']);

/** The first owner found, the functions and methods (methods flattened) with their linked board items. */
export function fileModel(outline: OutlineJson, items: BoardItem[]): FileModel {
  const byId = new Map(items.map((i) => [i.id, i]));
  let owner: OutlineOwner | null = null;
  const functions: FileFunction[] = [];
  const walk = (list: OutlineElementJson[]): void => {
    for (const e of list) {
      if (owner === null) owner = realOwner(e.owner);
      if (CALLABLE.has(e.kind)) {
        functions.push({ name: e.name, kind: e.kind, line: e.startLine, items: (e.items ?? []).map((id) => byId.get(id)).filter((i): i is BoardItem => i !== undefined) });
      }
      if (e.children) walk(e.children);
    }
  };
  walk(outline.elements);
  return { path: outline.path, owner, functions };
}

/** Cache key of one file's outline: the project generation, the mtime and the path. */
export const outlineKey = (path: string, mtimeMs: number, generation: number): string => `${generation}|${mtimeMs}|${path}`;
