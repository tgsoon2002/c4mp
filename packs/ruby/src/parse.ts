import type { PackHost, Tree } from './kit';

// b1191: tree-sitter-ruby 0.23.1 cannot read the symbol of some special globals (`:$'`, `:$:`, `:$"`, `:$;`, `:$@`, `:$\`,
// `:$,`, `:$.`, `:$$`, `:$?`, `:$=`; the globals themselves, `$'` and so on, are read). rubocop's perl_backrefs.rb and
// special_global_vars.rb list them. A file with parse errors is parsed again with each such symbol on an error row written
// `:$_` (same length: lines and columns stay), as b1173 does for TypeScript; the outline does not depend on the symbol.

/** The special-global symbols the grammar refuses, not after a word character or `:` (`a:$'` is a label and a global). */
const SPECIAL_GLOBAL_SYMBOL = /(^|[^\w:]):\$[@'\\;,.$?:"=]/g;

/** The 0-based rows covered by an ERROR node or holding a MISSING node, and how many such nodes (descends only where hasError). */
export function errorRows(tree: Tree): { rows: Set<number>; count: number } {
  const rows = new Set<number>();
  let count = 0;
  if (!tree.rootNode.hasError) return { rows, count };
  const cursor = tree.walk();
  for (;;) {
    if (cursor.nodeType === 'ERROR' || cursor.nodeIsMissing) {
      count++;
      for (let r = cursor.startPosition.row; r <= cursor.endPosition.row; r++) rows.add(r);
    }
    if (cursor.currentNode.hasError && cursor.gotoFirstChild()) continue;
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) return { rows, count };
    }
  }
}

/** `code` with every special-global symbol on the given rows written `:$_`; `code` itself when nothing changed. */
export function fixSpecialGlobalSymbols(code: string, rows: Set<number>): string {
  if (rows.size === 0) return code;
  const lines = code.split('\n');
  let changed = false;
  for (const row of rows) {
    const line = lines[row];
    if (line === undefined || !line.includes(':$')) continue;
    const fixed = line.replace(SPECIAL_GLOBAL_SYMBOL, (_m, pre: string) => `${pre}:$_`);
    if (fixed !== line) {
      lines[row] = fixed;
      changed = true;
    }
  }
  return changed ? lines.join('\n') : code;
}

/**
 * The Ruby parse: the grammar parse; when it has errors, one more parse of the fixSpecialGlobalSymbols copy (error rows
 * only), kept when it has fewer ERROR / MISSING nodes. A clean file is parsed once and never changed.
 */
export function createParse(host: PackHost, grammar: ReturnType<PackHost['grammar']>): (code: string, file: string) => Tree {
  return (code, file) => {
    const tree = host.parseWithGrammar('ruby', grammar, code, file);
    if (!tree.rootNode.hasError) return tree;
    const first = errorRows(tree);
    const fixed = fixSpecialGlobalSymbols(code, first.rows);
    if (fixed === code) return tree;
    const retry = host.parseWithGrammar('ruby', grammar, fixed, file);
    if (errorRows(retry).count < first.count) {
      host.releaseTree(tree);
      return retry;
    }
    host.releaseTree(retry);
    return tree;
  };
}
