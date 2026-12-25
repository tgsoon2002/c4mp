import type { FileOutline, PackHost, SyntaxNode, Tree } from './kit';

// What a C file lists (questions Q4 A, Q5 A of the spec):
// - `function_definition` -> `function`, named by the identifier of the innermost `function_declarator` (through pointers,
//   parentheses and attributes: `int (*getfn(void))(int) {..}` is `getfn`). K&R definitions too.
// - `struct` / `union` / `enum` with a name and a body -> `type`, at top level or as the type of a declaration, a field or
//   a function; a nested one is listed flat under its plain name (b575). `typedef struct tag {..} alias;` and
//   `typedef struct {..} alias;` are one `type` named `alias` (the name the code uses); a struct without a typedef is
//   named by its tag.
// - a function-like macro `#define f(x) ..` -> `function`.
// - a top-level variable definition (`dictType setType = {..};`, `struct server server;`) -> `values` side list, never
//   an element. `extern` declarations, prototypes and every other declaration list nothing.
// Containers walked, adding no prefix: the translation unit, `#if` blocks, `extern "C" {}`, and an ERROR node (its
// children are still whole definitions).
const TYPE_NODES = new Set(['struct_specifier', 'union_specifier', 'enum_specifier']);
const PREPROC_CONTAINERS = ['preproc_ifdef', 'preproc_if', 'preproc_else', 'preproc_elif', 'preproc_elifdef'];
const CONTAINERS = new Set(['translation_unit', 'declaration_list', 'ERROR', ...PREPROC_CONTAINERS]);
const WRAPPING_DECLARATORS = new Set(['pointer_declarator', 'parenthesized_declarator', 'attributed_declarator']);

/** The declarator inside a wrapper: the `declarator` field, else the first named child that is a declarator. */
function innerDeclarator(d: SyntaxNode): SyntaxNode | null {
  return d.childForFieldName('declarator') ?? d.namedChildren.find((c) => /declarator$/.test(c.type)) ?? null;
}

/** The name of a function_definition: the identifier of its innermost function_declarator, else null. */
export function functionName(fn: SyntaxNode): string | null {
  let d: SyntaxNode | null = fn.childForFieldName('declarator');
  let seen = false;
  while (d) {
    if (d.type === 'function_declarator') { seen = true; d = d.childForFieldName('declarator'); continue; }
    if (WRAPPING_DECLARATORS.has(d.type)) { d = innerDeclarator(d); continue; }
    return seen && d.type === 'identifier' ? d.text : null;
  }
  return null;
}

/** The variable name of one declarator of a declaration (`x`, `x = 1`, `*x`, `x[10]`), or null for a prototype or a function pointer. */
function variableName(d: SyntaxNode | null): string | null {
  while (d && (d.type === 'init_declarator' || d.type === 'array_declarator' || d.type === 'pointer_declarator' || d.type === 'attributed_declarator')) {
    d = innerDeclarator(d);
  }
  return d?.type === 'identifier' ? d.text : null;
}

/** `declaration` / `field_declaration` / `type_definition` declarators, whichever field holds them. */
function declaratorsOf(node: SyntaxNode): SyntaxNode[] {
  return node.childrenForFieldName('declarator').filter((d): d is SyntaxNode => d !== null);
}

function extractCOutline(host: PackHost, tree: Tree, file: string, code: string): FileOutline {
  const out = host.createOutlineBuilder('c-outline', tree, file, code);

  /** A struct / union / enum with a name and a body, then the named types nested in its fields. `as`: the name to list it under. */
  function addType(node: SyntaxNode, wholeNode: SyntaxNode, as?: string): void {
    const name = as ?? node.childForFieldName('name')?.text;
    const body = node.childForFieldName('body');
    if (!body) return;
    if (name) out.add(name, 'type', wholeNode);
    for (const field of body.namedChildren) if (field.type === 'field_declaration') addTypeOf(field);
  }

  /** The type of a declaration, field or function, when it is a struct / union / enum defined right there. */
  function addTypeOf(node: SyntaxNode): void {
    const type = node.childForFieldName('type');
    if (type && TYPE_NODES.has(type.type)) addType(type, type);
  }

  function addTypedef(node: SyntaxNode): void {
    const type = node.childForFieldName('type');
    if (!type || !TYPE_NODES.has(type.type) || !type.childForFieldName('body')) return;
    const alias = declaratorsOf(node).find((d) => d.type === 'type_identifier')?.text;
    addType(type, node, alias);
  }

  function addDeclarationValues(node: SyntaxNode): void {
    if (node.namedChildren.some((c) => c.type === 'storage_class_specifier' && c.text === 'extern')) return;
    for (const d of declaratorsOf(node)) {
      const name = variableName(d);
      if (name) out.addValue(name, node);
    }
  }

  function visitNodes(nodes: SyntaxNode[]): void {
    for (const child of nodes) {
      const type = child.type;
      if (type === 'function_definition') {
        const name = functionName(child);
        if (name) out.add(name, 'function', child);
        addTypeOf(child);
      } else if (type === 'preproc_function_def') {
        const name = child.childForFieldName('name')?.text;
        // the node includes the newline that ends the directive: its end is column 0 of the next row
        if (name) out.addLines(name, 'function', child.startPosition.row + 1, child.endPosition.row + (child.endPosition.column === 0 ? 0 : 1));
      } else if (TYPE_NODES.has(type)) {
        addType(child, child);
      } else if (type === 'type_definition') {
        addTypedef(child);
      } else if (type === 'declaration') {
        addTypeOf(child);
        addDeclarationValues(child);
      } else if (type === 'linkage_specification') {   // `extern "C" { ... }` or `extern "C" int f(void) {..}`
        const body = child.childForFieldName('body');
        visitNodes(body ? (body.type === 'declaration_list' ? body.namedChildren : [body]) : child.namedChildren);
      } else if (CONTAINERS.has(type)) {
        visitNodes(child.namedChildren);
      }
    }
  }

  visitNodes([tree.rootNode]);   // the root itself is an ERROR when an error spans the whole file
  return out.finish();
}

/** The outline reader of the language. */
export function createOutline(host: PackHost): (tree: Tree, file: string, code: string) => FileOutline {
  return (tree, file, code) => extractCOutline(host, tree, file, code);
}
