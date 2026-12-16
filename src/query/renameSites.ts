import { callIndex } from '../callGraph/callResolve';
import { getHandlers, handlerFor } from '../languages';
import { localId } from '../names';
import type { RenameKind, RenameSite } from '../types';
import type { CallsTarget } from './calls';
import type { QueryContext } from './context';

/** A text position a rename edits: `old` is the name the text must read there; `text: 'shorthand'` marks `{ old }` (the service writes `old: new`). */
export interface RenameEditSite { file: string; line: number; column: number; old: string; text?: 'shorthand'; }

/**
 * `proven`: sites the call graph proves reach the target. `unproven`: same-name calls the graph could not resolve (with
 * `allMatches`, also the unaliased import specifier and uses of that name in the files holding them, kinds import/use).
 * `sites`: the positions to edit: every proven one, and the unproven ones only with `allMatches`.
 */
export interface RenameSitesResult { proven: RenameSite[]; unproven: RenameSite[]; sites: RenameEditSite[]; }

function byPosition(a: { file: string; line: number; column: number }, b: { file: string; line: number; column: number }): number {
  return a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column;
}

/**
 * Where renaming `target` touches the code (ED-4 section 2 and the call/import/use rows of section 3), read from the
 * call graph only: no file is read. The text at an aliased call site is not known here, so the site is listed with
 * `old` and the caller of this function drops the ones whose text differs. Same language as the target only.
 */
export function renameSitesOf(ctx: QueryContext, target: CallsTarget, opts: { allMatches: boolean }): RenameSitesResult {
  const result: RenameSitesResult = { proven: [], unproven: [], sites: [] };
  const handlers = getHandlers(ctx.config.languages);
  const handler = handlerFor(target.file, handlers);
  if (!handler || handler.calls === undefined) return result;
  const old = localId(target.name);
  // methods are reached through their class: no import specifier or own use; b1188: a fn named by its inline mod (Rust
  // `tests.helper`, alias `helper`) is imported and used by its plain name
  const alias = callIndex(ctx.snapshot).elements.get(`${target.file}#${target.name}`)?.alias;
  const topLevel = !target.name.includes('.') || (alias !== undefined && !alias.includes('.'));
  const sameLanguage = (file: string): boolean => handlerFor(file, handlers) === handler;
  const seen = new Set<string>();

  const add = (list: RenameSite[], file: string, pos: { line: number; column: number }, kind: RenameKind, caller?: string): void => {
    const key = `${file}:${pos.line}:${pos.column}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ file, line: pos.line, column: pos.column, kind, ...(caller !== undefined && { caller }) });
    if (list === result.proven || opts.allMatches) result.sites.push({ file, line: pos.line, column: pos.column, old });
  };

  const unprovenFiles = new Set<string>();
  for (const s of callIndex(ctx.snapshot).sites) {
    if (!s.at || !sameLanguage(s.file)) continue;
    const v = s.verdict;
    if (v.kind === 'edge' && v.file === target.file && v.name === target.name) {
      add(result.proven, s.file, s.at, 'call', s.caller);
    } else if (v.kind === 'unresolved' && s.callee !== null && localId(s.callee) === old) {
      unprovenFiles.add(s.file);
      add(result.unproven, s.file, s.at, 'call', s.caller);
    }
  }

  for (const fc of ctx.snapshot.calls ?? []) {
    if (!sameLanguage(fc.file)) continue;
    if (topLevel) {
      for (const b of fc.bindings) if (b.target === target.file && b.imported === old && b.at) add(result.proven, fc.file, b.at, 'import');
      const unaliased = fc.bindings.some((b) => b.target === target.file && b.local === old && b.imported === old);
      const namespaces = fc.bindings.filter((b) => b.target === target.file && b.imported === '*').map((b) => `${b.local}.${old}`);
      for (const u of fc.uses ?? []) {
        if (u.name === old && unaliased) add(result.proven, fc.file, u, 'use');
        else if (namespaces.includes(u.name)) add(result.proven, fc.file, { line: u.line, column: u.column + u.name.length - old.length }, 'use');
      }
      if (fc.file === target.file) for (const u of fc.ownUses ?? []) if (u.name === old) add(result.proven, fc.file, u, 'use');
    }
    if (opts.allMatches && unprovenFiles.has(fc.file)) {   // D7: keep a file with an unproven call consistent when its calls are renamed
      for (const b of fc.bindings) if (b.local === old && b.imported === old && b.at) add(result.unproven, fc.file, b.at, 'import');
      for (const u of fc.uses ?? []) if (u.name === old) add(result.unproven, fc.file, u, 'use');
    }
  }

  result.proven.sort(byPosition);
  result.unproven.sort(byPosition);
  result.sites.sort(byPosition);
  return result;
}
