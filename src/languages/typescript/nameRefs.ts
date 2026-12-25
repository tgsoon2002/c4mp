import type { SyntaxNode } from '../../syntax';
import type { FileOutline, ImportBinding, NameRef } from '../../types';
import { nodePosition, ownRefNames } from '../treesitter';
import { FUNCTION_NODES } from './scope';

// b1297: every place a top-level value, class, interface, type or enum of the file, or an imported name, is written
// (FileCalls.nameRefs). One walk over the file's identifiers; what an identifier is (declaration, value, type) is read
// from its parents. TypeScript keeps values and types apart, so a local variable hides a value but not a type.

type Space = 'value' | 'type' | 'both';
interface LocalRange { start: number; end: number; space: Space }

/** Node types of a name; `collectNameRefs` takes the file's nodes of these types, in file order. */
export const NAME_NODES = ['identifier', 'type_identifier', 'shorthand_property_identifier', 'shorthand_property_identifier_pattern'];
/** An identifier directly under one of these belongs to the import statement or names a module: no use. */
const IMPORT_PARENTS = new Set(['import_specifier', 'import_clause', 'namespace_import', 'import_require_clause', 'namespace_export']);
const PATTERNS = new Set(['object_pattern', 'pair_pattern', 'array_pattern', 'rest_pattern', 'assignment_pattern', 'object_assignment_pattern']);
/** Nodes a `let`, `const`, `class` or `function` is local to. */
const BLOCKS = new Set(['program', 'statement_block', 'switch_body', 'for_statement', 'for_in_statement', 'class_static_block']);
const FUNCTION_SCOPES = new Set([...FUNCTION_NODES, 'program', 'class_static_block']);
const JSX_TAGS = new Set(['jsx_opening_element', 'jsx_closing_element', 'jsx_self_closing_element']);
/** Nodes of `ns.member`: value access, type, and the inner part of `ns.a.Type`. */
const MEMBER_NODES = new Set(['member_expression', 'nested_type_identifier', 'nested_identifier']);
/** Declarations named by their `name` field, and which names they hide. */
const NAMED_DECLARATIONS = new Map<string, Space>([
  ['function_declaration', 'value'], ['generator_function_declaration', 'value'], ['function_signature', 'value'],
  ['class_declaration', 'both'], ['abstract_class_declaration', 'both'], ['enum_declaration', 'both'], ['internal_module', 'both'],
  ['module', 'both'], ['interface_declaration', 'type'], ['type_alias_declaration', 'type'],
]);
/** Expressions whose own name is visible only inside them. */
const NAMED_EXPRESSIONS = new Map<string, Space>([['function_expression', 'value'], ['generator_function', 'value'], ['class', 'both']]);

const same = (a: SyntaxNode | null, b: SyntaxNode): boolean => a?.startIndex === b.startIndex;
const inField = (parent: SyntaxNode, field: string, child: SyntaxNode): boolean => same(parent.childForFieldName(field), child);

function closest(n: SyntaxNode, types: ReadonlySet<string>): SyntaxNode | null {
  let p = n.parent;
  while (p && !types.has(p.type)) p = p.parent;
  return p;
}

/** Where name node `id` is declared: the node it is visible in and the names it hides; null when it declares nothing. */
function declarationOf(id: SyntaxNode): { scope: SyntaxNode | null; space: Space; node: SyntaxNode } | null {
  let n = id;
  while (n.parent && PATTERNS.has(n.parent.type) && !inField(n.parent, 'right', n)) n = n.parent;
  const p = n.parent;
  if (!p) return null;
  const named = NAMED_DECLARATIONS.get(p.type);
  if (named) return inField(p, 'name', n) ? { scope: closest(p, BLOCKS), space: named, node: p } : null;
  const expression = NAMED_EXPRESSIONS.get(p.type);
  if (expression) return inField(p, 'name', n) ? { scope: p, space: expression, node: p } : null;
  switch (p.type) {
    case 'variable_declarator':
      if (!inField(p, 'name', n)) return null;
      return { scope: closest(p, p.parent?.type === 'variable_declaration' ? FUNCTION_SCOPES : BLOCKS), space: 'value', node: p };
    case 'required_parameter': case 'optional_parameter':
      return inField(p, 'pattern', n) ? { scope: p.parent?.parent ?? null, space: 'value', node: p } : null;
    case 'arrow_function': case 'catch_clause':
      return inField(p, 'parameter', n) ? { scope: p, space: 'value', node: p } : null;
    case 'for_in_statement':   // `for (const x of xs)`; without const / let / var it writes an existing variable
      return inField(p, 'left', n) && p.childForFieldName('kind') ? { scope: p, space: 'value', node: p } : null;
    case 'type_parameter': return inField(p, 'name', n) ? { scope: p.parent?.parent ?? null, space: 'type', node: p } : null;
    case 'mapped_type_clause': return inField(p, 'name', n) ? { scope: p.parent, space: 'type', node: p } : null;
    case 'infer_type': return same(p.namedChild(0), n) ? { scope: closest(p, new Set(['conditional_type'])), space: 'type', node: p } : null;
    case 'index_signature': return inField(p, 'name', n) ? { scope: p, space: 'value', node: p } : null;
    case 'import_alias': return same(p.namedChild(0), n) ? { scope: closest(p, BLOCKS), space: 'both', node: p } : null;
    default: return null;
  }
}

/** True for the file itself and for the body of a file-level `(function () { ... })()`: the outline lists both. */
function isTopScope(scope: SyntaxNode | null): boolean {
  if (scope?.type === 'program') return true;
  if (scope?.type !== 'statement_block' || !scope.parent || !FUNCTION_NODES.includes(scope.parent.type)) return false;
  let n: SyntaxNode = scope.parent;
  let called = false;
  while (n.parent && ['parenthesized_expression', 'unary_expression', 'call_expression', 'member_expression'].includes(n.parent.type)) {
    if (n.parent.type === 'call_expression') {
      if (!inField(n.parent, 'function', n)) return false;   // a callback argument
      called = true;
    }
    n = n.parent;
  }
  return called && n.parent?.type === 'expression_statement' && isTopScope(n.parent.parent);
}

/** The name read from namespace `id` (`X` in `ns.X`, also as a type or a JSX tag), else null. */
function memberOf(id: SyntaxNode): SyntaxNode | null {
  const p = id.parent;
  if (!p || !MEMBER_NODES.has(p.type) || !same(p.namedChild(0), id)) return null;
  const member = p.namedChild(p.namedChildCount - 1);
  return member && member.startIndex !== id.startIndex && /identifier$/.test(member.type) ? member : null;
}

function positionKind(id: SyntaxNode): NameRef['at'] {
  if (id.type === 'type_identifier') return 'type';
  let n = id;
  while (n.parent && MEMBER_NODES.has(n.parent.type) && same(n.parent.namedChild(0), n)) n = n.parent;
  if (n.type === 'nested_type_identifier') return 'type';
  if (n.parent?.type === 'type_query') return 'typeof';
  return 'value';
}

const isDefaultExport = (n: SyntaxNode | null): boolean => n?.type === 'export_statement' && n.children.some((c) => c.type === 'default');

/** `{ X as Y }` of an export: the position and the exported name when it differs. */
function exportRef(spec: SyntaxNode, name: SyntaxNode): NameRef {
  const alias = spec.childForFieldName('alias')?.text;
  return { name: name.text, ...nodePosition(name), at: 'export', ...(alias !== undefined && alias !== name.text && { as: alias }) };
}

/** `export { X } from './m'`: names of another module, no binding of this file. */
function reExports(root: SyntaxNode): NameRef[] {
  const out: NameRef[] = [];
  for (const stmt of root.children) {
    const source = stmt.type === 'export_statement' ? stmt.childForFieldName('source') : null;
    const clause = source ? stmt.children.find((c) => c.type === 'export_clause') : undefined;
    for (const spec of clause?.namedChildren ?? []) {
      const name = spec.type === 'export_specifier' ? spec.childForFieldName('name') : null;
      if (name) out.push({ ...exportRef(spec, name), from: source!.text.slice(1, -1) });
    }
  }
  return out;
}

/** The NameRefs of one file (see the type): [] when nothing is written, never absent for TypeScript and JavaScript. */
export function collectNameRefs(root: SyntaxNode, nameNodes: SyntaxNode[], outline: FileOutline, bindings: ImportBinding[]): NameRef[] {
  const bound = new Map(bindings.map((b) => [b.local, b]));
  const own = ownRefNames(outline);
  const functions = new Set(outline.elements.filter((e) => e.kind === 'function').map((e) => e.name));
  const locals = new Map<string, LocalRange[]>();
  const found: { id: SyntaxNode; ref: NameRef; space: Space }[] = [];

  for (const id of nameNodes) {
    const name = id.text;
    const binding = bound.get(name);
    const isFunction = !binding && !own.has(name);   // b1300: a function of the file, recorded behind `typeof` only
    if (isFunction && !functions.has(name)) continue;
    const parent = id.parent;
    if (!parent || IMPORT_PARENTS.has(parent.type)) continue;

    const decl = declarationOf(id);
    if (decl) {
      if (decl.scope?.type === 'program' || (!binding && isTopScope(decl.scope))) {
        // a `const { X } = require()` or a declaration merged into an import is the binding itself
        if (!binding && !isFunction) found.push({ id, space: 'both', ref: { name, ...nodePosition(id), at: 'declaration', ...(isDefaultExport(decl.node.parent) && { as: 'default' }) } });
      } else if (decl.scope) {
        const list = locals.get(name) ?? [];
        list.push({ start: decl.scope.startIndex, end: decl.scope.endIndex, space: decl.space });
        locals.set(name, list);
      }
      continue;
    }

    if (isFunction && positionKind(id) !== 'typeof') continue;
    const source = binding && { from: binding.spec, ...(binding.imported !== name && { imported: binding.imported }) };
    if (parent.type === 'export_specifier') {
      // the alias is no use; a name with a source belongs to the other module (reExports)
      if (inField(parent, 'name', id) && !parent.parent?.parent?.childForFieldName('source')) found.push({ id, space: 'both', ref: { ...exportRef(parent, id), ...source } });
      continue;
    }
    if (JSX_TAGS.has(parent.type) && /^[a-z]/.test(name)) continue;   // `<div>` is an HTML element
    if (isDefaultExport(parent)) {
      found.push({ id, space: 'both', ref: { name, ...nodePosition(id), at: 'export', as: 'default', ...source } });
      continue;
    }
    const at = positionKind(id);
    const member = binding?.imported === '*' ? memberOf(id) : null;
    const ref: NameRef = member ? { name: member.text, ...nodePosition(member), at, from: binding!.spec }
      : { name, ...nodePosition(id), at, ...source, ...(id.type.startsWith('shorthand_') && { shorthand: true as const }) };
    found.push({ id, ref, space: at === 'type' ? 'type' : 'value' });
  }

  const hidden = (f: { id: SyntaxNode; space: Space }): boolean => (locals.get(f.id.text) ?? [])
    .some((r) => r.start <= f.id.startIndex && f.id.startIndex < r.end && (r.space === 'both' || f.space === 'both' || r.space === f.space));
  return [...found.filter((f) => f.ref.at === 'declaration' || !hidden(f)).map((f) => f.ref), ...reExports(root)]
    .sort((a, b) => a.line - b.line || a.column - b.column);
}
