// Text and URI parts of the read-only item tab (scheme `c4mp-item`). Pure: no `vscode` import.
import { failureLine } from '../runC4mp';

export const ITEM_SCHEME = 'c4mp-item';

/** `c4mp-item:/b12?repo=<encoded repo>` (the tab title is the path, so `b12`). */
export function itemUriParts(repo: string, id: string): { scheme: string; path: string; query: string } {
  return { scheme: ITEM_SCHEME, path: `/${id}`, query: `repo=${encodeURIComponent(repo)}` };
}

export function parseItemUri(path: string, query: string): { repo: string; id: string } | null {
  const id = path.replace(/^\//, '');
  const m = /^repo=(.*)$/.exec(query);
  if (!m || !/^b[0-9]+$/.test(id)) return null;
  try {
    return { repo: decodeURIComponent(m[1]), id };
  } catch {
    return null;
  }
}

export function itemDocArgv(repo: string, id: string): string[] {
  return ['board', 'show', id, '--repo', repo];
}

/** The text of the tab: c4mp's stdout, or one clear line when c4mp failed. */
export function itemDocText(r: { code: number | null; stdout: string; stderr: string }, id: string): string {
  return r.code === 0 ? r.stdout : `Could not show ${id}: ${failureLine(r)}\n`;
}

/** `c4mp-plan:/c4mp-plan/src/Plan: a.ts?repo=...&file=...` (VS Code names the tab after the last path segment: `Plan: a.ts`). */
export const PLAN_SCHEME = 'c4mp-plan';
/**
 * The address ends in the file's own extension, so VS Code would read the plan text as TypeScript and show false errors.
 * package.json contributes.languages makes every path of this pattern plain text (a pattern wins over an extension).
 */
export const PLAN_TAB_PATTERN = '/c4mp-plan/**/Plan: *';

export function planUriParts(repo: string, file: string): { scheme: string; path: string; query: string } {
  const cut = file.lastIndexOf('/') + 1;
  return { scheme: PLAN_SCHEME, path: `/c4mp-plan/${file.slice(0, cut)}Plan: ${file.slice(cut)}`, query: `repo=${encodeURIComponent(repo)}&file=${encodeURIComponent(file)}` };
}

export function parsePlanUri(query: string): { repo: string; file: string } | null {
  const m = /^repo=([^&]*)&file=(.*)$/.exec(query);
  if (!m) return null;
  try {
    const file = decodeURIComponent(m[2]);
    return file === '' ? null : { repo: decodeURIComponent(m[1]), file };
  } catch {
    return null;
  }
}

export function planDocArgv(repo: string, file: string): string[] {
  return ['plan', 'show', file, '--repo', repo];
}

/**
 * Plan text handed from openPlanDoc to the provider: each `put` announces a change (so an open tab re-reads) and the
 * text is taken, and so deleted, by the first read. Nothing is kept after that, so a reopened tab never shows old text.
 */
export class PlanTextStore {
  private readonly texts = new Map<string, string>();
  constructor(private readonly onChange: (key: string) => void) {}

  put(key: string, text: string): void {
    this.texts.set(key, text);
    this.onChange(key);
  }

  take(key: string): string | undefined {
    const t = this.texts.get(key);
    this.texts.delete(key);
    return t;
  }

  get size(): number {
    return this.texts.size;
  }
}
