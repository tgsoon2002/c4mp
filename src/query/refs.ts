import { EDGE_KINDS, callIndex } from '../callGraph/callResolve';
import { localId } from '../names';
import type { ElementKind, RenameKind } from '../types';
import type { CallersResult, CallsTarget } from './calls';
import { byRef, callersOf, resolveCallTarget } from './calls';
import { queryBaseOf, type QueryBase, type QueryContext } from './context';
import { QueryError } from './errors';
import { webRefsOf, webTargetOf, type WebRefsResult } from './webNames';
import { nameSitesOf, nameTargets, type NameSite, type NameTarget } from './nameSites';
import { renameSitesOf } from './renameSites';

export const REF_KINDS = ['definition', 'import', 'call', 'use', 'type', 'export'] as const;

export interface RefSite {
  file: string;
  line: number;
  column?: number;
  kind: RenameKind | NameSite['kind'];
  caller?: string;
}

export interface RefsResult {
  /** `kinds` is set for a value, class or type; two entries when one file declares the name as both. */
  target: CallsTarget & { kinds?: ElementKind[] };
  files: number;
  total: number;
  refs: RefSite[];
  unproven: RefSite[];
}

function byPosition(a: RefSite, b: RefSite): number {
  return a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || (a.column ?? 0) - (b.column ?? 0);
}

const position = (s: RefSite): string => `${s.file}:${s.line}:${s.column ?? 0}`;

function asRef(s: RefSite): RefSite {
  return { file: s.file, line: s.line, ...(s.column !== undefined && { column: s.column }), kind: s.kind, ...(s.caller !== undefined && { caller: s.caller }) };
}

/**
 * What `input` means: a function or method (`fn`), a value, class or type (`named`), or both when one file declares a
 * function and a type of that name. An exact name wins over the last name of a method.
 */
function refTarget(ctx: QueryContext, input: string): { fn?: CallsTarget; named?: NameTarget } {
  const named = nameTargets(ctx, input);
  if (named.length === 0) {
    try {
      return { fn: resolveCallTarget(ctx, input) };
    } catch (e) {
      if (!(e instanceof QueryError) || e.code !== 'not-found') throw e;
      throw new QueryError('not-found', `no function, method, class, type or value matches "${input}"; use find to look it up (path#name picks a file)`);
    }
  }
  const { name } = named[0];
  const wantFile = input.includes('#') ? named[0].file : null;
  const fns = ctx.snapshot.files
    .filter((f) => (wantFile === null || f.file === wantFile) && f.elements.some((e) => EDGE_KINDS.includes(e.kind) && e.name === name))
    .map((f) => f.file);
  const files = [...new Set([...fns, ...named.map((t) => t.file)])].sort();
  if (files.length > 1) throw new QueryError('ambiguous', `"${input}" matches ${files.length} names; use path#name`, files.map((f) => `${f}#${name}`));
  return { named: named[0], ...(fns.length > 0 && { fn: resolveCallTarget(ctx, `${fns[0]}#${name}`) }) };
}

/**
 * Every proven place a function, method, top-level value, class or type is written, plus same-name sites that could not
 * be proven (never counted). Read-only. Functions and methods: `renameSitesOf` with allMatches, definition added;
 * the rest: `nameSitesOf`.
 */
export function refsOf(ctx: QueryContext, input: string, opts?: { kind?: RefSite['kind'] }): RefsResult {
  const kind = opts?.kind;
  if (kind !== undefined && !(REF_KINDS as readonly string[]).includes(kind)) {
    throw new QueryError('invalid', `kind must be one of ${REF_KINDS.join(', ')} (got '${String(kind)}')`);
  }
  const { fn, named: declared } = refTarget(ctx, input);
  // a language that records no names still answers for the function of a name that is also a type
  const named = !fn || ctx.snapshot.calls?.find((c) => c.file === fn.file)?.nameRefs ? declared : undefined;
  let refs: RefSite[] = [];
  let unproven: RefSite[] = [];
  if (fn) {
    const sites = renameSitesOf(ctx, fn, { allMatches: true });
    refs = sites.proven.map(asRef);
    unproven = sites.unproven.map(asRef);
  }
  if (named) {
    const names = nameSitesOf(ctx, named);
    // one entry per position, the last one wins: a name site knows `type` and `export`, but a call stays a call
    const merge = (fnSites: RefSite[], nameSites: NameSite[]): RefSite[] =>
      [...new Map([...fnSites, ...nameSites.map(asRef), ...fnSites.filter((s) => s.kind === 'call')].map((s) => [position(s), s])).values()];
    refs = merge(refs, names.sites);
    const proven = new Set(refs.map(position));
    unproven = merge(unproven, names.unproven).filter((s) => !proven.has(position(s)));
  }
  if (fn && !refs.some((s) => s.kind === 'definition' && s.file === fn.file && s.line === fn.line)) refs.push({ file: fn.file, line: fn.line, kind: 'definition' });
  refs.sort(byPosition);
  unproven.sort(byPosition);
  if (kind !== undefined) {
    refs = refs.filter((s) => s.kind === kind);
    unproven = unproven.filter((s) => s.kind === kind);
  }
  const target: RefsResult['target'] = named ? { ...named, kinds: [...(fn ? ['function' as const] : []), ...named.kinds] } : fn!;
  return { target, files: new Set(refs.map((s) => s.file)).size, total: refs.length, refs, unproven };
}

/**
 * b1305: the one entry of `refs` (CLI and MCP). `.x`, `#x` and `[data-x]` are CSS classes, ids and data- attributes,
 * answered from the text of the files without a code scan; anything else goes to refsOf on the full scan.
 */
export function refsAnyOf(on: QueryBase | QueryContext, input: string, opts?: { kind?: RefSite['kind'] }): RefsResult | WebRefsResult {
  const web = webTargetOf(input);
  if (!web) return refsOf(queryBaseOf(on).full(), input, opts);
  const kind = opts?.kind;
  if (kind !== undefined && !(REF_KINDS as readonly string[]).includes(kind)) {
    throw new QueryError('invalid', `kind must be one of ${REF_KINDS.join(', ')} (got '${String(kind)}')`);
  }
  return webRefsOf(on, web, kind);
}

/** `otherUses` (b1299): proven places that use the function without calling it (passed as a value, exported by name). */
export interface CallersAndUses extends CallersResult { otherUses: number; }

/**
 * The `callers` answer for a reader: the callers, plus how many `use` sites `refs` lists that are no calls. b1383: also
 * the calls renameSitesOf proves through a re-export (taken out of `unresolved` when they have the target's name).
 */
export function callersAndUses(ctx: QueryContext, input: string): CallersAndUses {
  const callers = callersOf(ctx, input);
  const { proven } = renameSitesOf(ctx, callers.target, { allMatches: false });
  // b1383: calls renameSitesOf proves through a re-export, where the call graph stops: the same answer as refs
  const byCaller = new Map(callers.callers.map((c) => [`${c.file}#${c.name}`, c]));
  const listed = new Set(callers.callers.flatMap((c) => (c.sites ?? []).map((s) => `${c.file}:${s.line}:${s.column}`)));
  const sameName = new Set(callIndex(ctx.snapshot).sites
    .filter((s) => s.at && s.verdict.kind === 'unresolved' && s.callee !== null && localId(s.callee) === localId(callers.target.name))
    .map((s) => `${s.file}:${s.at!.line}:${s.at!.column}`));
  let unresolved = callers.unresolved;
  for (const s of proven) {
    const key = `${s.file}:${s.line}:${s.column}`;
    if (s.kind !== 'call' || s.caller === undefined || listed.has(key)) continue;
    if (sameName.has(key)) unresolved--;
    const known = byCaller.get(`${s.file}#${s.caller}`);
    const sites = [...(known?.sites ?? []), { line: s.line, column: s.column }].sort((a, b) => a.line - b.line || a.column - b.column);
    byCaller.set(`${s.file}#${s.caller}`, { name: s.caller, file: s.file, line: sites[0].line, column: sites[0].column, resolved: true, sites });
  }
  return { ...callers, callers: [...byCaller.values()].sort(byRef), unresolved, otherUses: proven.filter((s) => s.kind === 'use').length };
}
