import type { ElementKind, FileOutline, NestedRules, PackHost, SyntaxNode, Tree } from './kit';
import { goStubKind } from './stubs';

// Kind mapping (the convention of Rust and C#): a struct is a 'class' (data plus methods), an interface and every other
// declared type (defined type, alias, func type, generic constraint set) is a 'type'. A method is a 'method' named
// `Type.Method` by its receiver (`func (s *Stack[T]) Push` -> `Stack.Push`): pointer and type parameters are not part of
// the name, so a value and a pointer receiver of one type group together. An interface's methods are 'method' elements
// `Iface.Method` (the declaration, like a Rust trait's). Package-level const and var names go to the side list (`values`).
// The package clause is no element and no prefix; a nested closure `f := func() {...}` in a body is listed as `outer.f`.

/** The type name of a receiver `(s *Stack[T])`, `(Stack)`, `(_ *T)`: pointer and type arguments stripped; null when unreadable. */
export function receiverTypeName(receiver: SyntaxNode | null): string | null {
  let t = receiver?.namedChildren.find((c) => c.type === 'parameter_declaration')?.childForFieldName('type') ?? null;
  while (t && (t.type === 'pointer_type' || t.type === 'parenthesized_type')) t = t.namedChild(0);
  if (t?.type === 'generic_type') t = t.childForFieldName('type');
  return t?.type === 'type_identifier' ? t.text : null;
}

/** b782 nested closures: `name := func(...) {...}` / `var name = func(...) {...}` inside a body, one name, one function literal. */
export function goNestedName(node: SyntaxNode): string | null {
  const [name, value] = node.type === 'short_var_declaration'
    ? [node.childForFieldName('left'), node.childForFieldName('right')]
    : node.type === 'var_spec' ? [node, node.childForFieldName('value')] : [null, null];
  if (!name || !value || value.namedChildCount !== 1 || value.namedChild(0)?.type !== 'func_literal') return null;
  const names = node.type === 'var_spec' ? node.childrenForFieldName('name') : name.namedChildren;
  return names.length === 1 && names[0].type === 'identifier' && names[0].text !== '_' ? names[0].text : null;
}

function nestedRules(): NestedRules {
  return {
    scopes: ['function_declaration', 'method_declaration', 'func_literal'],
    skip: [],
    nameOf: goNestedName,
    stub: (n) => {
      const lit = n.type === 'short_var_declaration' ? n.childForFieldName('right')?.namedChild(0) : n.childForFieldName('value')?.namedChild(0);
      return lit ? goStubKind(lit) : null;
    },
  };
}

/** The outline reader of the language, over the kit of `host`. */
export function createOutline(host: PackHost): (tree: Tree, file: string, code: string) => FileOutline {
  return (tree, file, code) => extractGoOutline(host, tree, file, code);
}

function extractGoOutline(host: PackHost, tree: Tree, file: string, code: string): FileOutline {
  const log = host.log;
  const out = host.createOutlineBuilder('go-outline', tree, file, code);

  /** True for `type ( ... )`, `var ( ... )`, `const ( ... )`: the specs then have their own line ranges. */
  const grouped = (decl: SyntaxNode): boolean => decl.children.some((c) => c.type === '(');

  function addType(decl: SyntaxNode, spec: SyntaxNode): void {
    const name = spec.childForFieldName('name')?.text;
    if (!name || name === '_') return;
    const typeNode = spec.childForFieldName('type');
    const kind: ElementKind = typeNode?.type === 'struct_type' ? 'class' : 'type';
    out.add(name, kind, grouped(decl) ? spec : decl);
    if (typeNode?.type !== 'interface_type') return;
    for (const m of typeNode.namedChildren) {
      const method = m.type === 'method_elem' ? m.childForFieldName('name')?.text : null;
      if (method) out.add(`${name}.${method}`, 'method', m);
    }
  }

  function addValues(decl: SyntaxNode): void {
    const specs = decl.namedChildren.flatMap((c) => (c.type === 'var_spec_list' ? c.namedChildren : [c]));
    for (const spec of specs) {
      if (spec.type !== 'var_spec' && spec.type !== 'const_spec') continue;
      for (const n of spec.childrenForFieldName('name')) {
        if (n.text !== '_') out.addValue(n.text, grouped(decl) || decl.namedChildren.some((c) => c.type === 'var_spec_list') ? spec : decl);
      }
    }
  }

  for (const node of tree.rootNode.namedChildren) {
    switch (node.type) {
      case 'function_declaration': {
        const name = node.childForFieldName('name')?.text;
        if (name && name !== '_') out.add(name, 'function', node, goStubKind(node));
        break;
      }
      case 'method_declaration': {
        const owner = receiverTypeName(node.childForFieldName('receiver'));
        const name = node.childForFieldName('name')?.text;
        if (owner && name && name !== '_') out.add(`${owner}.${name}`, 'method', node, goStubKind(node));
        else log('go-outline', 'skip', { file, type: node.type, line: node.startPosition.row + 1, reason: 'method without a readable receiver type or name' });
        break;
      }
      case 'type_declaration':
        for (const spec of node.namedChildren) if (spec.type === 'type_spec' || spec.type === 'type_alias') addType(node, spec);
        break;
      case 'const_declaration':
      case 'var_declaration':
        addValues(node);
        break;
      default:
        break;   // package_clause, import_declaration, comment, ERROR
    }
  }
  return out.finish(nestedRules());
}
