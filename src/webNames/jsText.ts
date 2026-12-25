/**
 * b1305: splits JS/TS text (or the code of a PHP block) into code and strings without a grammar, because the same reader
 * must work for a .ts file, a <script> section and an onclick="..." value. Every offset of the input is kept.
 */

/** Stands for text whose value is not known here: a `${...}` hole, an escape, the content of a string in `code`. */
export const HOLE = '\u0001';

export interface JsString {
  /** Offset of the opening quote. */
  open: number;
  /** Content, without the quotes. */
  start: number;
  end: number;
  /** Offset just after the closing quote. */
  after: number;
  quote: string;
  /** `${...}` parts, from the `$` to just after the `}`. */
  holes: { from: number; to: number }[];
}

export interface JsText {
  /** The input with comments as spaces and the text of strings and regexes as HOLE; same length, hole code stays. */
  code: string;
  strings: JsString[];
  /** The strings by the offset of their opening quote. */
  byOpen: Map<number, JsString>;
}

const REGEX_AFTER = '(,=:[!&|?{;+*~^%';
const REGEX_AFTER_WORD = /(?:^|[^\w$.])(?:return|typeof|case|of|in|do|else|yield|await|void|delete)$/;

/** End (offset after the closing `/`) of a regex literal that starts at `i`; -1 when it does not close on its line. */
function regexEnd(s: string, i: number): number {
  let inClass = false;
  for (let k = i + 1; k < s.length; k++) {
    const c = s[k];
    if (c === '\n') return -1;
    if (c === '\\') k++;
    else if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) return k + 1;
  }
  return -1;
}

/** Offset of the quote that closes the string opened at `open`; -1 when none (a JS string stays on its line). */
function quoteEnd(s: string, open: number, multiLine: boolean): number {
  const q = s[open];
  for (let k = open + 1; k < s.length; k++) {
    const c = s[k];
    if (c === q) return k;
    if (c === '\\') k++;
    else if (c === '\n' && !multiLine) return -1;
  }
  return -1;
}

/** `php`: the text is PHP code: strings may span lines, `#` is a comment, there are heredocs, no templates or regexes. */
export function readJsText(s: string, php = false): JsText {
  const out: string[] = [];
  const strings: JsString[] = [];
  const n = s.length;
  let i = 0;
  let last = '';
  let lastAt = -1;

  const add = (open: number, start: number, end: number, after: number, quote: string): JsString => {
    const str: JsString = { open, start, end, after, quote, holes: [] };
    strings.push(str);
    last = '"';
    return str;
  };
  const regexHere = (): boolean => {
    if (last === '' || REGEX_AFTER.includes(last)) return true;
    if (last === '>') return s[lastAt - 1] === '=';
    return /[a-z]/.test(last) && REGEX_AFTER_WORD.test(s.slice(Math.max(0, lastAt - 10), lastAt + 1));
  };

  /** Reads a template literal from its opening backtick; a template that never closes runs to the end of the text. */
  const template = (): void => {
    const str = add(i, i + 1, n, n, '`');
    out.push('`');
    i++;
    let from = i;
    while (i < n) {
      const c = s[i];
      if (c === '\\') {
        i = Math.min(n, i + 2);
      } else if (c === '`') {
        out.push(HOLE.repeat(i - from), '`');
        str.end = i;
        str.after = ++i;
        last = '"';
        return;
      } else if (c === '$' && s[i + 1] === '{') {
        out.push(HOLE.repeat(i - from + 1), '{');
        const hole = { from: i, to: n };
        str.holes.push(hole);
        i += 2;
        last = '{';
        code(true);
        if (i < n) {
          out.push('}');
          i++;
        }
        hole.to = i;
        from = i;
      } else i++;
    }
    out.push(HOLE.repeat(n - from));
  };

  /** Reads code to the end of the text, or (inside a hole) to its closing `}`, which stays unread. */
  const code = (inHole: boolean): void => {
    let from = i;
    let depth = 0;
    const blank = (to: number, fill: string): void => {
      out.push(s.slice(from, i), fill.repeat(to - i));
      i = to;
      from = to;
    };
    while (i < n) {
      const c = s[i];
      if (c === '"' || c === "'") {
        const end = quoteEnd(s, i, php);
        if (end >= 0) {
          add(i, i + 1, end, end + 1, c);
          out.push(s.slice(from, i + 1), HOLE.repeat(end - i - 1), c);
          i = end + 1;
          from = i;
          continue;
        }
      } else if (c === '`' && !php) {
        out.push(s.slice(from, i));
        template();
        from = i;
        continue;
      } else if ((c === '/' && s[i + 1] === '/') || (php && c === '#' && s[i + 1] !== '[')) {
        const nl = s.indexOf('\n', i);
        blank(nl < 0 ? n : nl, ' ');
        continue;
      } else if (c === '/' && s[i + 1] === '*') {
        const end = s.indexOf('*/', i + 2);
        blank(end < 0 ? n : end + 2, ' ');
        continue;
      } else if (c === '/' && !php && regexHere()) {
        const end = regexEnd(s, i);
        if (end > 0) {
          blank(end, HOLE);
          last = '"';
          continue;
        }
      } else if (php && c === '<' && s.startsWith('<<<', i)) {
        const m = /^<<<[ \t]*(["']?)(\w+)\1[^\n]*\n/.exec(s.slice(i, i + 200));
        const close = m && new RegExp(`^[ \\t]*${m[2]}\\b`, 'm').exec(s.slice(i + m[0].length));
        if (m && close) {
          const start = i + m[0].length;
          add(i, start, start + close.index, start + close.index, m[1] === "'" ? "'" : '"');
          blank(start + close.index + close[0].length, HOLE);
          continue;
        }
      } else if (c === '{') depth++;
      else if (c === '}') {
        if (inHole && depth === 0) break;
        depth--;
      }
      if (c > ' ') {
        last = c;
        lastAt = i;
      }
      i++;
    }
    out.push(s.slice(from, i));
  };

  code(false);
  return { code: out.join(''), strings, byOpen: new Map(strings.map((x) => [x.open, x])) };
}

/** `cond ? ' x' : ''`: each value is empty or starts with a space, so the name before the hole ends there. */
const SPACED_HOLE = /^\$\{[^:?]*(?:\?\.[^:?]*)*\?\s*(['"`])(?:\s[^'"`$\\]*)?\1\s*:\s*(['"`])(?:\s[^'"`$\\]*)?\2\s*\}$/;

/**
 * The content of a string, same length: holes and escapes are HOLE, `\n` and friends are spaces, an escaped quote is a
 * space and the quote. A hole that can only add a space or nothing (SPACED_HOLE) starts with a space.
 */
export function jsStringText(s: string, str: JsString): string {
  let text = '';
  let at = str.start;
  for (const h of str.holes) {
    const src = s.slice(h.from, h.to);
    const spaced = SPACED_HOLE.test(src) && !src.includes('=>');
    text += `${s.slice(at, h.from)}${spaced ? ' ' : HOLE}${HOLE.repeat(h.to - h.from - 1)}`;
    at = h.to;
  }
  text += s.slice(at, str.end);
  if (!text.includes('\\')) return text;
  return text.replace(/\\(?:u\{[^}]*\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[^])/g, (e) =>
    /^\\[ntr\n]$/.test(e) ? '  ' : /^\\["'`]$/.test(e) ? ` ${e[1]}` : HOLE.repeat(e.length),
  );
}
