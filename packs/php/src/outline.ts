import type { FileOutline, PackHost, SyntaxNode, Tree } from './kit';
import { phpStubKind } from './stubs';

// Kind mapping, same as TypeScript/Python: class and trait are 'class' (their methods are
// 'method', named `Class.method`); interface and enum are 'type' (members not listed, like TS).
const CLASS_KINDS: Record<string, 'class' | 'type'> = {
  class_declaration: 'class',
  trait_declaration: 'class',
  interface_declaration: 'type',
  enum_declaration: 'type',
};
// Nodes that can hold declarations: namespace { }, { }, and `if (!function_exists(..)) { function ..}`
const CONTAINERS = new Set(['namespace_definition', 'compound_statement', 'if_statement']);

function extractPhpOutline(host: PackHost, tree: Tree, file: string, code: string): FileOutline {
  const out = host.createOutlineBuilder('php-outline', tree, file, code);

  function visit(node: SyntaxNode): void {
    for (const child of node.namedChildren) {
      if (child.type === 'function_definition') {
        const name = child.childForFieldName('name')?.text;
        if (name) out.add(name, 'function', child, phpStubKind(child));
      } else if (CLASS_KINDS[child.type]) {
        const name = child.childForFieldName('name')?.text;
        if (!name) continue;
        out.add(name, CLASS_KINDS[child.type], child);
        if (CLASS_KINDS[child.type] === 'class') {
          for (const member of child.childForFieldName('body')?.namedChildren ?? []) {
            const methodName = member.type === 'method_declaration' ? member.childForFieldName('name')?.text : undefined;
            if (methodName) out.add(`${name}.${methodName}`, 'method', member, phpStubKind(member));
          }
        }
      } else if (CONTAINERS.has(child.type)) {
        visit(child.type === 'namespace_definition' ? (child.childForFieldName('body') ?? child) : child);
      }
    }
  }

  visit(tree.rootNode);
  return out.finish();
}

/** The outline reader of the language. */
export function createOutline(host: PackHost): (tree: Tree, file: string, code: string) => FileOutline {
  return (tree, file, code) => extractPhpOutline(host, tree, file, code);
}
