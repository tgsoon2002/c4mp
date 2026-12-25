import { EDGE_KINDS } from '../callGraph/callResolve';
import { getHandlers, handlerFor } from '../languages';
import type { ElementKind, FileCalls, NameRef } from '../types';
import type { CallsTarget } from './calls';
import type { QueryContext } from './context';
import { QueryError } from './errors';

/** A top-level value, class or type; `kinds` has two entries when one file declares the name as a type and a value. */
export interface NameTarget extends CallsTarget { kinds: ElementKind[]; }

/** One place a name is written. `refs` lists it; a rename edits the ones with `renameable`. */
export interface NameSite {
  file: string;
  line: number;
  /** Absent when only the line is known (a default import, which does not write the name). */
  column?: number;
  kind: 'definition' | 'import' | 'use' | 'type' | 'export';
  /** The text there is the target's own name: false for an alias, a default import, and behind `export { X as Y }`. */
  renameable: boolean;
  /** `{ X }` of an object: a rename writes `X: newName`. */
  shorthand?: true;
  /** The other name at this place: the exported one (`export { X as Y }`, 'default') or an import's local alias. */
  as?: string;
}

/**
 * `unproven`: imports of the name, and their uses, from a module the scan could not resolve. `offeredBy`: the files that
 * have the name under its own text, to export or to use (the target's file first).
 */
export interface NameSites { sites: NameSite[]; unproven: NameSite[]; offeredBy: string[]; }

const KIND_AT: Record<NameRef['at'], NameSite['kind']> = {
  declaration: 'definition', value: 'use', type: 'type', typeof: 'type', import: 'import', export: 'export',
};

const plainName = (name: string): string => name.replace(/#\d+$/, '');   // `X#2`: a second declaration of X
const exportedName = (r: NameRef): string => r.imported ?? r.name;

function bySite(a: NameSite, b: NameSite): number {
  return a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.column ?? 0) - (b.column ?? 0);
}

/** The top-level values, classes and types that `path#name` or a bare name means, one entry per file. */
export function nameTargets(ctx: QueryContext, input: string): NameTarget[] {
  const text = (input ?? '').trim();
  const hash = text.indexOf('#');
  const wantFile = hash >= 0 ? text.slice(0, hash) : null;
  const name = plainName(hash >= 0 ? text.slice(hash + 1) : text);
  const out: NameTarget[] = [];
  for (const f of ctx.snapshot.files) {
    if (wantFile !== null && f.file !== wantFile) continue;
    const hits = [...f.elements, ...(f.values ?? [])].filter((e) => !EDGE_KINDS.includes(e.kind) && e.kind !== 'test' && plainName(e.name) === name);
    if (hits.length === 0) continue;
    out.push({ name, file: f.file, line: Math.min(...hits.map((e) => e.startLine)), kinds: [...new Set(hits.map((e) => e.kind))] });
  }
  return out;
}

/** True when `fc` has an `export * from` of `spec`: an export statement that FileCalls.nameRefs lists no name for. */
function hasStarExport(fc: FileCalls, spec: string, lines: number[]): boolean {
  const bound = new Set(fc.bindings.filter((b) => b.spec === spec).map((b) => b.local));
  const named = new Set((fc.nameRefs ?? [])
    .filter((r) => r.at === 'export' && r.from === spec && !bound.has(r.name))
    .map((r) => Math.max(...lines.filter((l) => l <= r.line))));
  return lines.some((l) => !named.has(l));
}

/**
 * Every place the target is written, in its own language (b1298; `refs` and the rename of values, classes and types).
 * It follows the names a file offers to others: from the target's file through imports, `ns.X`, `export { X as Y }` and
 * `export * from`, over any number of files; each (file, offered name) pair is followed once, so cycles end. Not seen:
 * `export * as ns`, `from m import *`, `import('./m').X`.
 */
export function nameSitesOf(ctx: QueryContext, target: NameTarget): NameSites {
  const handlers = getHandlers(ctx.config.languages);
  const handler = handlerFor(target.file, handlers);
  const calls = new Map((ctx.snapshot.calls ?? []).filter((fc) => fc.nameRefs && handlerFor(fc.file, handlers) === handler).map((fc) => [fc.file, fc]));
  const own = calls.get(target.file);
  if (!own) throw new QueryError('invalid', `refs for a ${target.kinds[0]} is not supported for ${handler?.id ?? target.file} yet`);
  if (target.name.includes('.')) throw new QueryError('invalid', `refs for a ${target.kinds[0]} inside another one is not supported yet (${target.name})`);

  // who imports a file, by which specs; the export-from lines per (file, spec); the specs nothing was found for
  const importers = new Map<string, Map<string, Set<string>>>();
  const exportLines = new Map<string, number[]>();
  const unresolved = new Map<string, Set<string>>();
  for (const { file, imports } of ctx.snapshot.imports ?? []) {
    if (!calls.has(file)) continue;
    for (const rec of imports) {
      if (rec.status === 'unresolved') unresolved.set(file, (unresolved.get(file) ?? new Set()).add(rec.spec));
      if (rec.status !== 'internal' || !rec.target) continue;
      const files = importers.get(rec.target) ?? new Map<string, Set<string>>();
      importers.set(rec.target, files.set(file, (files.get(file) ?? new Set()).add(rec.spec)));
      const key = `${file}\0${rec.spec}`;
      if (rec.kind === 'export-from') exportLines.set(key, [...(exportLines.get(key) ?? []), rec.line]);
    }
  }
  const importLine = (file: string, spec: string): number =>
    ctx.snapshot.imports!.find((i) => i.file === file)!.imports.find((i) => i.spec === spec)!.line;

  const result: NameSites = { sites: [], unproven: [], offeredBy: [] };
  const seen = new Set<string>();
  const add = (list: NameSite[], site: NameSite): void => {
    const key = `${site.file}:${site.line}:${site.column ?? 0}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push(site);
  };
  const siteOf = (file: string, r: NameRef, renameable: boolean): NameSite => ({
    file, line: r.line, column: r.column, kind: KIND_AT[r.at], renameable,
    ...(r.shorthand && { shorthand: true as const }), ...(r.as !== undefined && { as: r.as }),
  });

  // names offered to other files; `isOwn`: the offered name is the target's own name, no alias in between
  const offered: { file: string; name: string; isOwn: boolean }[] = [];
  const done = new Set<string>();
  const offer = (file: string, name: string, isOwn: boolean): void => {
    const key = `${file}\0${name}`;
    if (done.has(key)) return;
    done.add(key);
    offered.push({ file, name, isOwn });
    if (isOwn) result.offeredBy.push(file);
  };
  // a name in scope is offered as it is (Python, module.exports), unless the file exports something under that name
  const offerInScope = (fc: FileCalls, name: string, isOwn: boolean): void => {
    if (!fc.nameRefs!.some((r) => r.at === 'export' && (r.as ?? r.name) === name)) offer(fc.file, name, isOwn);
  };
  const declares = (file: string, name: string): boolean => {
    const f = ctx.snapshot.files.find((x) => x.file === file);
    return f !== undefined && [...f.elements, ...(f.values ?? [])].some((e) => e.name === name);
  };

  for (const r of own.nameRefs!) {
    if (r.from !== undefined || r.name !== target.name) continue;
    add(result.sites, siteOf(target.file, r, true));
    if (r.at === 'export') offer(target.file, r.as ?? r.name, r.as === undefined);
    else if (r.as !== undefined) offer(target.file, r.as, false);   // `export default class X`
  }
  if (!result.sites.some((s) => s.kind === 'definition')) add(result.sites, { file: target.file, line: target.line, kind: 'definition', renameable: false });
  offerInScope(own, target.name, true);

  for (let o = offered.shift(); o; o = offered.shift()) {
    const { name, isOwn } = o;
    for (const [file, specs] of importers.get(o.file) ?? []) {
      const fc = calls.get(file)!;
      for (const b of fc.bindings) {
        if (!specs.has(b.spec) || b.imported !== name) continue;
        const as = b.local !== name ? { as: b.local } : {};
        add(result.sites, b.at ? { file, ...b.at, kind: 'import', renameable: isOwn, ...as }
          : { file, line: importLine(file, b.spec), kind: 'import', renameable: false, ...as });
        offerInScope(fc, b.local, isOwn && b.local === name);
      }
      for (const r of fc.nameRefs!) {
        if (r.from === undefined || !specs.has(r.from) || exportedName(r) !== name) continue;
        const keeps = isOwn && r.imported === undefined;
        add(result.sites, siteOf(file, r, keeps));
        if (r.at === 'export') offer(file, r.as ?? r.name, keeps && r.as === undefined);
        else if (r.at === 'import') offerInScope(fc, r.as ?? r.name, keeps && r.as === undefined);
      }
      if (name === 'default' || declares(file, name)) continue;   // `export *` leaves both out
      for (const spec of specs) {
        const lines = exportLines.get(`${file}\0${spec}`);
        if (lines && hasStarExport(fc, spec, lines)) offerInScope(fc, name, isOwn);
      }
    }
  }

  for (const [file, specs] of unresolved) {
    const fc = calls.get(file)!;
    for (const b of fc.bindings) if (b.at && b.imported === target.name && specs.has(b.spec)) add(result.unproven, { file, ...b.at, kind: 'import', renameable: true, ...(b.local !== b.imported && { as: b.local }) });
    for (const r of fc.nameRefs!) if (r.from !== undefined && specs.has(r.from) && exportedName(r) === target.name) add(result.unproven, siteOf(file, r, r.imported === undefined));
  }
  result.sites.sort(bySite);
  result.unproven.sort(bySite);
  return result;
}

/**
 * b1300: `typeof fn` in a type position (TypeScript), for a top-level function: the call graph lists calls, imports and
 * value uses only. Own file, unaliased imports and `typeof ns.fn`.
 */
export function typeofSitesOf(ctx: QueryContext, target: CallsTarget): NameSite[] {
  const out: NameSite[] = [];
  for (const fc of ctx.snapshot.calls ?? []) {
    const specs = new Set(fc.bindings.filter((b) => b.target === target.file).map((b) => b.spec));
    for (const r of fc.nameRefs ?? []) {
      const hit = r.from === undefined ? fc.file === target.file : specs.has(r.from);
      if (r.at === 'typeof' && hit && r.name === target.name && r.imported === undefined) {
        out.push({ file: fc.file, line: r.line, column: r.column, kind: 'type', renameable: true });
      }
    }
  }
  return out;
}
