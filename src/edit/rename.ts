import type { Tree, SyntaxNode } from '../syntax';
import type { CodeElement } from '../types';
import { splitLines } from '../util/text';
import { EditError } from './errors';
import { nodeAtLineStart } from './span';

// Phase 32 (ED-4, slice 1): the text pieces of a rename. Pure: no file access, no plan.

/** Node types that define a function or method, and the field that holds the name. */
const DEFINITION_TYPES = [
  'function_declaration', 'generator_function_declaration', 'method_definition',
  'variable_declarator', 'pair', 'function_definition',
];
/** Overload signatures that sit before the implementation (TS). */
const SIGNATURE_TYPES = new Set(['function_signature', 'method_signature']);
/** Values that make a `const x = ...` / `{ x: ... }` a function definition. */
const FUNCTION_VALUES = new Set(['arrow_function', 'function_expression', 'function', 'generator_function']);

/** The name node of a definition node, or null when the node is not a function definition. */
function nameOf(node: SyntaxNode): SyntaxNode | null {
  if (node.type === 'variable_declarator' || node.type === 'pair') {
    const value = node.childForFieldName('value');
    if (!value || !FUNCTION_VALUES.has(value.type)) return null;
    return node.childForFieldName(node.type === 'pair' ? 'key' : 'name');
  }
  return node.childForFieldName('name');
}

/**
 * The name identifiers a rename of `el` rewrites at its definition: the implementation's name (the first definition
 * inside the element's lines whose name is the last segment of `name`; decorators and comments above are not
 * definitions) PLUS the same-name overload signatures (`function_signature`, `method_signature`) before it in the
 * same parent (an exported function: the same parent of its `export` statement). Document order.
 */
export function definitionNameNodes(tree: Tree, el: CodeElement, name: string): SyntaxNode[] {
  const last = name.split('.').pop() ?? name;
  const candidates = tree.rootNode.descendantsOfType(
    DEFINITION_TYPES,
    { row: el.startLine - 1, column: 0 },
    { row: el.endLine, column: 0 },
  );
  let impl: SyntaxNode | null = null;
  let nameNode: SyntaxNode | null = null;
  for (const c of candidates) {
    const n = nameOf(c);
    if (n && n.text === last) { impl = c; nameNode = n; break; }
  }
  if (!impl || !nameNode) return [];
  const found: SyntaxNode[] = [];
  // The statement that sits among the signatures: the `export` wrapper, or the declaration itself.
  const unit = impl.parent?.type === 'export_statement' ? impl.parent : impl;
  const parent = unit.parent;
  if (parent) {
    for (const sibling of parent.namedChildren) {
      if (sibling.startIndex >= unit.startIndex) break;
      const sig = sibling.type === 'export_statement' ? sibling.namedChildren.find((c) => SIGNATURE_TYPES.has(c.type)) : sibling;
      if (!sig || !SIGNATURE_TYPES.has(sig.type)) continue;
      const n = sig.childForFieldName('name');
      if (n && n.text === last) found.push(n);
    }
  }
  found.push(nameNode);
  return found;
}

/** The argument types that are a title. */
const TITLE_TYPES = new Set(['string', 'template_string']);
/** The argument types that are a callback. */
const CALLBACK_TYPES = new Set(['arrow_function', 'function_expression', 'function']);

/**
 * TS/JS: the title argument (`string` or `template_string`) of the call whose callback starts on `el.startLine`:
 * the first argument of the call that holds the callback (`it.each(t)('x')`: the outer call's). A callback on a
 * line below the title still finds the call. Null when there is no such call or its first argument is not a literal.
 */
export function testTitleNode(tree: Tree, el: CodeElement): SyntaxNode | null {
  const row = el.startLine - 1;
  let node: SyntaxNode | null = nodeAtLineStart(tree, el.startLine);
  while (node) {
    if (node.type === 'call_expression') {
      const args = node.childForFieldName('arguments');
      const named = args?.namedChildren ?? [];
      if (named.some((a) => CALLBACK_TYPES.has(a.type) && a.startPosition.row === row)) {
        const title = named[0];
        return title && TITLE_TYPES.has(title.type) ? title : null;
      }
    }
    node = node.parent;
  }
  return null;
}

/** One place to rewrite: 1-based line, 1-based column in UTF-16 code units, the text that must be there, the new text. */
export interface RenameEdit {
  line: number;
  column: number;
  old: string;
  text: string;
}

/**
 * `code` with every site rewritten. Each site's `old` must be at its position (else EditError 'changed'); sites are
 * applied from the end of each line so columns stay valid; identical sites count once; two sites at one position
 * with different old or new text throw 'invalid'. Line endings (CRLF) and a missing final newline stay as they were.
 */
export function applyRenames(code: string, sites: RenameEdit[]): string {
  const unique = new Map<string, RenameEdit>();
  for (const s of sites) {
    const key = `${s.line}:${s.column}`;
    const seen = unique.get(key);
    if (seen && (seen.old !== s.old || seen.text !== s.text)) {
      throw new EditError('invalid', `two different edits at ${s.line}:${s.column} ('${seen.text}' and '${s.text}')`);
    }
    unique.set(key, s);
  }
  const lines = splitLines(code);   // keeps the line endings: joining gives the text back
  const ordered = [...unique.values()].sort((a, b) => b.line - a.line || b.column - a.column);
  for (const s of ordered) {
    const text = lines[s.line - 1];
    const at = s.column - 1;
    if (text === undefined || at < 0 || text.slice(at, at + s.old.length) !== s.old) {
      throw new EditError('changed', `the text at ${s.line}:${s.column} is not '${s.old}' (file changed since it was read)`);
    }
    lines[s.line - 1] = text.slice(0, at) + s.text + text.slice(at + s.old.length);
  }
  return lines.join('');
}
