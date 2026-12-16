// CodeLens model: which line gets which title and command. Pure: no `vscode` import. codeLens.ts is the adapter.
import { realOwner } from './side/fileSection';
import type { OutlineElementJson, OutlineJson } from './side/fileSection';

export interface LensSpec {
  /** 0-based line of the function's first line. */
  line: number;
  title: string;
  commandId: 'c4mp.openItem' | 'c4mp.planForFile';
  /** An item id (c4mp.openItem) or the repo-relative file (c4mp.planForFile). */
  arg: string;
}

export interface LensOptions {
  /** Most lenses of one file (spec: 300). */
  max: number;
  /** The first in-progress item that links the owner component, when the function itself links none. */
  ownerItem?: (ownerId: string) => string | null;
}

export const MAX_LENSES = 300;

const CALLABLE = new Set(['function', 'method']);

const plural = (n: number): string => (n === 1 ? '1 caller' : `${n} callers`);

/** `<n> callers`, `1 caller`, `0 callers (3 possible)`; empty when the outline gave no count. */
export function callersText(callers: number | undefined, unresolved: number | undefined): string {
  if (callers === undefined) return '';
  return unresolved !== undefined && unresolved > 0 ? `${plural(callers)} (${unresolved} possible)` : plural(callers);
}

/** One lens per function or method (types and values get none), in file order, at most `opts.max`. */
export function lensesFor(outline: OutlineJson, opts: LensOptions): LensSpec[] {
  const out: LensSpec[] = [];
  const walk = (list: OutlineElementJson[]): void => {
    for (const e of list) {
      if (out.length >= opts.max) return;
      if (CALLABLE.has(e.kind)) {
        const line = Math.max(0, e.startLine - 1);
        const owner = realOwner(e.owner);
        if (!owner) {
          out.push({ line, title: 'C4MP: no owner', commandId: 'c4mp.planForFile', arg: outline.path });
        } else {
          const own = (e.items ?? [])[0] ?? opts.ownerItem?.(owner.id) ?? null;
          const parts = [`C4MP: ${owner.title}`, own ?? 'no b-item'];
          const c = callersText(e.callers, e.unresolved);
          if (c !== '') parts.push(c);
          out.push(own !== null ? { line, title: parts.join(' · '), commandId: 'c4mp.openItem', arg: own } : { line, title: parts.join(' · '), commandId: 'c4mp.planForFile', arg: outline.path });
        }
      }
      if (e.children) walk(e.children);
    }
  };
  walk(outline.elements);
  return out;
}

/** True when some function or method of the outline has an owner and no linked item (then the owner fallback is worth its two runs). */
export function needsOwnerItem(outline: OutlineJson): boolean {
  let need = false;
  const walk = (list: OutlineElementJson[]): void => {
    for (const e of list) {
      if (CALLABLE.has(e.kind) && realOwner(e.owner) && (e.items ?? []).length === 0) need = true;
      if (e.children) walk(e.children);
    }
  };
  walk(outline.elements);
  return need;
}

/** The first in-progress board item that links `ownerUid` (`board list --json` text), or null. Never throws. */
export function inProgressItemFor(boardListJson: string, ownerUid: string): string | null {
  try {
    const data = JSON.parse(boardListJson) as { boards?: { items?: { id?: unknown; status?: unknown; links?: unknown }[] }[] } | null;
    for (const b of data?.boards ?? []) {
      for (const it of b.items ?? []) {
        if (it.status === 'in-progress' && typeof it.id === 'string' && Array.isArray(it.links) && it.links.includes(ownerUid)) return it.id;
      }
    }
  } catch {
    // an unreadable board gives no fallback
  }
  return null;
}
