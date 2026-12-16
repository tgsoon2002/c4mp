import type { ImportHit, ImportRule, PackHost, RawImport, SyntaxNode, Tree } from './kit';

/** The import path of an `import_spec`, without its quotes (interpreted `"a/b"` or raw `` `a/b` ``); null when it has none. */
export function importPath(spec: SyntaxNode): string | null {
  const lit = spec.childForFieldName('path');
  if (!lit) return null;
  const text = lit.text;
  return text.length >= 2 ? text.slice(1, -1) : null;
}

/** `import "x"`, `import ( "x"; a "y"; . "z"; _ "w" )`: one record per spec, the spec is the path as written (alias, `.` and `_` are no part of it). */
const RULES: Record<string, ImportRule> = {
  import_spec: {
    hits(node): ImportHit[] | null {
      const path = importPath(node);
      return path ? [{ spec: path }] : null;
    },
  },
};

/** The imports reader of the language: `host.collectImports` walks the tree with RULES. */
export function createImports(host: PackHost): (tree: Tree) => RawImport[] {
  return (tree) => host.collectImports(tree, RULES, 'go-imports');
}
