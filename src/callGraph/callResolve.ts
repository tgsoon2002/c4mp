import type { CodeElement, FileCalls, PackageScope, Snapshot } from '../types';

/** The pseudo caller of calls made outside any named function. The parser names it; the call graph hands it to its
 *  users beside callIndex (b492, row Q8). It lives in Foundation (b592) so the parser (Readers) never imports the call
 *  graph (Engines); re-exported here for those users. */
export { MODULE_CALLER } from '../constants';

// P8 call resolution, moved down from query/calls.ts (Phase 26, ATTACH-DESIGN A1) so engines (the test attachment)
// and the calls / callers queries judge call sites with one set of rules.

/** What a call site reaches: a function or method of the repo, an external package or builtin, or nothing traced. */
export type Verdict = { kind: 'edge'; file: string; name: string } | { kind: 'external' } | { kind: 'unresolved' };

/** `line` is where the call expression starts; b682 `at` is the called name's line and column (RawCall.at). */
export interface CallSite { file: string; caller: string; line: number; callee: string | null; verdict: Verdict; at?: { line: number; column: number }; }

export interface CallIndex {
  sites: CallSite[];
  elements: Map<string, CodeElement>;   // `file#name` of every element of the scan (the first one of a repeated name)
}

const GLOBALS = new Set([
  'console', 'JSON', 'Math', 'Object', 'Array', 'Promise', 'String', 'Number', 'Boolean', 'Date', 'Map', 'Set',
  'WeakMap', 'WeakSet', 'Error', 'RegExp', 'Symbol', 'Buffer', 'process', 'Reflect', 'Intl', 'URL', 'BigInt',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'queueMicrotask', 'parseInt',
  'parseFloat', 'isNaN', 'isFinite', 'fetch', 'structuredClone', 'encodeURIComponent', 'decodeURIComponent',
  'encodeURI', 'decodeURI', 'globalThis', 'Function', 'Uint8Array', 'TextEncoder', 'TextDecoder',
]);

/** Element kinds a call edge can end at. */
export const EDGE_KINDS = ['function', 'method'];

/** b1130 (LG-2c): which element names the files of one package scope offer to each other. */
export interface ScopeIndex {
  /** The file `name` is declared in, when exactly ONE other file of the caller's scope offers it (two = ambiguous = null). */
  find(callerFile: string, name: string): string | null;
}

/** Scope index of a scan: function and method names by scope key. Null when no file has a scope. */
export function scopeIndex(scopes: Record<string, PackageScope> | undefined, outlines: { file: string; elements: CodeElement[] }[]): ScopeIndex | null {
  if (!scopes || Object.keys(scopes).length === 0) return null;
  const offered = new Map<string, { file: string; hidden: boolean }[]>();   // `key\0name` -> files declaring it
  for (const { file: f, elements } of outlines) {
    const sc = scopes[f];
    if (!sc) continue;
    const types = sc.types ? new Set(sc.types) : null;
    for (const el of elements) {
      if (!EDGE_KINDS.includes(el.kind)) continue;
      if (types) { const dot = el.name.indexOf('.'); if (dot < 0 || !types.has(el.name.slice(0, dot))) continue; }
      const id = `${sc.key}\0${el.name}`;
      const entry = { file: f, hidden: sc.hidden === true };
      const list = offered.get(id);
      if (list) list.push(entry); else offered.set(id, [entry]);
    }
  }
  return {
    find(callerFile, name) {
      const sc = scopes[callerFile];
      if (!sc) return null;
      const hits = (offered.get(`${sc.key}\0${name}`) ?? []).filter((e) => e.file !== callerFile && (!e.hidden || sc.hidden === true));
      return hits.length === 1 ? hits[0].file : null;
    },
  };
}

const aliasMaps = new WeakMap<Map<string, CodeElement>, Map<string, CodeElement>>();

/** b1188: `file#alias` -> element, for the elements of the map that have an old name; built once per map. */
function aliasesOf(elements: Map<string, CodeElement>): Map<string, CodeElement> {
  let out = aliasMaps.get(elements);
  if (!out) {
    out = new Map();
    for (const [key, el] of elements) {
      if (!el.alias) continue;
      const k = `${key.slice(0, key.length - el.name.length - 1)}#${el.alias}`;
      if (!out.has(k)) out.set(k, el);
    }
    aliasMaps.set(elements, out);
  }
  return out;
}

/** Verdict for every call site of one file: same-file names, imported names, instances, `this`, namespace imports; with
 *  `scope` (b1130), a name the file and its imports do not resolve is looked up in the other files of its package scope. */
export function judge(fc: FileCalls, elements: Map<string, CodeElement>, scope?: ScopeIndex | null): CallSite[] {
  const bindings = new Map(fc.bindings.map((b) => [b.local, b]));
  const instances = new Map(fc.instances.map((i) => [i.name, i.className]));
  const unresolved: Verdict = { kind: 'unresolved' };

  const aliases = aliasesOf(elements);
  // b1188: a name no element has may be an element's old name (`alias`): the edge then ends at that element's name
  const edgeTo = (file: string, name: string): Verdict | null => {
    const el = elements.get(`${file}#${name}`) ?? aliases.get(`${file}#${name}`);
    return el && EDGE_KINDS.includes(el.kind) ? { kind: 'edge', file, name: el.name } : null;
  };

  const verdictOf = (caller: string, callee: string | null): Verdict => {
    if (callee === null) return unresolved;
    const parts = callee.split('.');
    const head = parts[0];
    const bound = bindings.get(head);
    // b1130: the scope is asked only for a name no import of the file binds to a file (a builtin binding does not count)
    const scoped = (name: string, b = bound): Verdict | null => {
      if (!scope || b?.target || (b?.external && b.spec !== '<builtin>')) return null;
      const file = scope.find(fc.file, name);
      return file ? edgeTo(file, name) : null;
    };
    if (parts.length === 1) {
      return edgeTo(fc.file, head)
        ?? (bound?.target && bound.imported !== 'default' && bound.imported !== '*' ? edgeTo(bound.target, bound.imported) : null)
        ?? scoped(head)
        ?? (bound?.external || (!bound && GLOBALS.has(head)) ? { kind: 'external' } : unresolved);
    }
    if (head === 'this') {
      const dot = caller.indexOf('.');
      if (parts.length !== 2 || dot <= 0) return unresolved;
      const own = `${caller.slice(0, dot)}.${parts[1]}`;
      return edgeTo(fc.file, own) ?? scoped(own) ?? unresolved;
    }
    if (parts.length === 2) {
      const member = parts[1];
      const cls = instances.get(head);
      if (cls) {
        const viaImport = bindings.get(cls);
        // b593: a type that lives in several files (C# partial class) is looked for in each, in order
        const hit = viaImport?.target
          ? (viaImport.targets ?? [viaImport.target]).map((t) => edgeTo(t, `${viaImport.imported}.${member}`)).find((v) => v !== null) ?? null
          : edgeTo(fc.file, `${cls}.${member}`);
        if (hit) return hit;
        const near = scoped(`${cls}.${member}`, viaImport);   // b1130: the class is declared in a file of the package scope
        if (near) return near;
      }
      const local = edgeTo(fc.file, callee);   // object literal method or static method: `obj.m`, `Class.m`
      if (local) return local;
      // b598: a namespace or package import can reach any of its files, in order; one target for every other import
      for (const target of bound?.targets ?? (bound?.target ? [bound.target] : [])) {
        const hit = bound!.imported === '*' ? edgeTo(target, member) : edgeTo(target, `${bound!.imported}.${member}`);
        if (hit) return hit;
      }
      if (!cls) { const near = scoped(callee); if (near) return near; }   // b1130: `Type.m` of a type in another file of the package scope
    } else {
      const local = edgeTo(fc.file, callee);   // b1188: a function of the same file named by a path (Rust `a.b.f`)
      if (local) return local;
    }
    return bound?.external || (!bound && !instances.has(head) && GLOBALS.has(head)) ? { kind: 'external' } : unresolved;
  };

  return fc.calls.map((c) => ({ file: fc.file, caller: c.caller, line: c.line, callee: c.callee, verdict: verdictOf(c.caller, c.callee), ...(c.at && { at: c.at }) }));
}

const indexes = new WeakMap<Snapshot, CallIndex>();

/** Every call site of the scan with its verdict; built once per snapshot object (the MCP context caches it). */
export function callIndex(snapshot: Snapshot): CallIndex {
  let idx = indexes.get(snapshot);
  if (!idx) {
    const elements = new Map<string, CodeElement>();
    for (const f of snapshot.files) for (const e of f.elements) if (!elements.has(`${f.file}#${e.name}`)) elements.set(`${f.file}#${e.name}`, e);
    const scope = scopeIndex(snapshot.scopes, snapshot.files);
    idx = { sites: (snapshot.calls ?? []).flatMap((fc) => judge(fc, elements, scope)), elements };
    indexes.set(snapshot, idx);
  }
  return idx;
}
