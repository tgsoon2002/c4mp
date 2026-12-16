import type { ImportHit, ImportRule, PackHost, RawImport, SyntaxNode, Tree } from './kit';

/** The name an `import_declaration` imports, as written without blanks: `a.b.C`, `a.b.*`, `a.b.C.m` (static), `a.b.C.*`. Null for a broken import. */
export function importSpec(decl: SyntaxNode): string | null {
  const name = decl.namedChildren.find((c) => c.type === 'scoped_identifier' || c.type === 'identifier');
  if (!name) return null;
  const star = decl.namedChildren.some((c) => c.type === 'asterisk');
  return `${name.text.replace(/\s+/g, '')}${star ? '.*' : ''}`;
}

/** True for `import static ...`. */
export const isStaticImport = (decl: SyntaxNode): boolean => decl.children.some((c) => c.type === 'static');

/**
 * `import a.b.C;`, `import a.b.*;`, `import static a.b.C.m;`, `import static a.b.C.*;`: one record each, the spec is the
 * name as written (`static` is no part of it: the resolver finds the class by the longest prefix that names a type).
 */
const RULES: Record<string, ImportRule> = {
  import_declaration: {
    hits(node): ImportHit[] | null {
      const spec = importSpec(node);
      return spec ? [{ spec }] : null;
    },
  },
};

/** The imports reader of the language: `host.collectImports` walks the tree with RULES. */
export function createImports(host: PackHost): (tree: Tree) => RawImport[] {
  return (tree) => host.collectImports(tree, RULES, 'java-imports');
}
