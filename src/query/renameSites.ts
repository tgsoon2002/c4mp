import { callIndex } from '../callGraph/callResolve';
import { getHandlers, handlerFor } from '../languages';
import { localId } from '../names';
import type { RenameKind, RenameSite } from '../types';
import type { CallsTarget } from './calls';
import type { QueryContext } from './context';
import { nameSitesOf, typeofSitesOf, type NameSite, type NameSites } from './nameSites';

/** A text position a rename edits: `old` is the name the text must read there; `text: 'shorthand'` marks `{ old }` (the service writes `old: new`). */
export interface RenameEditSite { file: string; line: number; column: number; old: string; text?: 'shorthand'; }

/**
 * `proven`: sites the call graph or the name references prove reach the target. `unproven`: same-name calls the graph
 * could not resolve (with `allMatches`, also the unaliased import specifier and uses of that name in the files holding
 * them, kinds import/use), and imports of the name from a module the scan did not find.
 * `sites`: the positions to edit: every proven one whose text is the target's name, and the unproven ones only with
 * `allMatches`. `offeredBy` (b1383): the files that offer a top-level function under its own name (NameSites), [] when
 * the language records no names.
 */
export interface RenameSitesResult { proven: RenameSite[]; unproven: RenameSite[]; sites: RenameEditSite[]; offeredBy: string[]; }

function byPosition(a: { file: string; line: number; column: number }, b: { file: string; line: number; column: number }): number {
  return a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column;
}

/** b1383: the name references of a top-level function (nameSitesOf); null when its language records none. */
function functionNameSites(ctx: QueryContext, target: CallsTarget): NameSites | null {
  if (!ctx.snapshot.calls?.find((c) => c.file === target.file)?.nameRefs) return null;
  return nameSitesOf(ctx, { ...target, kinds: ['function'] });
}

/**
 * Where renaming `target` touches the code (ED-4 section 2 and the call/import/use rows of section 3), read from the
 * call graph and, for a top-level function, the name references (`typeof fn`; b1383: through re-exports): no file is
 * read. The text at an aliased call site is not known here, so the site is listed with
 * `old` and the caller of this function drops the ones whose text differs. Same language as the target only.
 */
export function renameSitesOf(ctx: QueryContext, target: CallsTarget, opts: { allMatches: boolean }): RenameSitesResult {
  const result: RenameSitesResult = { proven: [], unproven: [], sites: [], offeredBy: [] };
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
  const keyOf = (file: string, pos: { line: number; column: number }): string => `${file}:${pos.line}:${pos.column}`;

  // `edit: false`: listed, never edited (the text there is another name: an alias, behind `export { f as g }`)
  const add = (list: RenameSite[], file: string, pos: { line: number; column: number }, kind: RenameKind, caller?: string, edit = true): void => {
    const key = keyOf(file, pos);
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ file, line: pos.line, column: pos.column, kind, ...(caller !== undefined && { caller }) });
    if (edit && (list === result.proven || opts.allMatches)) result.sites.push({ file, line: pos.line, column: pos.column, old });
  };

  // b1383: the name references follow a top-level function through `export { f } from`, `export { f as g } from` and
  // `export * from`, where the call graph stops (nameSitesOf, the tracer of values and classes); null: no names read
  const names = target.name.includes('.') ? null : functionNameSites(ctx, target);
  const named = new Map<string, NameSite>();
  for (const s of names?.sites ?? []) if (s.kind !== 'definition' && s.column !== undefined) named.set(keyOf(s.file, { line: s.line, column: s.column }), s);
  if (names) result.offeredBy = names.offeredBy;

  const unprovenFiles = new Set<string>();
  for (const s of callIndex(ctx.snapshot).sites) {
    if (!s.at || !sameLanguage(s.file)) continue;
    const v = s.verdict;
    const key = keyOf(s.file, s.at);
    const name = named.get(key);
    if (v.kind === 'edge' && v.file === target.file && v.name === target.name) {
      add(result.proven, s.file, s.at, 'call', s.caller);
    } else if (name) {
      if (v.kind === 'edge') named.delete(key);   // the call graph proves another function there: it wins
      else add(result.proven, s.file, s.at, 'call', s.caller, name.renameable);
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
  // b1300: `typeof fn` in a type; b1383: the rest of the name references (re-exports, imports and uses behind them)
  if (!target.name.includes('.')) for (const s of typeofSitesOf(ctx, target)) add(result.proven, s.file, { line: s.line, column: s.column! }, 'type');
  for (const s of named.values()) add(result.proven, s.file, { line: s.line, column: s.column! }, s.kind, undefined, s.renameable);
  for (const s of names?.unproven ?? []) if (s.column !== undefined) add(result.unproven, s.file, { line: s.line, column: s.column }, s.kind, undefined, s.renameable);

  result.proven.sort(byPosition);
  result.unproven.sort(byPosition);
  result.sites.sort(byPosition);
  return result;
}
