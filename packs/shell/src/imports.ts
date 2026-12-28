import type { ImportRule, PackHost, RawImport, SyntaxNode, Tree } from './kit';

/**
 * The argument of a `source` as written, outer quotes removed. A single-quoted argument that holds `$`, a backtick, `~`
 * or a glob character keeps its quotes: bash reads those literally, so the resolver must not expand them.
 */
function specText(arg: SyntaxNode): string {
  const text = arg.text;
  if (arg.type === 'string') return text.slice(1, -1);
  if (arg.type === 'raw_string' && !/[$`~*?[]/.test(text)) return text.slice(1, -1);
  return text;
}

const SOURCE_RULES: Record<string, ImportRule> = {
  command: {
    hits(node) {
      const name = node.childForFieldName('name')?.text;
      if (name !== 'source' && name !== '.') return null;
      const arg = node.childForFieldName('argument');
      return arg ? [{ spec: specText(arg) }] : [];
    },
  },
};

/** `source` and `.` of one shell file, also inside function bodies (they run when the function runs). */
export function createImports(host: PackHost): (tree: Tree) => RawImport[] {
  return (tree) => host.collectImports(tree, SOURCE_RULES, 'shell-imports');
}
