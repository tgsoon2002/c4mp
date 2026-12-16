import path from 'path';
import type { Tree } from '../../syntax';
import { parseWithGrammar, releaseTree } from '../treesitter';
import { builtinGrammar } from '../webTreeSitter';

// TypeScript and TSX parsing: picks the grammar by extension, then goes through the one tree-sitter
// loader (languages/treesitter.ts), which keeps the Parser class and grammars once per process.

export type GrammarName = 'typescript' | 'tsx';

/** b800: the two grammars, Project/grammars/typescript.wasm and tsx.wasm, loaded on first use. */
const GRAMMAR_HANDLES: Record<GrammarName, () => unknown> = { typescript: builtinGrammar('typescript'), tsx: builtinGrammar('tsx') };

/**
 * Determine the grammar for a file based on its extension.
 * .ts .mts .cts → typescript; everything else → tsx
 */
export function grammarFor(filePath: string): GrammarName {
  const ext = path.extname(filePath).toLowerCase();
  if (['.ts', '.mts', '.cts'].includes(ext)) {
    return 'typescript';
  }
  return 'tsx';
}

const REGEX_PREV = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'void', 'delete', 'throw', 'new', 'instanceof', 'yield', 'await']);

/**
 * `w?.82:1` is a ternary with a decimal: JS reads `?.` as optional chaining only when no digit follows,
 * but the tree-sitter-typescript grammar reports a parse error. This returns a same-length copy where
 * each `?.` followed by a digit becomes `? ` (`?_` when the digits go on with a `.`; offsets and line numbers unchanged), leaving strings,
 * template literals (the ${} bodies are code and are fixed), comments and regex literals alone.
 * Returns `code` itself when nothing needed fixing.
 */
export function fixOptionalChainDigit(code: string): string {
  if (!/\?\.[0-9]/.test(code)) return code;
  const out = code.split('');
  const n = code.length;
  let changed = false;
  let prev = '';          // last significant character of code
  let word = '';          // identifier that just ended at prev, for keyword-before-regex
  let braces = 0;
  const templateBraces: number[] = []; // brace depth at each open `${`
  let i = 0;

  // Scans template text from `from` (just after ` or }) up to the closing ` or an opening ${; returns the next index.
  const scanTemplate = (from: number): number => {
    let j = from;
    while (j < n) {
      const c = code[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '`') { prev = '`'; word = ''; return j + 1; }
      if (c === '$' && code[j + 1] === '{') { templateBraces.push(braces); prev = '{'; word = ''; return j + 2; }
      j++;
    }
    return n;
  };

  while (i < n) {
    const c = code[i];
    const d = code[i + 1];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if (c === '/' && d === '/') { while (i < n && code[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const e = code.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === '"' || c === "'") {
      i++;
      while (i < n && code[i] !== c && code[i] !== '\n') i += code[i] === '\\' ? 2 : 1;
      i++; prev = c; word = ''; continue;
    }
    if (c === '`') { i = scanTemplate(i + 1); continue; }
    if (c === '/' && (REGEX_PREV.has(prev) || REGEX_KEYWORDS.has(word))) {
      i++;
      let inClass = false;
      while (i < n && code[i] !== '\n' && (inClass || code[i] !== '/')) {
        if (code[i] === '\\') i++;
        else if (code[i] === '[') inClass = true;
        else if (code[i] === ']') inClass = false;
        i++;
      }
      i++; prev = '/'; word = '';
      while (i < n && /[a-z]/i.test(code[i])) i++; // flags
      continue;
    }
    if (c === '?' && d === '.' && /[0-9]/.test(code[i + 2] ?? '') && prev !== '?') {
      // `x?.5.toFixed()`: `? 5.toFixed()` would lex as `5.` + name, so the dot becomes `_` (the name `_5`).
      let k = i + 2;
      while (k < n && /[0-9]/.test(code[k])) k++;
      out[i + 1] = code[k] === '.' ? '_' : ' ';
      changed = true;
    }
    if (c === '{') braces++;
    if (c === '}') {
      if (templateBraces.length > 0 && templateBraces[templateBraces.length - 1] === braces) {
        templateBraces.pop();
        i = scanTemplate(i + 1);
        continue;
      }
      braces--;
    }
    if (/[A-Za-z0-9_$]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(code[j])) j++;
      word = code.slice(i, j);
      prev = code[j - 1];
      i = j;
      continue;
    }
    word = '';
    prev = c;
    i++;
  }
  return changed ? out.join('') : code;
}

/** b1173: the 0-based rows where `tree` has an ERROR or MISSING node (descends only where hasError is set). */
export function errorRows(tree: Tree): Set<number> {
  const rows = new Set<number>();
  if (!tree.rootNode.hasError) return rows;
  const cursor = tree.walk();
  for (;;) {
    if (cursor.nodeType === 'ERROR' || cursor.nodeIsMissing) rows.add(cursor.startPosition.row);
    if (cursor.currentNode.hasError && cursor.gotoFirstChild()) continue;
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) return rows;
    }
  }
}

/** The type keywords tree-sitter-typescript refuses as the label of a tuple member (`[symbol: Symbol]`). */
const TUPLE_LABEL_KEYWORDS = 'symbol|string|number|boolean|bigint|object|any|unknown|never|undefined';

/**
 * b1173: TypeScript syntax that tree-sitter-typescript 0.21.2 (and 0.23.2, the newest release) reports as a parse
 * error, rewritten as a same-length copy (offsets and line numbers unchanged) on the given 0-based `rows` only:
 * - `export type * from` / `export type * as ns from` (TS 5.0): `type` becomes spaces;
 * - variance annotations `<in T>`, `<out T>`, `<in out T>` (TS 4.7): the annotation becomes spaces;
 * - a tuple member labelled with a type keyword (`[symbol: Symbol]`, `[a: A, string?: S]`): its last letter becomes `_`;
 * - an array of an import type (`import("./s").K[]`): the `[]` become spaces.
 * The outline does not depend on any of them. Returns `code` itself when nothing changed.
 */
export function fixNewerTsSyntax(code: string, rows: Set<number>): string {
  if (rows.size === 0) return code;
  const lines = code.split('\n');
  let changed = false;
  const blank = (s: string): string => s.replace(/[^\s]/g, ' ');
  for (const row of rows) {
    const line = lines[row];
    if (line === undefined) continue;
    const fixed = line
      .replace(/\bexport(\s+)type(\s+\*)/g, (_m, a: string, b: string) => `export${a}    ${b}`)
      .replace(/([<,]\s*)((?:const\s+)?)(in\s+out|in|out)(\s+)(?=[A-Za-z_$][\w$]*\s*(?:extends\b|=|,|>))/g,
        (_m, pre: string, cst: string, ann: string, sp: string) => `${pre}${cst}${blank(ann)}${sp}`)
      .replace(new RegExp(`([\\[,]\\s*)(${TUPLE_LABEL_KEYWORDS})(\\??\\s*:)`, 'g'),
        (_m, pre: string, kw: string, post: string) => `${pre}${kw.slice(0, -1)}_${post}`)
      .replace(/(\bimport\s*\(\s*(['"])[^'"\n]*\2\s*\)(?:\s*\.\s*[A-Za-z_$][\w$]*)+)((?:\[\])+)/g,
        (_m, head: string, _q: string, arr: string) => `${head}${blank(arr)}`);
    if (fixed !== line) {
      lines[row] = fixed;
      changed = true;
    }
  }
  return changed ? lines.join('\n') : code;
}

/** b1173: most re-parses of a file with errors (each round fixes the rows the previous parse still failed on). */
const FIX_ROUNDS = 3;

/**
 * Parse source code and return the tree and grammar used.
 * A first parse with errors is retried on a same-length fixed copy: fixOptionalChainDigit(code), then (b1173)
 * fixNewerTsSyntax on the rows that still have errors, up to FIX_ROUNDS parses. The fixed tree is kept only when it
 * is clean, otherwise the tree of the original source is returned (parseError stays true).
 */
export function parseSource(code: string, filePath: string): { tree: Tree; grammar: GrammarName } {
  const grammar = grammarFor(filePath);
  const load = GRAMMAR_HANDLES[grammar];
  const tree = parseWithGrammar(grammar, load, code, filePath);
  if (!tree.rootNode.hasError) return { tree, grammar };
  let text = code;
  let failed = tree; // the latest tree with errors
  for (let round = 0; round < FIX_ROUNDS; round++) {
    const next = fixNewerTsSyntax(round === 0 ? fixOptionalChainDigit(text) : text, errorRows(failed));
    if (next === text) break;
    const retry = parseWithGrammar(grammar, load, next, filePath);
    // b800: the trees not returned are freed here.
    if (failed !== tree) releaseTree(failed);
    if (!retry.rootNode.hasError) {
      releaseTree(tree);
      return { tree: retry, grammar };
    }
    failed = retry;
    text = next;
  }
  if (failed !== tree) releaseTree(failed);
  return { tree, grammar };
}
