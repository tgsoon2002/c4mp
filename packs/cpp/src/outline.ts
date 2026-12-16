import type { FileOutline, PackHost, SyntaxNode, Tree } from './kit';

// Kind mapping, same as TypeScript/Python: class and struct are 'class'; enum is 'type' (like a TS enum).
// A function defined inside a class body, or written `Foo::bar` outside it, is a 'method' named
// `Foo.bar` (`::` becomes `.`). Any other function is a 'function'. Namespaces add no element and
// no name prefix. A nested class or struct (member template classes too) is listed under its plain name
// with its own methods, as in C# and Swift. Only definitions with a body are listed (declarations and
// forward declarations are not).
const CLASS_NODES = new Set(['class_specifier', 'struct_specifier']);
// Nodes that only hold more declarations: namespace bodies, templates, extern "C", #ifdef guards. An ERROR node too
// (b1172): a parse error in a large header (nlohmann/json.hpp) wraps the whole `#ifndef` guard in one ERROR, whose
// children are still whole classes and functions. And a labeled_statement: a member class after `private:` once a
// parse error closed the class early (json_pointer.hpp).
const PREPROC_CONTAINERS = ['preproc_ifdef', 'preproc_if', 'preproc_else', 'preproc_elif', 'preproc_elifdef'];
const CONTAINERS = new Set([
  'translation_unit', 'declaration_list', 'namespace_definition', 'template_declaration',
  'linkage_specification', 'ERROR', 'labeled_statement', ...PREPROC_CONTAINERS,
]);
const WRAPPING_DECLARATORS = new Set(['pointer_declarator', 'reference_declarator']);
// gtest bodies `TEST(suite, name) { ... }` parse as a function without return type named TEST. Such a body
// is named by its macro call, `TEST(suite, name)`, so each test keeps its own name instead of TEST#N.
export const TEST_MACROS = new Set(['TEST', 'TEST_F', 'TEST_P', 'TYPED_TEST', 'TYPED_TEST_P']);

// Between a class name and its `{` inside an ERROR node (b1172): `: public base`, `final`, attributes, comments.
const CLASS_HEAD_PARTS = new Set(['base_class_clause', 'virtual_specifier', 'attribute_specifier', 'attribute_declaration', 'comment']);

/** b1172: index of the `{` of a class head `class|struct Name [: bases] {` starting at kids[i] of an ERROR node, else -1. */
function classHeadOpen(kids: SyntaxNode[], i: number): number {
  if ((kids[i].type !== 'class' && kids[i].type !== 'struct') || kids[i + 1]?.type !== 'type_identifier') return -1;
  if (kids[i - 1]?.type === 'enum' || kids[i - 1]?.text === 'enum') return -1;   // `enum class E {` (`enum` an identifier in an ERROR)
  let j = i + 2;
  while (j < kids.length && CLASS_HEAD_PARTS.has(kids[j].type)) j++;
  return kids[j]?.type === '{' ? j : -1;
}

/**
 * b1172: after a parse error, `namespace detail { ... }` can come out as a function named `detail` of type `namespace`
 * (fmt ranges.h, json.hpp `namespace std`): its body holds the namespace's declarations.
 */
function isNamespaceInError(node: SyntaxNode): boolean {
  if (node.type !== 'function_definition' || node.childForFieldName('body')?.type !== 'compound_statement') return false;
  // `MACRO namespace {`: an anonymous namespace after a macro the retry left (the declarator is `namespace`).
  return node.childForFieldName('type')?.text === 'namespace' || node.childForFieldName('declarator')?.text === 'namespace';
}

/** Name of a function_definition: function_declarator -> declarator (identifier, field_identifier, qualified_identifier, ...). */
function functionName(fn: SyntaxNode): string | null {
  let d = fn.childForFieldName('declarator');
  // `T* f()`, `T& f()`. b1193: the grammar gives reference_declarator no `declarator` field: its inner declarator is its last
  // named child (pointer_declarator has the field).
  while (d && WRAPPING_DECLARATORS.has(d.type)) {
    const kids: SyntaxNode[] = d.namedChildren;
    d = d.childForFieldName('declarator') ?? (d.type === 'reference_declarator' ? kids[kids.length - 1] ?? null : null);
  }
  if (!d || d.type !== 'function_declarator') return null;
  const name = d.childForFieldName('declarator')?.text;
  if (name && TEST_MACROS.has(name) && !fn.childForFieldName('type')) {
    const args = d.childForFieldName('parameters')?.namedChildren.map((p) => p.text) ?? [];   // whitespace: outline builder
    return `${name}(${args.join(', ')})`;
  }
  return name ? name.replace(/\s*::\s*/g, '.') : null;
}

function extractCppOutline(host: PackHost, tree: Tree, file: string, code: string): FileOutline {
  const out = host.createOutlineBuilder('cpp-outline', tree, file, code);
  const lines = code.split('\n');

  /** `from`: the first node of a method whose class the parser closed early (b1172), else the whole function. */
  function addFunction(node: SyntaxNode, className?: string, from?: SyntaxNode): void {
    const name = functionName(node);
    if (!name) return;
    const [full, kind] = className ? [`${className}.${name}`, 'method' as const] : [name, name.includes('.') ? 'method' as const : 'function' as const];
    if (from) out.addLines(full, kind, from.startPosition.row + 1, node.endPosition.row + 1);
    else out.add(full, kind, node);
  }

  /**
   * A class or struct with a name and a body, then its members; a nested one too, under its plain name (b575).
   * `endNode`: where the class really ends when a parse error closed its body early (b1172). Returns the class name.
   */
  function addClass(node: SyntaxNode, endNode?: SyntaxNode): string | null {
    const name = node.childForFieldName('name')?.text;
    const body = node.childForFieldName('body');
    if (!name || !body) return null;
    if (endNode) out.addLines(name, 'class', node.startPosition.row + 1, endNode.endPosition.row + 1);
    else out.add(name, 'class', node);
    visitNodes(body.namedChildren, name);
    return name;
  }

  /**
   * b1172: a class body closed early by a parse error. A type cannot be defined in a C++ return type, so a function
   * whose type holds a class with a body that has an error (`class C { ... } auto operator=(...) {...}`,
   * `placeholder_type_specifier`) is the parser's recovery: the class, up to the end of the function, and the function
   * as its method, from the node after the class. Without an error (C: `struct S {...} make(void) {...}`) both are
   * listed as written.
   */
  function addFunctionWithClassInType(fn: SyntaxNode, className?: string): void {
    const type = fn.childForFieldName('type');
    const holder = type?.type === 'placeholder_type_specifier' ? type : null;
    const cls = type && (CLASS_NODES.has(type.type) ? type : holder?.namedChildren.find((c) => CLASS_NODES.has(c.type)));
    if (cls && !cls.hasError) addClass(cls);
    const recovered = cls?.hasError && cls.childForFieldName('body') ? addClass(cls, fn) : null;
    if (!recovered) return addFunction(fn, className);
    const after = holder?.namedChildren.find((c) => c.startIndex >= cls!.endIndex && c.type !== 'comment');
    addFunction(fn, recovered, after ?? fn.childForFieldName('declarator') ?? fn);
  }

  /**
   * b1172: an ERROR node can hold a class head and its members as loose children (`template <...> class C : base {`,
   * the members, the `}`): the class from `class`/`struct` to its end (classEnd), its members as members, every other
   * child walked as usual.
   */
  function visitError(node: SyntaxNode, className?: string): void {
    const kids = node.children;
    let loose: SyntaxNode[] = [];
    for (let i = 0; i < kids.length; i++) {
      const open = classHeadOpen(kids, i);
      if (open < 0) { loose.push(kids[i]); continue; }
      visitNodes(loose.filter((k) => k.isNamed), className);
      loose = [];
      const end = classEnd(kids, i, open);
      const [inside, after] = end.split ? splitAtRow(end.split, end.row) : [[], []];
      out.addLines(kids[i + 1].text, 'class', kids[i].startPosition.row + 1, end.row + 1);
      visitNodes([...kids.slice(open + 1, end.members).filter((k) => k.isNamed), ...inside], kids[i + 1].text);
      visitNodes(after, className);
      i = end.next - 1;
    }
    visitNodes(loose.filter((k) => k.isNamed), className);
  }

  /**
   * visitError: where the class whose head is kids[head..open] ends. The `}` closing a one-line body; else the first
   * later line that is the head's indentation then `}` (braces inside an ERROR do not always pair up: json.hpp);
   * else the matching `}`; else the last child. `members`: the first kid after the members; `next`: the first kid
   * after the class; `row`: its last row (0-based); `split`: a container kid (`#if`, ERROR) running past that row
   * (json.hpp: an `#if` in the class paired with the include guard's `#endif`), its part up to the row still members.
   */
  function classEnd(kids: SyntaxNode[], head: number, open: number): { members: number; next: number; row: number; split?: SyntaxNode } {
    const atBrace = (x: number) => ({ members: x, next: x + 1, row: kids[x].endPosition.row });
    let depth = 1;
    let brace = open + 1;
    for (; brace < kids.length; brace++) {
      if (kids[brace].type === '{') depth++;
      else if (kids[brace].type === '}' && --depth === 0) break;
    }
    const openRow = kids[open].startPosition.row;
    if (brace < kids.length && kids[brace].startPosition.row === openRow) return atBrace(brace);
    const indent = /^[ \t]*/.exec(lines[kids[head].startPosition.row])![0];
    let row = openRow + 1;
    while (row < lines.length && !lines[row].startsWith(`${indent}}`)) row++;
    const at = row < lines.length ? kids.findIndex((k, x) => x > open && k.endPosition.row >= row) : -1;
    if (at >= 0 && kids[at].type === '}') return atBrace(at);
    if (at >= 0 && kids[at].startPosition.row < row && CONTAINERS.has(kids[at].type)) return { members: at, next: at + 1, row, split: kids[at] };
    if (at >= 0) return { members: at, next: at, row };
    if (brace < kids.length) return atBrace(brace);
    return { members: kids.length, next: kids.length, row: kids[kids.length - 1].endPosition.row };
  }

  /** classEnd's split: the named nodes of a container before `row` (0-based) and after it, through nested containers. */
  function splitAtRow(node: SyntaxNode, row: number): [SyntaxNode[], SyntaxNode[]] {
    const before: SyntaxNode[] = [];
    const after: SyntaxNode[] = [];
    for (const child of node.namedChildren) {
      if (child.endPosition.row < row) before.push(child);
      else if (child.startPosition.row > row) after.push(child);
      else if (CONTAINERS.has(child.type)) {
        const [b, a] = splitAtRow(child, row);
        before.push(...b);
        after.push(...a);
      } else (child.startPosition.row < row ? before : after).push(child);
    }
    return [before, after];
  }

  function visitNodes(nodes: SyntaxNode[], className?: string): void {
    for (const child of nodes) {
      if (isNamespaceInError(child)) {
        visitNodes(child.childForFieldName('body')!.namedChildren, className);
      } else if (child.type === 'function_definition') {
        addFunctionWithClassInType(child, className);
      } else if (CLASS_NODES.has(child.type)) {
        addClass(child);   // `template <...> struct T {}` (through template_declaration); nested classes (b575)
      } else if (child.type === 'declaration' || child.type === 'field_declaration') {   // `struct S { ... } s;`, `struct Inner {};`
        const type = child.childForFieldName('type');
        if (type && CLASS_NODES.has(type.type)) addClass(type);
      } else if (child.type === 'enum_specifier' && !className) {
        const name = child.childForFieldName('name')?.text;
        if (name && child.childForFieldName('body')) out.add(name, 'type', child);
      } else if (child.type === 'ERROR') {
        visitError(child, className);
      } else if (child.type === 'namespace_definition') {
        if (!className) visitNodes((child.childForFieldName('body') ?? child).namedChildren);
      } else if (CONTAINERS.has(child.type)) {   // templates, extern "C", #if blocks
        visitNodes(child.namedChildren, className);
      }
    }
  }

  visitNodes([tree.rootNode]);   // the root itself is an ERROR when an error spans the whole file (json.hpp)
  return out.finish();
}

/** The outline reader of the language. */
export function createOutline(host: PackHost): (tree: Tree, file: string, code: string) => FileOutline {
  return (tree, file, code) => extractCppOutline(host, tree, file, code);
}
