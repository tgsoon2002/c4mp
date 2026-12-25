import type * as WebTreeSitter from 'web-tree-sitter';
import type { Tree, SyntaxNode } from '../syntax';
import type {
  CodeElement, ElementKind, FileCalls, FileOutline, ImportBinding, ImportKind, ImportUse, InstanceBinding, NameRef, NestedElement, RawCall, RawImport,
  ResolveResult, StubKind,
} from '../types';
import { log } from '../log';
import { MODULE_CALLER } from '../constants';
import { normalizeLoneCr } from '../util/text';

// The one tree-sitter loader, used by every handler (TypeScript and TSX through typescript/language.ts):
// parsing, line count and element building. b800 (Phase 39 D1): the runtime is web-tree-sitter (WebAssembly), started
// once per process by the async `initWasmRuntime` (webTreeSitter.ts; `ensureLanguagesReady` in languages/builtin.ts),
// which calls `installTreeSitter` here; after that every parse is synchronous. Grammars are loaded on first use
// (`loadGrammar`, a GrammarHandle). Jest re-evaluates modules per test file, so the runtime, its parsers and the
// loaded grammars are kept once per process on the core `util` module, in the single `__c4pmTreeSitter` slot owned
// by this module. Nothing here loads the runtime: a parse before the start throws, naming the fix.

/** The web-tree-sitter module (its `Parser` and `Language` classes), after `Parser.init()`. */
export type TreeSitterRuntime = Pick<typeof WebTreeSitter, 'Parser' | 'Language'>;

interface TreeSitterShared {
  runtime: TreeSitterRuntime;
  /** web-tree-sitter's package version ('unknown' when it cannot be read). */
  version: string;
  /** One parser per grammar id, made on its first parse. */
  parsers: Record<string, WebTreeSitter.Parser>;
  /** Grammars loaded once per process, by a key the loader chooses (webTreeSitter.ts: the wasm file path). */
  grammars: Record<string, WebTreeSitter.Language>;
  /** The runtime's WebAssembly memory, when the starter passed its own (wasmHeapBytes). */
  memory?: WebAssembly.Memory;
}
const processShared = require('util') as { __c4pmTreeSitter?: TreeSitterShared };

const NOT_STARTED = 'the tree-sitter runtime is not started: await prepareLanguages() (src/languages/packs/loader.ts) before the first parse';

function treeSitter(): TreeSitterShared {
  const shared = processShared.__c4pmTreeSitter;
  if (!shared) throw new Error(NOT_STARTED);
  return shared;
}

/** b800: fills the shared slot with a started runtime (webTreeSitter.ts). A second call keeps the first runtime. */
export function installTreeSitter(runtime: TreeSitterRuntime, version: string, memory?: WebAssembly.Memory): void {
  processShared.__c4pmTreeSitter ??= { runtime, version, parsers: {}, grammars: {}, ...(memory && { memory }) };
}

/**
 * Bytes of the runtime's WebAssembly heap (trees, parsers, grammar data), or null when unknown (not started, or
 * started without an own memory). A wasm heap grows and never shrinks: this is the peak so far.
 */
export function wasmHeapBytes(): number | null {
  return processShared.__c4pmTreeSitter?.memory?.buffer.byteLength ?? null;
}

/** True once the runtime is in the shared slot. */
export function treeSitterReady(): boolean {
  return processShared.__c4pmTreeSitter !== undefined;
}

/** Checks the runtime is started (throws when not) and returns its version: `c4pm languages` reports it. */
export function loadTreeSitter(): string {
  return treeSitter().version;
}

/** The started runtime (throws when not started). */
export function treeSitterRuntime(): TreeSitterRuntime {
  return treeSitter().runtime;
}

/** The grammar cache of the shared slot: a loader stores each loaded grammar here once per process. */
export function loadedGrammars(): Record<string, WebTreeSitter.Language> {
  return treeSitter().grammars;
}

/**
 * b800: frees a tree's WebAssembly memory. Call it after the last use of a tree and of every node read from it (a
 * node of a released tree must not be read again). Trees never released are freed when garbage collected
 * (web-tree-sitter 0.27's FinalizationRegistry), only later, so peak memory is higher. A second call for the same tree
 * does nothing.
 */
export function releaseTree(tree: Tree | null | undefined): void {
  if (!tree || released.has(tree)) return;   // a second delete() would free the memory twice
  released.add(tree);
  tree.delete();
}
const released = new WeakSet<Tree>();

/**
 * Parse code with the grammar stored under `id`; `loadGrammar` (a GrammarHandle: returns the loaded grammar) runs
 * once per id and process. `file` is only for the log line. A lone `\r` line end is parsed as `\n` (b742:
 * tree-sitter counts rows on `\n` only); same length, so node offsets still index `code`.
 * b1101: C# also turns each NUL into a space before parsing (one character for one, so those offsets stay).
 */
export function parseWithGrammar(id: string, loadGrammar: () => unknown, source: string, file?: string): Tree {
  // b1101: tree-sitter-c-sharp's comment token stops at a NUL, and that error then reads the rest of
  // the file as statements, so every element is lost. A space is one character for one (UTF-16 offsets
  // stay). Only this parse input changes; the source c4mp shows still has the NUL.
  let code = normalizeLoneCr(source);
  if (id === 'csharp' && code.includes('\0')) code = code.replace(/\0/g, ' ');
  const shared = treeSitter();
  let parser = shared.parsers[id];
  if (!parser) {
    const created = new shared.runtime.Parser();
    created.setLanguage(loadGrammar() as WebTreeSitter.Language);
    parser = shared.parsers[id] = created;
  }
  const tree = parser.parse(code);
  if (!tree) throw new Error(`${id}: the parser returned no tree${file ? ` for ${file}` : ''}`);
  log(id, 'parse', { ...(file && { file }), chars: code.length, hasError: tree.rootNode.hasError });
  return tree;
}

/**
 * The number of parse errors in a tree: nodes of type ERROR plus the MISSING nodes the parser inserted.
 * Subtrees without an error are skipped. Used by `defineLanguage`'s `retryMacros` (keeps the parse with fewer
 * errors) and by the edit engine (Phase 32 ED-1, D6: an edit is refused when this count goes up).
 */
export function parseErrorCount(tree: Tree): number {
  if (!tree.rootNode.hasError) return 0;
  const cursor = tree.walk();
  let count = 0;
  for (;;) {
    if (cursor.nodeType === 'ERROR' || cursor.nodeIsMissing) count++;
    // hasError covers the node and its descendants: descend only where an error is.
    if (cursor.currentNode.hasError && cursor.gotoFirstChild()) continue;
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) return count;
    }
  }
}

/** Resolver for outline-only handlers: they report no imports, so it is never asked. */
export const noResolver = (): ResolveResult => ({ status: 'unresolved' });

/** Number of lines in a file (a trailing newline does not add a line; empty file is 0; a lone `\r` ends a line, b742). */
export function countLines(source: string): number {
  const code = normalizeLoneCr(source);
  return code === '' ? 0 : code.split('\n').length - (code.endsWith('\n') ? 1 : 0);
}

/** Sort by startLine, then by name (the order every handler returns). */
export function sortElements(elements: CodeElement[]): void {
  elements.sort((a, b) => a.startLine !== b.startLine ? a.startLine - b.startLine : a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

/** b782: how a language finds the functions declared inside a function body (createOutlineBuilder's finish). */
export interface NestedRules {
  /** Node types that open a function body (TypeScript FUNCTION_NODES; Python function_definition, lambda). */
  scopes: string[];
  /** Node types never walked into (class declarations: their methods are not the enclosing function's). */
  skip: string[];
  /** The function name a node declares inside a body (`function f`, `const f = () => ...`, Python `def f`), else null. */
  nameOf(node: SyntaxNode): string | null;
  /** Stub kind of such a declaration (default: none). */
  stub?(node: SyntaxNode): StubKind | null;
}

/** b782: `name`, or `name#s` with the smallest s >= 2 not in `taken`; does not add to `taken`. */
function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  let s = 2;
  while (taken.has(`${name}#${s}`)) s++;
  return `${name}#${s}`;
}

/**
 * b782: the functions declared inside the bodies of the outline functions and methods, named `parent.name`, unique in the
 * file (a clash with an element name or an earlier nested name gets `#2`, `#3`). Only names met after entering a scope
 * node count: an element's own function node is not nested.
 */
function collectNested(elements: CodeElement[], nodes: Map<CodeElement, SyntaxNode>, rules: NestedRules, logTag: string, file: string): NestedElement[] {
  const scopes = new Set(rules.scopes);
  const skip = new Set(rules.skip);
  const taken = new Set(elements.map((e) => e.name));
  const out: NestedElement[] = [];
  const walk = (node: SyntaxNode, inside: boolean, parent: string, outer: string): void => {
    for (const child of node.namedChildren) {
      if (skip.has(child.type)) continue;
      const own = inside ? rules.nameOf(child) : null;
      if (own) {
        const name = uniqueName(`${parent}.${own}`, taken);
        taken.add(name);
        const startLine = child.startPosition.row + 1;
        const endLine = child.endPosition.row + 1;
        const stub = rules.stub?.(child) ?? null;
        out.push({ name, kind: 'function', startLine, endLine, lineCount: endLine - startLine + 1, ...(stub && { stub }), parent, outer });
        log(logTag, 'nested', { file, name, start: startLine, end: endLine, ...(stub && { stub }) });
        walk(child, scopes.has(child.type), name, outer);
        continue;
      }
      walk(child, inside || scopes.has(child.type), parent, outer);
    }
  };
  for (const e of elements) {
    const node = nodes.get(e);
    if (!node || (e.kind !== 'function' && e.kind !== 'method')) continue;
    walk(node, scopes.has(node.type), e.name, e.name);
  }
  sortElements(out);
  return out;
}

/**
 * Make element names unique in one (sorted) file: a later repeat of a name gets `#2`, `#3`, ... (the
 * convention of compare/diff.ts), because `file#name` is the element id downstream. Covers overloads,
 * the same method in two impl blocks and the same name in two modules or namespaces.
 */
function suffixDuplicateNames(elements: CodeElement[], logTag: string, file: string): void {
  const taken = new Set<string>();
  for (const e of elements) {
    const renamed = uniqueName(e.name, taken);
    if (renamed !== e.name) {
      log(logTag, 'rename', { file, name: e.name, to: renamed, line: e.startLine, reason: 'name already used in this file' });
      e.name = renamed;
    }
    taken.add(e.name);
  }
}

/** b681: unique value names, seeded with the element and nested names already taken: a clash gets `#2`, `#3` (uniqueName). */
function nameValues(values: CodeElement[], taken: Set<string>, logTag: string, file: string): void {
  for (const v of values) {
    const renamed = uniqueName(v.name, taken);
    if (renamed !== v.name) {
      log(logTag, 'rename', { file, name: v.name, to: renamed, line: v.startLine, reason: 'name already used in this file' });
      v.name = renamed;
    }
    taken.add(v.name);
  }
}

/**
 * Collects elements for one file, the one place every handler builds CodeElements and counts lines;
 * `finish` returns the sorted FileOutline with unique names (later repeats get `#2`, `#3`).
 * A name is stored on one line: each whitespace run becomes one space (a C++ template specialization
 * written over several lines, `fmt<\n  S, Char>` -> `fmt< S, Char>`), before repeats are suffixed.
 * `elements` is the list so far, in add order, for a handler rule that drops some before `finish`
 * (TypeScript type names). With `nested` rules, `finish` also lists the functions declared inside function bodies (b782).
 */
export function createOutlineBuilder(logTag: string, tree: Tree, file: string, code: string) {
  const elements: CodeElement[] = [];
  const values: CodeElement[] = [];
  const nodes = new Map<CodeElement, SyntaxNode>();
  const builder = {
    elements,
    /** Add an element by its 1-based inclusive line range. */
    addLines(rawName: string, kind: ElementKind, startLine: number, endLine: number, stub?: StubKind | null): void {
      const name = rawName.replace(/\s+/g, ' ');
      const elem: CodeElement = { name, kind, startLine, endLine, lineCount: endLine - startLine + 1 };
      if (stub) elem.stub = stub;
      elements.push(elem);
      log(logTag, 'element', { file, name, kind, start: startLine, end: endLine, ...(stub && { stub }) });
    },
    /** Add an element spanning a node's lines. */
    add(name: string, kind: ElementKind, node: SyntaxNode, stub?: StubKind | null): void {
      builder.addLines(name, kind, node.startPosition.row + 1, node.endPosition.row + 1, stub);
      nodes.set(elements[elements.length - 1], node);
    },
    /** b681: add a top-level value spanning a node's lines to the side list (never to `elements`). */
    addValue(name: string, node: SyntaxNode): void {
      const clean = name.replace(/\s+/g, ' ');
      const start = node.startPosition.row + 1;
      const end = node.endPosition.row + 1;
      values.push({ name: clean, kind: 'value', startLine: start, endLine: end, lineCount: end - start + 1 });
      log(logTag, 'value', { file, name: clean, start, end });
    },
    finish(nested?: NestedRules): FileOutline {
      sortElements(elements);
      suffixDuplicateNames(elements, logTag, file);
      const inner = nested ? collectNested(elements, nodes, nested, logTag, file) : [];
      sortElements(values);
      nameValues(values, new Set([...elements, ...inner].map((e) => e.name)), logTag, file);
      log(logTag, 'result', { file, elements: elements.length, nested: inner.length, values: values.length });
      return {
        file, lineCount: countLines(code), parseError: tree.rootNode.hasError, elements,
        ...(inner.length > 0 && { nested: inner }),
        ...(values.length > 0 && { values }),
      };
    },
  };
  return builder;
}

/**
 * b782/b787: the elements of `outline` named exactly `name`, else its nested functions of that name (duplicates kept).
 * A nested name never repeats an element name (collectNested), so one list at most has hits. The one exact-name
 * lookup of show, resolve-link, check and edit. b1188: neither has it -> the elements whose `alias` (old name) it is, so
 * a plan link to a Rust `file#it_works` finds `tests.it_works`.
 */
export function elementsNamed(outline: Pick<FileOutline, 'elements' | 'nested'>, name: string): CodeElement[] {
  const hits = outline.elements.filter((e) => e.name === name);
  if (hits.length > 0) return hits;
  const nested = (outline.nested ?? []).filter((e) => e.name === name);
  return nested.length > 0 ? nested : outline.elements.filter((e) => e.alias === name);
}

/** b681: top-level values with this exact name (side list; elementsNamed never returns them). */
export function valuesNamed(outline: Pick<FileOutline, 'values'>, name: string): CodeElement[] {
  return (outline.values ?? []).filter((e) => e.name === name);
}

/** One import a rule found: `kind` defaults to 'import', `line` to the first line of the matched node. */
export interface ImportHit {
  spec: string;
  kind?: ImportKind;
  line?: number;
}

/**
 * How one node type gives imports. `hits` returns the node's imports, or null when the node is not an
 * import after all (it is then walked like any other node). After a match the walk does not enter the
 * node, unless `descend` is set.
 */
export interface ImportRule {
  hits(node: SyntaxNode): ImportHit[] | null;
  descend?: boolean;
}

/**
 * The imports of one file: walks the tree, applies the rule of each node type, drops empty specs and
 * repeats (same spec, kind and line), sorts by line then spec, and logs under `logTag`. The language
 * gives only its node-type rules.
 */
export function collectImports(tree: Tree, rules: Record<string, ImportRule>, logTag: string): RawImport[] {
  const found = new Map<string, RawImport>();
  function visit(node: SyntaxNode): void {
    const rule = rules[node.type];
    const hits = rule?.hits(node);
    if (rule && hits) {
      const nodeLine = node.startPosition.row + 1;
      for (const hit of hits) {
        if (!hit.spec) continue;
        const imp: RawImport = { spec: hit.spec, kind: hit.kind ?? 'import', line: hit.line ?? nodeLine };
        const key = `${imp.spec}|${imp.kind}|${imp.line}`;
        if (found.has(key)) continue;
        found.set(key, imp);
        log(logTag, 'record', imp);
      }
      if (!rule.descend) return;
    }
    for (const child of node.namedChildren) visit(child);
  }
  visit(tree.rootNode);
  const result = Array.from(found.values()).sort((a, b) =>
    a.line !== b.line ? a.line - b.line : a.spec < b.spec ? -1 : a.spec > b.spec ? 1 : 0);
  log(logTag, 'result', { count: result.length });
  return result;
}

// -- Calls kit (b592): the owner sweep, the value-use walk and the calls collector every calls reader shares.

/** b682: 1-based line and column of a node's start; the column counts UTF-16 code units (an index into the JS line). */
export function nodePosition(n: SyntaxNode): { line: number; column: number } {
  return { line: n.startPosition.row + 1, column: n.startPosition.column + 1 };
}

/**
 * The owners of a file's calls by line: the outline's functions, methods and test cases open at a line, outermost first,
 * so the last one is the nearest named owner (none open: MODULE_CALLER). Lines must be asked in ascending order (a walk
 * in document order); the stack returned is the sweep's own array, read it before the next `at`.
 */
export function createOwnerSweep(outline: FileOutline): { at(line: number): CodeElement[] } {
  const owners = outline.elements
    .filter((e) => e.kind === 'function' || e.kind === 'method' || e.kind === 'test')
    .sort((a, b) => a.startLine - b.startLine);   // outline order is already this; the sweep needs it
  let next = 0;
  const open: CodeElement[] = [];
  return {
    at(line: number): CodeElement[] {
      while (open.length > 0 && open[open.length - 1].endLine < line) open.pop();
      while (next < owners.length && owners[next].startLine <= line) {
        while (open.length > 0 && open[open.length - 1].endLine < owners[next].startLine) open.pop();
        open.push(owners[next]);
        next++;
      }
      while (open.length > 0 && open[open.length - 1].endLine < line) open.pop();
      return open;
    },
  };
}

/** How a language reads value uses of names (collectNameUses). */
export interface UseRules {
  /** Node types of a name. */
  identifiers: string[];
  /** Byte ranges where a name of `names` is a local one (declared again in an inner scope), by name. */
  shadowed(root: SyntaxNode, names: Set<string>): Map<string, [number, number][]>;
  /** True when the name node declares or binds the name, or is no value by its place (a keyword argument's name). */
  declares(id: SyntaxNode): boolean;
  /** Ancestor node types under which a name is never a value use (type positions, import statements). */
  notValue: ReadonlySet<string>;
  /** The member access that extends `chain` by one name (`ns.a` -> `ns.a.b`), else null. */
  extend(chain: SyntaxNode): SyntaxNode | null;
  /** The chain written like RawCall.callee (`ns.a.b`); null: the name's own text. */
  chainName(chain: SyntaxNode): string | null;
  /** True when `chain` is the callee of a call: a call site (RawCall), not a use. */
  isCallee(chain: SyntaxNode): boolean;
}

/**
 * Value uses of the given names outside callee position (`expect(fn)`, `{ fn }`, `ns.member` passed on), each written as
 * the longest member chain the name heads, at the name's position. A callee is a call site, not a use; declarations,
 * bindings and the language's non-value places are never uses; a name declared again in an inner scope is the local one
 * there. Shared by the TypeScript reader (imported and own names) and every calls collector (b592). `ids` (b1297): the
 * nodes of `rules.identifiers` in file order, from a caller that has them already.
 */
export function collectNameUses(root: SyntaxNode, names: Set<string>, rules: UseRules, ids?: SyntaxNode[]): ImportUse[] {
  if (names.size === 0) return [];
  const shadowed = rules.shadowed(root, names);
  const out: ImportUse[] = [];
  for (const id of ids ?? root.descendantsOfType(rules.identifiers)) {
    if (!names.has(id.text)) continue;
    if ((shadowed.get(id.text) ?? []).some(([s, e]) => s <= id.startIndex && id.startIndex < e)) continue;
    if (rules.declares(id)) continue;
    let ctx: SyntaxNode | null = id.parent;
    while (ctx && !rules.notValue.has(ctx.type)) ctx = ctx.parent;
    if (ctx) continue;
    let chain = id;
    for (let p = rules.extend(chain); p; p = rules.extend(chain)) chain = p;
    if (rules.isCallee(chain)) continue;
    out.push({ name: rules.chainName(chain) ?? id.text, ...nodePosition(id) });
  }
  return out;
}

/** The spec of a builtin's binding: no import record has it, so the pipeline leaves the binding external. */
const BUILTIN_SPEC = '<builtin>';

/** A callee as a language reads it (CallRules.callee). */
export interface CalleeHit {
  /** The dotted name chain as written (`f`, `a.b`, `self.m`); null when the callee is not a name chain. */
  name: string | null;
  /** The called name's node, the chain's last name (RawCall.at); null with a null name. */
  nameNode: SyntaxNode | null;
  /** The chain's first name node (`self` in `self.m`), asked by the receiver rule; null with a null name. */
  head: SyntaxNode | null;
}

/** How a language gives its calls (createCallsCollector). */
export interface CallRules {
  /** Node types of a call. */
  calls: string[];
  callee(call: SyntaxNode): CalleeHit;
  /** b593: false when a node of a `calls` type is no call after all (Rust: a `token_tree` that is not the arguments of a
   *  call written inside a std macro). Default: every node of a `calls` type is a call. */
  accept?(node: SyntaxNode): boolean;
  /** True when name node `head` is the own receiver of the method it sits in (Python `self`, `cls`): written `this`. */
  receiver(head: SyntaxNode): boolean;
  /** Node types that may bind a variable to a new instance (`x = C(...)`). */
  instanceNodes: string[];
  /** The instance a node binds, else null. */
  instance(node: SyntaxNode): InstanceBinding | null;
  /** The names the file's import statements bind, specs written exactly as the language's imports write them. */
  bindings(root: SyntaxNode): ImportBinding[];
  /** Builtin names: a called one that no import binds and the file does not define gets an external binding. */
  builtins: ReadonlySet<string>;
  /** Value uses of `names` (collectNameUses with the language's UseRules). */
  uses(root: SyntaxNode, names: Set<string>): ImportUse[];
  /** b1297: FileCalls.nameRefs; left out by a language that does not record them. */
  nameRefs?(root: SyntaxNode, outline: FileOutline, bindings: ImportBinding[]): NameRef[];
}

/** b1297: the file's own top-level values, classes and types (FileCalls.nameRefs): no members, no functions (their uses
 *  are `calls` and `ownUses`), the plain name of a repeated one (`X#2`). */
export function ownRefNames(outline: FileOutline): Set<string> {
  const named = outline.elements.filter((e) => e.kind === 'class' || e.kind === 'type');
  return new Set([...named, ...(outline.values ?? [])].map((e) => e.name.replace(/#\d+$/, '')).filter((n) => !n.includes('.')));
}

/**
 * The calls of one file for the call graph (b592), from the language's rules: one RawCall per call node, owned by the
 * nearest enclosing function, method or test case of the outline (createOwnerSweep), else MODULE_CALLER; a chain headed
 * by the method's own receiver is written `this.x`. Also the import bindings plus an external binding per called
 * builtin, the instances (`x = C(...)`; null on conflict: a name two classes claim is left out), and the value uses of
 * the imported names (`uses`) and of the file's own top-level functions and classes (`ownUses`), each set when there
 * are some. The judge (callGraph/callResolve.ts) reads the result like the TypeScript reader's.
 */
export function createCallsCollector(tree: Tree, outline: FileOutline, rules: CallRules, logTag: string): FileCalls {
  const root = tree.rootNode;
  const sweep = createOwnerSweep(outline);
  const callTypes = new Set(rules.calls);
  const calls: RawCall[] = [];
  const seenClass = new Map<string, string | null>();   // variable -> class; null when two classes claim the name
  for (const n of root.descendantsOfType([...rules.calls, ...rules.instanceNodes])) {
    if (!callTypes.has(n.type)) {
      const inst = rules.instance(n);
      if (inst) {
        const prev = seenClass.get(inst.name);
        seenClass.set(inst.name, prev === undefined || prev === inst.className ? inst.className : null);
      }
      continue;
    }
    if (rules.accept && !rules.accept(n)) continue;
    const { name, nameNode, head } = rules.callee(n);
    const line = n.startPosition.row + 1;
    const open = sweep.at(line);
    const callee = name !== null && head && name.length > head.text.length && rules.receiver(head) ? `this${name.slice(head.text.length)}` : name;
    calls.push({ caller: open.length > 0 ? open[open.length - 1].name : MODULE_CALLER, line, callee, ...(nameNode && { at: nodePosition(nameNode) }) });
  }

  const instances: InstanceBinding[] = [];
  for (const [name, className] of seenClass) if (className !== null) instances.push({ name, className });
  const bindings = rules.bindings(root);
  // b1188: a fn named by its inline mod (Rust `tests.helper`) is used by its plain name, its old name (`alias`)
  const ownNames = outline.elements.filter((e) => e.kind === 'function' || e.kind === 'class')
    .map((e) => (e.name.includes('.') && e.alias ? e.alias.replace(/#\d+$/, '') : e.name)).filter((n) => !n.includes('.'));
  const uses = rules.uses(root, new Set(bindings.map((b) => b.local)));
  const ownUses = rules.uses(root, new Set(ownNames));
  const nameRefs = rules.nameRefs?.(root, outline, bindings);   // before the builtin bindings are added
  const taken = new Set([...bindings.map((b) => b.local), ...ownNames]);
  for (const c of calls) {
    const headName = c.callee === null ? null : c.callee.split('.')[0];
    if (headName === null || taken.has(headName) || !rules.builtins.has(headName)) continue;
    taken.add(headName);
    bindings.push({ local: headName, imported: headName, spec: BUILTIN_SPEC, external: true });
  }
  log(logTag, 'calls', { file: outline.file, calls: calls.length, bindings: bindings.length, instances: instances.length, uses: uses.length, ownUses: ownUses.length });
  return {
    file: outline.file, bindings, instances, calls,
    ...(uses.length > 0 && { uses }),
    ...(ownUses.length > 0 && { ownUses }),
    ...(nameRefs !== undefined && { nameRefs }),   // b1297: [] = none; omit only when the language has no nameRefs()
  };
}
