// A tiny scanner for what the resolver needs of a Java file: its package and the types declared at the top level. Not a
// parse (the pack parses nothing itself): one pass over the text that skips comments, string and char literals and text
// blocks, counts braces and reads the words at depth 0. A Java file is one compilation unit, so at depth 0 only
// `package`, `import`, annotations and type declarations exist; `class` after a '.' is a class literal (`@A(B.class)`).

export interface JavaFacts {
  /** The package of the `package` declaration, '' for the default package. */
  pkg: string;
  /** Types declared at the top level (class, interface, enum, record, @interface), in text order. */
  types: string[];
}

const isIdentStart = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c > 127;
const isIdentPart = (c: number): boolean => isIdentStart(c) || (c >= 48 && c <= 57);

/** The index just after the string, char literal or text block that starts at `i` (a line end ends an unterminated one). */
function skipLiteral(text: string, i: number): number {
  const quote = text[i];
  if (quote === '"' && text.startsWith('"""', i)) {
    for (let j = i + 3; j < text.length; j++) {
      if (text[j] === '\\') j++;
      else if (text.startsWith('"""', j)) return j + 3;
    }
    return text.length;
  }
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === quote) return j + 1;
    else if (text[j] === '\n') return j;
  }
  return text.length;
}

/** The index of the first identifier after `i` (blanks and comments skipped) and the identifier; null when something else comes first. */
function nextIdentifier(text: string, i: number): { name: string; end: number } | null {
  let j = i;
  for (;;) {
    while (j < text.length && /\s/.test(text[j])) j++;
    if (text.startsWith('//', j)) { while (j < text.length && text[j] !== '\n') j++; continue; }
    if (text.startsWith('/*', j)) { const e = text.indexOf('*/', j + 2); j = e < 0 ? text.length : e + 2; continue; }
    break;
  }
  if (j >= text.length || !isIdentStart(text.charCodeAt(j))) return null;
  let e = j + 1;
  while (e < text.length && isIdentPart(text.charCodeAt(e))) e++;
  return { name: text.slice(j, e), end: e };
}

export function scanJava(text: string): JavaFacts {
  const types: string[] = [];
  let pkg = '';
  let depth = 0;
  let prev = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const code = text.charCodeAt(i);
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? text.length : e + 2; continue; }
    if (c === '"' || c === "'") { i = skipLiteral(text, i); prev = c; continue; }
    if (c === '{') { depth++; prev = c; i++; continue; }
    if (c === '}') { depth = Math.max(0, depth - 1); prev = c; i++; continue; }
    if (isIdentStart(code)) {
      let e = i + 1;
      while (e < text.length && isIdentPart(text.charCodeAt(e))) e++;
      const word = text.slice(i, e);
      if (depth === 0 && prev !== '.') {
        if (word === 'package' && pkg === '') {
          const semi = text.indexOf(';', e);
          const name = text.slice(e, semi < 0 ? text.length : semi).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/\s+/g, '');
          if (/^[\w$.]+$/.test(name)) pkg = name;
        } else if (word === 'class' || word === 'interface' || word === 'enum') {
          const next = nextIdentifier(text, e);
          if (next) types.push(next.name);
        } else if (word === 'record') {
          const next = nextIdentifier(text, e);
          if (next && /^\s*[(<]/.test(text.slice(next.end, next.end + 20))) types.push(next.name);
        }
      }
      prev = text[e - 1];
      i = e;
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return { pkg, types };
}
