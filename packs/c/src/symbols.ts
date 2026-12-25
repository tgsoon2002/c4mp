import * as fs from 'fs';
import * as path from 'path';
import { C_LIBRARY } from './cfamily/clib';
import type { FileOutline, ResolveResult, SyntaxNode, Tree } from './kit';

// b1366 (C4): the answers to `fn f`, the private spec the calls reader (calls.ts) writes for a name that is no `#include`
// (`byResolver`, as C++ b594). The include resolver itself (resolve.ts) is not changed: `withCFunctionNames` wraps it, hands every
// other spec to it, and asks it which file an `#include` line names.
//
// C has one name space for functions, no methods and no overloads, so a call is proven when the name is defined once where the
// compiler and the linker would find it:
//   1. the unit: the file and its include closure (breadth first). A definition of the name there wins, `static` ones and macros
//      included (a `.c` file that includes another `.c` file sees its `static` functions). One file: that file. Several: ambiguous.
//   2. declared in the unit: a file of the closure declares the name (a prototype or `extern`). The definition files are the files
//      of the repo that define the name, not `static`, and include a declaring file (directly or through other files). One: that
//      file. Several: ambiguous. None: go on. This is what the linker does, so a vendored copy of a library (its own header, its own
//      `.c`) stays apart from another function of the same name: each call's declaring header picks its copy.
//   3. a name of the C library that no file of the repo defines: external `c`.
//   4. else unresolved.
// Not resolved by design: calls through function pointers, calls written in macro bodies, a name defined only under another `#if`
// branch than the one the parse kept, implicit declarations (no prototype, defined in a file the caller does not include), a name
// declared in a system header that is not in the C library list.

/** `fn f`: the spec of a function name the file does not define itself. */
export const fnSpec = (name: string): string => `fn ${name}`;
const FN_SPEC = /^fn ([A-Za-z_][A-Za-z0-9_]*)$/;
const INCLUDE_LINE = /^[ \t]*#[ \t]*include[ \t]*(?:"([^"\n]+)"|<([^>\n]+)>)/gm;
const C_FILE = /\.[ch]$/;
const INLINE = new Set(['inline', '__inline', '__inline__']);

/** One name a file defines. */
export interface CDef {
  /** The outline name without the `#N` of a repeated name. */
  name: string;
  /** `function`: a function definition; `macro`: a function-like `#define` (listed by the outline as a function). */
  kind: 'function' | 'macro';
  /** True when the definition is private to the translation unit that has it: `static`, `inline` without `extern`, and every macro. */
  isStatic: boolean;
  line: number;
}

/** The resolver facts of one file (kept in the parse cache); `lang` lets the resolver ignore the facts of another language. */
export interface CFacts {
  lang: 'c';
  defs: CDef[];
  /** The names the file declares without defining them: prototypes and `extern` function declarations (not `static`). */
  decls: string[];
}

export function isCFacts(value: unknown): value is CFacts {
  const v = value as Partial<CFacts> | null;
  return typeof v === 'object' && v !== null && v.lang === 'c' && Array.isArray(v.defs) && Array.isArray(v.decls);
}

const hasSpecifier = (node: SyntaxNode, type: string, text: string): boolean =>
  node.namedChildren.some((c) => c.type === type && c.text === text);

/** The name a prototype declarator declares (`int f(void)`, `struct s *f(void)`), else null (a variable, a function pointer). */
function prototypeName(d: SyntaxNode | null): string | null {
  let seen = false;
  while (d) {
    if (d.type === 'function_declarator') { seen = true; d = d.childForFieldName('declarator'); continue; }
    if (d.type === 'pointer_declarator' || d.type === 'attributed_declarator') {
      d = d.childForFieldName('declarator') ?? d.namedChildren.find((c) => /declarator$/.test(c.type)) ?? null;
      continue;
    }
    return seen && d.type === 'identifier' ? d.text : null;
  }
  return null;
}

/** True when `node` is inside a function body (a block-scope prototype names no file-level declaration). */
function insideBody(node: SyntaxNode): boolean {
  for (let p = node.parent; p; p = p.parent) if (p.type === 'compound_statement') return true;
  return false;
}

/** What a file defines (the outline's functions and macros, with their linkage) and declares (prototypes). */
export function scanCDefs(tree: Tree, outline: FileOutline): CFacts {
  const root = tree.rootNode;
  const privateLines = new Set<number>();   // lines of `static` functions and of `inline` ones without `extern`
  for (const fn of root.descendantsOfType('function_definition')) {
    const isStatic = hasSpecifier(fn, 'storage_class_specifier', 'static');
    const isInline = fn.namedChildren.some((c) => c.type === 'storage_class_specifier' && INLINE.has(c.text));
    if (isStatic || (isInline && !hasSpecifier(fn, 'storage_class_specifier', 'extern'))) privateLines.add(fn.startPosition.row + 1);
  }
  const macroLines = new Set(root.descendantsOfType('preproc_function_def').map((m) => m.startPosition.row + 1));
  const defs: CDef[] = outline.elements.filter((e) => e.kind === 'function').map((e) => {
    const name = e.name.replace(/#\d+$/, '');
    return macroLines.has(e.startLine)
      ? { name, kind: 'macro' as const, isStatic: true, line: e.startLine }
      : { name, kind: 'function' as const, isStatic: privateLines.has(e.startLine), line: e.startLine };
  });
  const decls = new Set<string>();
  for (const decl of root.descendantsOfType('declaration')) {
    if (hasSpecifier(decl, 'storage_class_specifier', 'static') || insideBody(decl)) continue;
    for (const d of decl.childrenForFieldName('declarator')) {
      const name = prototypeName(d);
      if (name) decls.add(name);
    }
  }
  return { lang: 'c', defs, decls: [...decls].sort() };
}

/** What the answers need from the language: its parse and outline, the tree release, the debug log and the result makers. */
export interface CNamesReader {
  parse(code: string, file: string): Tree;
  outline(tree: Tree, file: string, code: string): FileOutline;
  release(tree: Tree): void;
  log(event: string, data: object): void;
  internal(target: string): ResolveResult;
  external(pkg: string): ResolveResult;
  unresolved(reason: string): ResolveResult;
}

/**
 * The include resolver `base` that also answers `fn f` (the rules above) from the unit of the asking file. A file is parsed only
 * when `factsOf` has no C facts of it (the scan's scanCDefs of its own parse, kept in the parse cache: a header read by C++ in a
 * mixed project has none), once per resolver.
 */
export function withCFunctionNames(
  base: (fromFile: string, spec: string) => ResolveResult,
  repoRoot: string,
  sourceFiles: string[],
  reader: CNamesReader,
  factsOf?: (file: string) => unknown
): (fromFile: string, spec: string) => ResolveResult {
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

  const facts = new Map<string, CFacts>();
  const factsFor = (file: string): CFacts => {
    let f = facts.get(file);
    if (f) return f;
    const given = factsOf?.(file);
    if (isCFacts(given)) f = given;
    else {
      const code = textOf(file);
      const tree = reader.parse(code, file);
      try { f = scanCDefs(tree, reader.outline(tree, file, code)); } finally { reader.release(tree); }
    }
    facts.set(file, f);
    return f;
  };

  /** Every definition of the repo by name, once: the files that define it (any linkage) and the ones that do not hide it. */
  let index: Map<string, { all: string[]; external: string[] }> | null = null;
  const definitionsOf = (name: string): { all: string[]; external: string[] } => {
    if (!index) {
      index = new Map();
      for (const file of [...sourceFiles].filter((f) => C_FILE.test(f)).sort()) {
        for (const d of factsFor(file).defs) {
          const entry = index.get(d.name) ?? { all: [], external: [] };
          if (!entry.all.includes(file)) entry.all.push(file);
          if (d.kind === 'function' && !d.isStatic && !entry.external.includes(file)) entry.external.push(file);
          index.set(d.name, entry);
        }
      }
    }
    return index.get(name) ?? { all: [], external: [] };
  };

  function answer(fromFile: string, name: string): ResolveResult {
    const closure = closureOf(fromFile);
    // 1. a definition in the unit wins, static ones included
    const defining = [fromFile, ...closure].filter((f) => factsFor(f).defs.some((d) => d.name === name));
    if (defining.includes(fromFile)) return reader.internal(fromFile);
    if (defining.length === 1) return reader.internal(defining[0]);
    if (defining.length > 1) return reader.unresolved('ambiguous function');
    // 2. declared in the unit: the definition files are the ones that include a declaring file
    const declaring = closure.filter((f) => factsFor(f).decls.includes(name));
    if (declaring.length > 0) {
      const linked = definitionsOf(name).external.filter((f) => f !== fromFile && declaring.some((h) => closureOf(f).includes(h)));
      if (linked.length === 1) return reader.internal(linked[0]);
      if (linked.length > 1) return reader.unresolved('ambiguous function');
    }
    // 3. the C library, when no file of the repo defines the name
    if (C_LIBRARY.has(name) && definitionsOf(name).all.length === 0) return reader.external('c');
    return reader.unresolved('function not found');
  }

  return (fromFile: string, spec: string): ResolveResult => {
    const m = FN_SPEC.exec(spec);
    if (!m) return base(fromFile, spec);
    const result = answer(fromFile, m[1]);
    reader.log(result.status, { from: fromFile, spec, ...(result.target && { target: result.target }), ...(result.reason && { reason: result.reason }) });
    return result;
  };
}
