import type { FileOutline, NestedRules, PackHost, SyntaxNode, Tree } from './kit';

// What a shell file lists (spec 2.3):
// - `function_definition` not inside another function body -> `function`, named by its name word as written
//   (`a::b`, `a-b`). Conditional definitions count: inside `if`, `case`, `{ }`, `&&` and subshells.
// - `function_definition` inside a function body -> the `nested` list (in bash it is global once the outer one runs).
// - a top-level `variable_assignment` (also in `readonly`, `export`, `declare`, `typeset`; `local` is never top level) ->
//   the `values` side list, never an element. `VAR=1 cmd` (an environment prefix) and `arr[0]=1` list nothing.
// - everything else (commands, `case`, heredocs) lists nothing.

const functionName = (node: SyntaxNode): string | null =>
  node.type === 'function_definition' ? node.childForFieldName('name')?.text ?? null : null;

const NESTED: NestedRules = { scopes: ['function_definition'], skip: [], nameOf: functionName };

function extractShellOutline(host: PackHost, tree: Tree, file: string, code: string): FileOutline {
  const out = host.createOutlineBuilder('shell-outline', tree, file, code);

  /** The function elements: every definition that no other definition's body holds. */
  function addFunctions(node: SyntaxNode): void {
    const name = functionName(node);
    if (name) {
      out.add(name, 'function', node);
      return;
    }
    for (const child of node.namedChildren) addFunctions(child);
  }

  /** The value of one assignment, listed with the lines of `statement`. */
  function addValue(assignment: SyntaxNode, statement: SyntaxNode): void {
    const name = assignment.childForFieldName('name');
    if (name?.type === 'variable_name') out.addValue(name.text, statement);
  }

  /**
   * tree-sitter-bash 0.25.1 reads `A=1 B=2` and the command on the NEXT line as one command with two environment
   * prefixes. Bash ends the statement at the newline: an assignment whose line ends before the command name (and not
   * with a `\`) is a statement of its own.
   */
  function addSplitValues(command: SyntaxNode): void {
    const name = command.childForFieldName('name');
    if (!name) return;
    const lines = code.split('\n');
    let split = false;
    for (const a of command.namedChildren) {
      if (a.type !== 'variable_assignment') continue;
      const row = a.endPosition.row;
      if (row >= name.startPosition.row || lines[row].trimEnd().endsWith('\\')) continue;
      addValue(a, a);
      split = true;
    }
    // that next command may be a declaration (`readonly D=4`), whose assignments are then plain words
    if (!split || !/^(?:readonly|export|declare|typeset)$/.test(name.text)) return;
    for (const arg of command.childrenForFieldName('argument')) {
      const assigned = arg && /^([A-Za-z_]\w*)\+?=/.exec(arg.text);
      if (assigned) out.addValue(assigned[1], arg);
    }
  }

  for (const statement of tree.rootNode.namedChildren) {
    if (statement.type === 'variable_assignment') addValue(statement, statement);
    else if (statement.type === 'command') addSplitValues(statement);
    else if (statement.type === 'variable_assignments') {
      for (const a of statement.namedChildren) if (a.type === 'variable_assignment') addValue(a, a);
    } else if (statement.type === 'declaration_command' && statement.child(0)?.type !== 'local') {
      for (const a of statement.namedChildren) if (a.type === 'variable_assignment') addValue(a, statement);
    }
  }
  addFunctions(tree.rootNode);   // the root itself is an ERROR when an error spans the whole file
  return out.finish(NESTED);
}

/** The outline reader of the language. */
export function createOutline(host: PackHost): (tree: Tree, file: string, code: string) => FileOutline {
  return (tree, file, code) => extractShellOutline(host, tree, file, code);
}
