import * as fs from 'fs';
import * as path from 'path';
import type { Tree, SyntaxNode } from '../../syntax';
import type { FileOutline, ResolveResult } from '../../types';

// b594 (LG-4, C++): the private specs the calls reader writes for names that are no `#include` (`byResolver`, as C# `type T` and
// PHP `function A\f`), and their answers from the translation unit of the file. The include resolver itself (resolve.ts) is not
// changed: `withCallNames` wraps it and hands every other spec to it, and asks it which file an `#include` line names.
//
//   fn f @ a::b      f written qualified: a definition of f in a namespace that ends with a::b (`::f`: the global namespace, written `@ ::`)
//   fn f ? ns | u1 | u2   f written bare inside namespace `ns` ('' = global) with `using namespace` of u1, u2: a definition in `ns` or an
//                    enclosing namespace of it, or in u1 / u2
//   type T @ a::b    class T (`@ ` alone: written bare): the files that define the class and those that define its members (`T.m`)
//
// The translation unit of a file: the file, the files it includes (transitively, through the include resolver), and the
// implementation files of those headers (`order.cpp` of `order.hpp`: same stem, and it includes the header). A header that only
// declares a function has its definition there, so the call reaches the definition. What a file defines is its outline (the
// language's own parse and outline: the same names the call judge looks up) with the namespaces and classes around each name.

export type SymbolSpec =
  | { kind: 'fn'; name: string; qual: string[] | null; ctx: string[]; usings: string[][] }
  | { kind: 'type'; name: string; qual: string[] | null };

const segs = (s: string): string[] => s.split('::').map((x) => x.trim()).filter((x) => x.length > 0);

export const fnSpecQualified = (name: string, qual: string[] | 'global'): string => `fn ${name} @ ${qual === 'global' ? '::' : qual.join('::')}`;
export const fnSpecBare = (name: string, ctx: string[], usings: string[][]): string => `fn ${name} ? ${[ctx.join('::'), ...usings.map((u) => u.join('::'))].join(' | ')}`;
export const typeSpec = (name: string, qual: string[]): string => `type ${name} @ ${qual.join('::')}`;

export function isSymbolSpec(spec: string): boolean {
  return /^(?:fn|type) [^\s@?]+ [@?]/.test(spec);
}

export function parseSymbolSpec(spec: string): SymbolSpec | null {
  const m = /^(fn|type) ([^\s@?]+) ([@?]) ?(.*)$/.exec(spec);
  if (!m) return null;
  const [, kind, name, mark, rest] = m;
  if (kind === 'type') return mark === '@' ? { kind: 'type', name, qual: segs(rest).length > 0 ? segs(rest) : null } : null;
  if (mark === '@') return { kind: 'fn', name, qual: rest.trim() === '::' ? [''] : segs(rest), ctx: [], usings: [] };
  const [ctx, ...usings] = rest.split('|');
  return { kind: 'fn', name, qual: null, ctx: segs(ctx ?? ''), usings: usings.map(segs).filter((u) => u.length > 0) };
}

// Functions of the C library that are called unqualified (and `::`-qualified): `printf(...)` of <cstdio> is external when no file of the unit defines it.
export const C_LIBRARY: ReadonlySet<string> = new Set(('abort abs atexit atof atoi atol atoll bsearch calloc ceil clock cos cosh exit exp fabs fclose feof ferror fflush fgetc fgets floor fmod fopen fprintf fputc fputs fread free frexp fscanf fseek ftell fwrite getc getchar getenv gets isalnum isalpha isdigit islower isnan isspace isupper isxdigit labs ldexp llabs localtime log log10 longjmp malloc memchr memcmp memcpy memmove memset mktime modf perror pow printf putc putchar puts qsort rand realloc remove rename rewind scanf setjmp signal sin sinh snprintf sprintf sqrt srand sscanf strcat strchr strcmp strcoll strcpy strcspn strerror strftime strlen strncat strncmp strncpy strpbrk strrchr strspn strstr strtod strtok strtol strtoll strtoul strtoull system tan tanh time tolower toupper ungetc vfprintf vprintf vsnprintf vsprintf').split(' '));

/** One name a file defines, for the answers to `fn` and `type` specs. */
export interface CppDef {
  /** The outline name: `f`, `Class.m` (an out-of-line `ns::f` is `ns.f`, a 'method'), `Class` of a class or struct, `Status` of an enum. */
  name: string;
  kind: string;
  /** Namespaces (an anonymous one is `''`) and enclosing classes around the definition, outermost first; the name's own `Class.` part is not in it. */
  scope: string[];
  /** `static` or inside an anonymous namespace: only the file itself calls it. */
  internal: boolean;
  /** False when the file has parse errors: its namespaces and classes may be misplaced (macro-heavy headers), so `scope` and `internal` are not to be trusted. */
  known: boolean;
}

/** The outline's elements with the namespaces and classes around each (by line) and their linkage. */
export function scanDefs(tree: Tree, outline: FileOutline): CppDef[] {
  const known = !tree.rootNode.hasError;
  const spans: { name: string; start: number; end: number }[] = [];   // namespaces, 1-based lines, outermost first
  if (known) {
    for (const ns of tree.rootNode.descendantsOfType('namespace_definition')) {
      const name = ns.childForFieldName('name')?.text.replace(/\s+/g, '') ?? '';
      for (const part of name ? name.split('::') : ['']) spans.push({ name: part, start: ns.startPosition.row + 1, end: ns.endPosition.row + 1 });
    }
  }
  const classes = outline.elements.filter((e) => e.kind === 'class');
  const statics = new Set<number>();   // lines of `static` free functions
  for (const fn of tree.rootNode.descendantsOfType('function_definition')) {
    if (fn.namedChildren.some((c: SyntaxNode) => c.type === 'storage_class_specifier' && c.text === 'static')) statics.add(fn.startPosition.row + 1);
  }
  return outline.elements.map((e) => {
    const inside = (s: { start: number; end: number }): boolean => s.start <= e.startLine && e.endLine <= s.end;
    const around = [
      ...spans.filter(inside).map((s) => ({ name: s.name, start: s.start, order: 0 })),
      ...(known ? classes.filter((c) => c !== e && inside({ start: c.startLine, end: c.endLine }) && !e.name.startsWith(`${c.name}.`))
        .map((c) => ({ name: c.name, start: c.startLine, order: 1 })) : []),
    ].sort((a, b) => a.start - b.start || a.order - b.order).map((s) => s.name);
    const internal = known && (around.includes('') || (e.kind === 'function' && statics.has(e.startLine)));
    return { name: e.name, kind: e.kind, scope: around, internal, known };
  });
}

/** What the answers need from the language: its parse and outline, the tree release, the debug log and the result makers. */
export interface CallNamesReader {
  parse(code: string, file: string): Tree;
  outline(tree: Tree, file: string, code: string): FileOutline;
  release(tree: Tree): void;
  log(event: string, data: object): void;
  internal(target: string): ResolveResult;
  internalAll(targets: string[]): ResolveResult;
  external(pkg: string): ResolveResult;
  unresolved(reason: string): ResolveResult;
}

const NOT_A_TYPE = new Set(['return', 'else', 'new', 'throw', 'case', 'delete', 'not', 'and', 'or', 'co_return', 'co_await', 'co_yield', 'sizeof', 'if', 'while', 'for', 'switch']);
const HEADER_EXT = /\.(?:h|hh|hpp|hxx)$/;
const SOURCE_EXT = /\.(?:cpp|cc|cxx)$/;
const INCLUDE_LINE = /^[ \t]*#[ \t]*include[ \t]*(?:"([^"\n]+)"|<([^>\n]+)>)/gm;

/**
 * The include resolver `base` that also answers `fn f ...` and `type T ...` (the specs above) from the translation unit of the
 * asking file. Every file asked about is read and parsed once per resolver; b1207: not parsed at all when `factsOf` has its
 * definitions (the scan's resolverFacts: scanDefs of the scan's own parse and outline, kept in the parse cache).
 */
export function withCallNames(
  base: (fromFile: string, spec: string) => ResolveResult,
  repoRoot: string,
  sourceFiles: string[],
  reader: CallNamesReader,
  factsOf?: (file: string) => unknown
): (fromFile: string, spec: string) => ResolveResult {
  const files = new Set(sourceFiles);
  const texts = new Map<string, string>();
  const textOf = (file: string): string => {
    let text = texts.get(file);
    if (text === undefined) {
      try { text = fs.readFileSync(path.join(repoRoot, file), 'utf-8'); } catch (err) {
        reader.log('unreadable', { file, error: String(err) });
        text = '';
      }
      texts.set(file, text);
    }
    return text;
  };

  const includes = new Map<string, string[]>();
  const includesOf = (file: string): string[] => {
    let list = includes.get(file);
    if (list) return list;
    list = [];
    for (const m of textOf(file).matchAll(INCLUDE_LINE)) {
      const r = base(file, m[1] !== undefined ? m[1] : `<${m[2]}>`);
      if (r.status === 'internal' && r.target && r.target !== file && !list.includes(r.target)) list.push(r.target);
    }
    includes.set(file, list);
    return list;
  };

  /** The files `file` includes, directly and through other includes, in breadth-first order; not `file` itself. */
  const closures = new Map<string, string[]>();
  const closureOf = (file: string): string[] => {
    let seen = closures.get(file);
    if (seen) return seen;
    seen = [];
    const mark = new Set([file]);
    for (let i = -1; i < seen.length; i++) {
      for (const next of includesOf(i < 0 ? file : seen[i])) if (!mark.has(next)) { mark.add(next); seen.push(next); }
    }
    closures.set(file, seen);
    return seen;
  };

  let stems: Map<string, string[]> | null = null;
  const stemOf = (f: string): string => f.slice(f.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '');
  /** The implementation files of a header: same stem, a source extension, and an include of that header. */
  const implsOf = (header: string): string[] => {
    if (!HEADER_EXT.test(header)) return [];
    if (!stems) {
      stems = new Map();
      for (const f of [...files].sort()) {
        if (!SOURCE_EXT.test(f)) continue;
        const list = stems.get(stemOf(f));
        if (list) list.push(f); else stems.set(stemOf(f), [f]);
      }
    }
    return (stems.get(stemOf(header)) ?? []).filter((f) => includesOf(f).includes(header));
  };

  const candidates = new Map<string, string[]>();
  const candidatesOf = (file: string): string[] => {
    let list = candidates.get(file);
    if (list) return list;
    const unit = [file, ...closureOf(file)];
    list = [...new Set([...unit, ...unit.flatMap(implsOf)])];
    candidates.set(file, list);
    return list;
  };

  const defs = new Map<string, CppDef[]>();
  const defsOf = (file: string): CppDef[] => {
    let list = defs.get(file);
    if (list) return list;
    const facts = factsOf?.(file);   // b1207: the scan's scanDefs of this file (same parse, same outline): no second parse
    if (Array.isArray(facts)) {
      defs.set(file, facts as CppDef[]);
      return facts as CppDef[];
    }
    const code = textOf(file);
    const tree = reader.parse(code, file);
    try { list = scanDefs(tree, reader.outline(tree, file, code)); } finally { reader.release(tree); }
    defs.set(file, list);
    return list;
  };

  /** The names a text writes as a signature (`type name(`): read once per file with parse errors. */
  const signatures = new Map<string, Set<string>>();
  const signedIn = (file: string): Set<string> => {
    let names = signatures.get(file);
    if (!names) {
      names = new Set();
      for (const m of textOf(file).matchAll(/([\w>*&]+)[ \t]+([A-Za-z_]\w*)[ \t]*\(/g)) if (!NOT_A_TYPE.has(m[1])) names.add(m[2]);
      signatures.set(file, names);
    }
    return names;
  };
  let namespaces: Set<string> | null = null;
  /** Every namespace name any file of the repo opens (text scan, once): a qualifier that is none of them names a library outside the repo. */
  const repoNamespaces = (): Set<string> => {
    if (namespaces) return namespaces;
    namespaces = new Set();
    for (const f of [...files].sort()) {
      if (!HEADER_EXT.test(f) && !SOURCE_EXT.test(f)) continue;
      for (const m of textOf(f).matchAll(/\bnamespace[ \t\r\n]+([A-Za-z_]\w*(?:[ \t]*::[ \t]*[A-Za-z_]\w*)*)/g)) for (const n of m[1].split('::')) namespaces.add(n.trim());
    }
    return namespaces;
  };
  const outsideQualifier = (qual: string[]): boolean => qual.length > 0 && qual[0] !== '' && (qual[0] === 'std' || !repoNamespaces().has(qual[0]));
  const endsWith = (scope: string[], qual: string[]): boolean =>
    qual.length <= scope.length && qual.every((q, i) => scope[scope.length - qual.length + i] === q);
  const startsWith = (ctx: string[], scope: string[]): boolean =>
    scope.length <= ctx.length && scope.every((s, i) => ctx[i] === s);

  function answer(fromFile: string, sym: SymbolSpec): ResolveResult {
    // the standard library is never a repo file, whatever the repo defines under the same name
    if (sym.qual && sym.qual[0] === 'std') return reader.external('std');
    const cands = candidatesOf(fromFile);
    if (sym.kind === 'fn') {
      // the first element of the name in a file is the one the call judge reads: it must be a function that fits the spelling
      const fits = (d: CppDef, file: string): boolean => {
        if (d.kind !== 'function' || (d.internal && file !== fromFile)) return false;
        // a file with parse errors: its namespaces are not reliable; the qualifier must at least be a namespace some file opens, and the unique-file rule below keeps the answer safe
        if (!d.known) return !sym.qual || sym.qual.every((q) => q === '' || repoNamespaces().has(q));
        if (sym.qual) return sym.qual.length === 1 && sym.qual[0] === '' ? d.scope.length === 0 : endsWith(d.scope, sym.qual);
        return startsWith(sym.ctx, d.scope.filter((s) => s !== '')) || sym.usings.some((u) => endsWith(d.scope, u));
      };
      const hits: string[] = [];
      let alsoClass = false;
      for (const file of cands) {
        const list = defsOf(file);
        const first = list.find((d) => d.name === sym.name);
        if (first && fits(first, file)) hits.push(file);
        if (list.some((d) => d.kind === 'class' && d.name === sym.name)) alsoClass = true;
      }
      // `ns::T<int>(x)` / `T(x)` is a constructor call when a class of that name is in the unit: the function of that name is not what is called
      if (alsoClass) return reader.unresolved('a class of that name');
      if (hits.includes(fromFile)) return reader.internal(fromFile);
      if (hits.length === 1) {
        // a file the parser could not read may define (or declare) more overloads of the name: when its text has a signature of the name, the answer is not safe
        for (const file of cands) {
          if (file === hits[0] || !defsOf(file).some((d) => !d.known)) continue;
          if (signedIn(file).has(sym.name) && !defsOf(file).some((d) => d.name === sym.name)) return reader.unresolved('may be overloaded in a file with parse errors');
        }
        return reader.internal(hits[0]);
      }
      if (hits.length > 1) return reader.unresolved('ambiguous function');
      if (sym.qual && outsideQualifier(sym.qual)) return reader.external(sym.qual[0]);
      if ((!sym.qual || (sym.qual.length === 1 && sym.qual[0] === '')) && C_LIBRARY.has(sym.name) && !cands.some((f) => defsOf(f).some((d) => d.name === sym.name))) return reader.external('c');
      return reader.unresolved('function not found');
    }
    // type T: the files that define the class (and those that only define its members)
    const classFiles: string[] = [];
    const memberFiles: string[] = [];
    let otherNamespace = false;
    for (const file of cands) {
      const list = defsOf(file);
      const cls = list.find((d) => d.kind === 'class' && d.name === sym.name);
      if (cls) { if (!sym.qual || !cls.known || endsWith(cls.scope, sym.qual)) classFiles.push(file); else otherNamespace = true; }
      if (list.some((d) => d.kind === 'method' && d.name.startsWith(`${sym.name}.`) && !d.name.slice(sym.name.length + 1).includes('.'))) memberFiles.push(file);
    }
    const own = classFiles.includes(fromFile) ? [fromFile] : classFiles;
    if (own.length > 1) return reader.unresolved('ambiguous type');
    if (own.length === 0 && otherNamespace) return reader.unresolved('type of another namespace');
    const all = [...new Set([...own, ...memberFiles])];
    if (all.length > 0) return reader.internalAll(all);
    if (sym.qual && outsideQualifier(sym.qual)) return reader.external(sym.qual[0]);
    return reader.unresolved('type not found');
  }

  return (fromFile: string, spec: string): ResolveResult => {
    if (!isSymbolSpec(spec)) return base(fromFile, spec);
    const sym = parseSymbolSpec(spec);
    const result = sym ? answer(fromFile, sym) : reader.unresolved('bad symbol spec');
    reader.log(result.status, { from: fromFile, spec, ...(result.target && { target: result.target }), ...(result.reason && { reason: result.reason }) });
    return result;
  };
}
