/**
 * b1305: the CSS classes, ids and data- attributes of one file. A text scanner, no grammar: these names cross languages
 * (a rule in .css, class="..." in html, HTML inside JS strings, classList and dataset in JS), so one reader covers all.
 * `proven` = a rename may edit it: the place can only be this name. Anything built from parts, or cut off, is not proven
 * and has `part`. A missed place is better than a wrong proven one.
 */
import { HOLE, jsStringText, readJsText, type JsString, type JsText } from './jsText';

export type WebNameType = 'class' | 'id' | 'data';

export interface WebNameSite {
  /** The full name without its sign: `ad-box`, `data-ad-id`. With `part`: only the known part of it. */
  name: string;
  /** 'any': a part of a built name in a string that says nothing about what the name is for. */
  type: WebNameType | 'any';
  /** 1-based, at the first character of `written`. */
  line: number;
  column: number;
  /** 0-based offset of `written` in the text. */
  offset: number;
  /** The characters in the file: `adId` for `dataset.adId`, else the name. */
  written: string;
  /** What proves it, or where it was seen: `selector`, `class=`, `classList.add`, `dataset`, ... */
  via: string;
  proven: boolean;
  /** Which end of a built name `name` is. */
  part?: 'start' | 'middle' | 'end';
}

export interface WebNameScan {
  sites: WebNameSite[];
  /** True when the character is JS code, not text: an identifier there is no web name. */
  isCode(offset: number): boolean;
}

export type WebTextKind = 'css' | 'scss' | 'html' | 'php' | 'js' | 'jsx';

const KINDS: Record<WebTextKind, string[]> = {
  css: ['.css'],
  scss: ['.scss', '.less'],
  html: ['.html', '.htm', '.vue', '.svelte', '.tpl', '.twig', '.ejs', '.hbs'],
  php: ['.php'],
  js: ['.ts', '.mts', '.cts'],
  jsx: ['.js', '.mjs', '.cjs', '.jsx', '.tsx'],
};
const KIND_OF_EXT = new Map((Object.keys(KINDS) as WebTextKind[]).flatMap((k) => KINDS[k].map((e) => [e, k] as const)));

/** The extensions this scanner reads. */
export const WEB_NAME_EXTENSIONS: readonly string[] = [...KIND_OF_EXT.keys()];

/** Which reader a file needs, by its extension; undefined when this scanner does not read it. */
export function webTextKind(rel: string): WebTextKind | undefined {
  const dot = rel.lastIndexOf('.');
  return dot < 0 ? undefined : KIND_OF_EXT.get(rel.slice(dot).toLowerCase());
}

/** `data-ad-id` as `dataset` writes it: `adId`. */
export function datasetNameOf(dataName: string): string {
  return dataName.replace(/^data-/, '').replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

const dataNameOf = (key: string): string => `data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

const NAME = '-?(?:[A-Za-z_\\u0080-\\uffff]|--)[\\w\\u0080-\\uffff-]*';
const WHOLE_NAME = new RegExp(`^${NAME}$`);
const DATA_NAME = /^data-[\w-]*[\w]$/;
/** Attributes whose value is one or more ids. */
const ID_REF = /^(?:for|htmlfor|aria-(?:labelledby|controls|describedby|owns|activedescendant|details|errormessage|flowto))$/;
/** A template tag, `{x}` or `%s` in an attribute value: its text is not known here. */
const VALUE_HOLE = /\{\{[^]*?\}\}|\{%[^]*?%\}|\$?\{[^{}]*\}|%[sd]/g;

const holes = (m: string): string => HOLE.repeat(m.length);
const spaces = (m: string): string => ' '.repeat(m.length);

/** How the two ends of a text meet their surroundings: open = more text of the same value may follow there. */
interface Ends {
  openStart?: boolean;
  openEnd?: boolean;
}

interface Attr {
  name: string;
  at: number;
  /** A hole touches the name, so it is only a part of it. */
  built?: Attr['builtPart'];
  builtPart?: 'start' | 'end';
  /** Offsets of the value without its quotes; `closed` is false when the text ends before the value does. */
  value?: { from: number; to: number; closed: boolean };
}

/** Offset just after the `}` that closes the `{` at `i`, strings jumped over; -1 when none. */
function braceEnd(s: string, i: number, js?: JsText): number {
  let depth = 0;
  for (let k = i; k < s.length; k++) {
    const str = js?.byOpen.get(k);
    if (str) k = str.after - 1;
    else if (s[k] === '{') depth++;
    else if (s[k] === '}' && --depth === 0) return k + 1;
  }
  return -1;
}

/** The attributes of a tag from `i` on, to its `>` (`end` 'tag'), the end of the text ('text') or something else ('bad'). */
function readAttrs(s: string, i: number): { attrs: Attr[]; next: number; end: 'tag' | 'text' | 'bad' } {
  const attrs: Attr[] = [];
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (c === '>') return { attrs, next: i + 1, end: 'tag' };
    if (c === '<') return { attrs, next: i, end: 'bad' };
    if (c === '{') {
      const to = braceEnd(s, i);
      if (to < 0) return { attrs, next: i + 1, end: 'bad' };
      i = to;
      continue;
    }
    if (/[\s/"'=\u0001}]/.test(c)) {
      i++;
      continue;
    }
    const at = i;
    while (i < n && !/[\s"'<>/=\u0001{]/.test(s[i])) i++;
    const attr: Attr = { name: s.slice(at, i), at };
    if (s[i] === HOLE || s[i] === '{' || i === n) attr.builtPart = 'start';
    else if (s[at - 1] === HOLE && attr.name.startsWith('-')) attr.builtPart = 'end';
    attrs.push(attr);
    let k = i;
    while (k < n && /\s/.test(s[k])) k++;
    if (s[k] !== '=') continue;
    k++;
    while (k < n && /\s/.test(s[k])) k++;
    if (s[k] === '"' || s[k] === "'") {
      const to = s.indexOf(s[k], k + 1);
      attr.value = { from: k + 1, to: to < 0 ? n : to, closed: to >= 0 };
      i = to < 0 ? n : to + 1;
    } else if (s[k] === '{') {
      const to = braceEnd(s, k);
      if (to < 0) return { attrs, next: k + 1, end: 'bad' };
      i = to;
    } else {
      i = k;
      while (i < n && !/[\s"'<>]/.test(s[i])) i++;
      attr.value = { from: k, to: i, closed: i < n };
    }
  }
  return { attrs, next: n, end: 'text' };
}

interface CallArg {
  str: JsString;
  arg: number;
  ends: Ends;
}

/**
 * The strings that are an argument of the call whose `(` is at `open`: alone, in a `+` chain, or a branch of `? :`.
 * A string inside another call, an array or a comparison is left out: it may be something else.
 */
function callStrings(js: JsText, open: number): CallArg[] {
  const { code } = js;
  const found: (CallArg & { prev: string; next: string })[] = [];
  const notPure = new Set<number>();
  let arg = 0;
  let depth = 0;
  let prev = '(';
  for (let i = open + 1; i < code.length; i++) {
    const c = code[i];
    if (c <= ' ' && c !== HOLE) continue;
    const str = js.byOpen.get(i);
    if (str) {
      const m = /^\s*([^\s])/.exec(code.slice(str.after, str.after + 200));
      if (depth === 0) found.push({ str, arg, ends: {}, prev, next: m ? m[1] : '' });
      i = str.after - 1;
      prev = '"';
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0) {
      if (c === ',') arg++;
      else if (c === ';') break;
      else if ('?:=<>&|'.includes(c) && code[i + 1] !== '.') notPure.add(arg);
    }
    prev = c;
  }
  return found.filter((f) => {
    const inChain = f.prev === '+' || f.next === '+';
    if (inChain && notPure.has(f.arg)) return false;
    f.ends = { openStart: f.prev === '+', openEnd: f.next === '+' };
    const okStart = '(,+'.includes(f.prev) || (f.prev === '?' && f.next === ':') || f.prev === ':';
    const okEnd = f.next !== '' && (',)+'.includes(f.next) || (f.next === ':' && f.prev === '?'));
    return okStart && okEnd;
  });
}

const CALL_HEAD = (names: string): RegExp =>
  new RegExp(`${names}\\s*(?:<[^()<>]*(?:<[^()<>]*>)?[^()<>]*>)?\\s*(?:\\?\\.\\s*)?\\(`, 'g');
const CLASS_LIST = CALL_HEAD('\\bclassList\\s*[?!]?\\.\\s*(add|remove|toggle|contains|replace)');
const METHODS = CALL_HEAD(
  '\\.\\s*(querySelectorAll|querySelector|closest|matches|getElementById|getElementsByClassName|setAttribute|getAttribute|' +
    'hasAttribute|removeAttribute|toggleAttribute|addClass|removeClass|toggleClass|hasClass)',
);
const DOLLAR = /(?<![\w$.])(?:\$\$?|jQuery)\s*\(/g;

/** Every class, id and data- name in one file: where, how it was recognised, proven or not. Offsets are those of `text`. */
export function scanWebNames(rel: string, text: string): WebNameScan {
  const byOffset = new Map<number, Omit<WebNameSite, 'line' | 'column'>>();
  const codes: { from: number; code: string }[] = [];

  const add = (type: WebNameSite['type'], offset: number, name: string, via: string, part?: WebNameSite['part'], written = name): void => {
    const had = byOffset.get(offset);
    if (had && (had.proven || part !== undefined)) return;
    byOffset.set(offset, { name, type, offset, written, via, proven: part === undefined, ...(part && { part }) });
  };
  const addData = (offset: number, name: string, via: string, part?: WebNameSite['part']): void => {
    if (part ? name.startsWith('data-') : DATA_NAME.test(name)) add('data', offset, name, via, part);
  };

  /** The parts of a name that is cut by holes; `openStart` / `openEnd`: the name also goes on past that end. */
  const addParts = (type: WebNameSite['type'], token: string, base: number, via: string, ends: Ends): void => {
    // a part of one letter or of dashes only says nothing: `e` would match half of all names
    for (const m of token.matchAll(/[\w\u0080-￿-]{2,}/g)) {
      if (!/[A-Za-z0-9\u0080-￿]/.test(m[0])) continue;
      const left = m.index > 0 || ends.openStart === true;
      const right = m.index + m[0].length < token.length || ends.openEnd === true;
      add(type, base + m.index, m[0], via, left && right ? 'middle' : left ? 'end' : 'start');
    }
  };

  /** A space-separated list of names. */
  const addList = (type: WebNameType, s: string, base: number, via: string, ends: Ends): void => {
    const masked = s.replace(VALUE_HOLE, holes);
    for (const m of masked.matchAll(/[^\s]+/g)) {
      const openStart = ends.openStart === true && m.index === 0;
      const openEnd = ends.openEnd === true && m.index + m[0].length === masked.length;
      if (openStart || openEnd || m[0].includes(HOLE)) addParts(type, m[0], base + m.index, via, { openStart, openEnd });
      else if (WHOLE_NAME.test(m[0])) add(type, base + m.index, m[0], via);
    }
  };

  /** One attribute and its value. `component`: a JSX tag like <Tabs>, whose `id` prop may be anything. */
  const addAttr = (name: string, value: string | undefined, base: number, ends: Ends, component = false): void => {
    if (value === undefined) return;
    const n = name.toLowerCase();
    if (n === 'class' || n === 'classname') addList('class', value, base, 'class=', ends);
    else if (component) return;
    else if (n === 'id') addList('id', value, base, 'id=', ends);
    else if (ID_REF.test(n)) addList('id', value, base, `${n}=`, ends);
    else if ((n === 'href' || n === 'xlink:href') && value.startsWith('#') && !ends.openStart) {
      addList('id', value.slice(1), base + 1, 'href=', ends);
    }
  };

  const addAttrs = (s: string, base: number, attrs: Attr[]): void => {
    for (const a of attrs) {
      addData(base + a.at, a.name, 'attribute', a.builtPart);
      if (!a.value || a.builtPart === 'end') continue;
      const value = s.slice(a.value.from, a.value.to);
      addAttr(a.name, value, base + a.value.from, { openEnd: !a.value.closed });
      if (a.value.closed && /^on[a-z]+$/i.test(a.name)) scanJs(value, base + a.value.from, false, false);
    }
  };

  /** `nested`: scss/less, where `&-x` adds to the parent's name. */
  const scanSelector = (s: string, base: number, via: string, ends: Ends, nested = false): void => {
    const n = s.length;
    const nameAt = new RegExp(NAME, 'y');
    let i = 0;
    if (ends.openStart) i = /^[^[\].#]*\]/.exec(s)?.[0].length ?? 0;
    while (i < n) {
      const c = s[i];
      if (c === '\\') {
        i += 2;
      } else if (c === '"' || c === "'") {
        const to = s.indexOf(c, i + 1);
        i = to < 0 ? n : to + 1;
      } else if (c === '[') {
        const m = /\[\s*([\w:-]*)(\s*([~^$*|]?=)\s*(?:"([^"]*)("?)|'([^']*)('?)|([^\]\s"']*)))?/y;
        m.lastIndex = i;
        const g = m.exec(s)!;
        const at = base + i + g[0].indexOf(g[1], 1);
        const next = s[i + g[0].length];
        const whole = g[3] !== undefined || (next !== undefined && next !== HOLE);
        if (g[1] !== '') addData(at, g[1], via, whole ? undefined : 'start');
        const value = g[4] ?? g[6] ?? g[8];
        if (value !== undefined && g[3] !== undefined) {
          const from = base + i + g[0].length - (g[5] ?? g[7] ?? '').length - value.length;
          const cut = g[8] === undefined ? (g[5] ?? g[7]) === '' : i + g[0].length === n;
          const exact = g[3] === '=' || g[3] === '~=';
          const open = { openStart: !exact && g[3] !== '^=' && g[3] !== '|=', openEnd: cut || (!exact && g[3] !== '$=') };
          addAttr(g[1], value, from, open);
        }
        i += g[0].length;
        const close = s.indexOf(']', i);
        if (close >= 0 && !/[[.#]/.test(s.slice(i, close))) i = close + 1;
      } else if (c === '.' || c === '#') {
        const type = c === '.' ? 'class' : 'id';
        nameAt.lastIndex = i + 1;
        let to = i + 1 + (nameAt.exec(s)?.[0].length ?? 0);
        if (s[to] === HOLE) {
          while (to < n && /[\w\u0080-￿\u0001-]/.test(s[to])) to++;
          addParts(type, s.slice(i + 1, to), base + i + 1, via, { openEnd: ends.openEnd && to === n });
        } else if (to > i + 1 && s[to] !== '\\' && !(nested && s[to] === '(')) {
          add(type, base + i + 1, s.slice(i + 1, to), via, ends.openEnd && to === n ? 'start' : undefined);
        }
        i = Math.max(to, i + 1);
      } else if (c === '&' && nested) {
        const m = /^&([\w-]+)/.exec(s.slice(i, i + 200));
        if (m) add('any', base + i + 1, m[1], 'nested selector', 'end');
        i += m ? m[0].length : 1;
      } else i++;
    }
  };

  const scanCss = (src: string, base: number, nested: boolean): void => {
    // same length each time: comments and url() out, interpolations as holes
    let s = src.replace(/\/\*[^]*?(?:\*\/|$)|\burl\(\s*[^"')]*\)/g, spaces);
    if (nested) {
      s = s.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\/[^\n]*/g, (m) => (m[0] === '/' ? spaces(m) : m));
    }
    // #{...} / @{...} (scss, less; also met in a .css file that a build step fills): the text is not known here
    s = s.replace(/[#@]\{[^{}]*\}/g, holes);
    const flat = s.replace(/"(?:[^"\\\n]|\\[^])*"|'(?:[^'\\\n]|\\[^])*'/g, holes);
    let from = 0;
    for (const m of flat.matchAll(/[{};]/g)) {
      const start = from + /^\s*/.exec(flat.slice(from, m.index))![0].length;
      const part = s.slice(start, m.index);
      from = m.index + 1;
      const rule = /^@([\w-]+)/.exec(part);
      if (m[0] === '{') {
        if (!rule) scanSelector(part, base + start, 'selector', {}, nested);
        else if (/^(?:at-root|nest|scope)$/.test(rule[1])) {
          scanSelector(part.slice(rule[0].length), base + start + rule[0].length, 'selector', {}, nested);
        }
        continue;
      }
      if (rule?.[1] === 'extend') scanSelector(part.slice(7), base + start + 7, '@extend', {}, nested);
      for (const a of part.matchAll(/\battr\(\s*(data-[\w-]+)/g)) {
        addData(base + start + a.index + a[0].length - a[1].length, a[1], 'attr()');
      }
    }
  };

  /** Tags, attributes and <style>/<script> sections. `file`: the text is the file itself, not a string in code. */
  const scanHtml = (s: string, base: number, file: boolean): void => {
    const tag = /<!--|<([A-Za-z][\w:.-]*)(?=[\s/>\u0001]|$)/g;
    for (let m = tag.exec(s); m; m = tag.exec(s)) {
      if (m[1] === undefined) {
        const end = s.indexOf('-->', m.index + 4);
        if (end < 0) return;
        tag.lastIndex = end + 3;
        continue;
      }
      const { attrs, next, end } = readAttrs(s, m.index + m[0].length);
      addAttrs(s, base, attrs);
      tag.lastIndex = next;
      const name = m[1].toLowerCase();
      if (end !== 'tag' || (name !== 'style' && name !== 'script')) continue;
      const close = new RegExp(`</${name}`, 'gi');
      close.lastIndex = next;
      const to = close.exec(s)?.index ?? s.length;
      const valueOf = (attr: string): string => {
        const v = attrs.find((a) => a.name.toLowerCase() === attr)?.value;
        return v ? s.slice(v.from, v.to).toLowerCase() : '';
      };
      const section = s.slice(next, to);
      if (name === 'style') scanCss(section, base + next, /^(?:scss|less)$/.test(valueOf('lang')));
      else if (/^(?:|module|.*(?:java|ecma|type)script|text\/babel)$/.test(valueOf('type'))) scanJs(section, base + next, file, true);
      else if (/template|html/.test(valueOf('type'))) scanHtml(section, base + next, false);
      tag.lastIndex = to;
    }
  };

  /** A string of code that may hold HTML, or the rest of a tag another string began. */
  const scanMarkup = (s: string, base: number, ends: Ends): void => {
    if (s.includes('=')) {
      const rest = ends.openStart ? /^[^<>"'=]*["'](?=[\s/>])/.exec(s) : null;
      if (rest || /^\s*[\w:-]+= ?["']/.test(s)) {
        const at = rest ? rest[0].length : 0;
        const { attrs, end } = readAttrs(s, at);
        // without its `>` nothing says this is a tag (it may be SQL): then only names no other language has
        if (end === 'tag') addAttrs(s, base, attrs);
        else if (end === 'text') addAttrs(s, base, attrs.filter((a) => a.name === 'class' || a.name.startsWith('data-')));
      }
    }
    if (s.includes('<')) scanHtml(s, base, false);
    const open = ends.openEnd ? '|$' : '';
    for (const m of s.matchAll(new RegExp(`[A-Za-z_][\\w-]*[-_](?=\\u0001${open})`, 'g'))) {
      if (!/[\w-]/.test(s[m.index - 1] ?? '')) add('any', base + m.index, m[0], 'built name', 'start');
    }
    for (const m of s.matchAll(new RegExp(`(?<=\\u0001${ends.openStart ? '|^' : ''})[-_][\\w-]*[A-Za-z0-9](?!\\u0001)`, 'g'))) {
      add('any', base + m.index, m[0], 'built name', 'end');
    }
  };

  /** JSX tags in code. A tag that is not read to its `>` is dropped: it was a comparison or a type. */
  const scanJsx = (js: JsText, valueOf: (str: JsString) => string, base: number): void => {
    const { code } = js;
    // b1382: after a name or `)` / `]`, `<` is a comparison or a type argument; after a word that starts an expression it is JSX
    const tag = /(?:(?<![\w$)\]]\s*)|(?<=(?<![\w$.])(?:return|yield|await|default|case|else|do|throw|typeof|void|delete|in|of)\s*))<([A-Za-z][\w.:-]*)(?=[\s/>])/g;
    for (let m = tag.exec(code); m; m = tag.exec(code)) {
      const attrs: { at: number; name: string; str?: JsString }[] = [];
      let i = m.index + m[0].length;
      let ok = false;
      for (;;) {
        while (i < code.length && /\s/.test(code[i])) i++;
        if (code[i] === '>' || (code[i] === '/' && code[i + 1] === '>')) {
          ok = true;
          break;
        }
        if (code[i] === '{') {
          i = braceEnd(code, i, js);
          if (i < 0) break;
          continue;
        }
        const name = /^[A-Za-z_][\w:.-]*/.exec(code.slice(i, i + 200));
        if (!name) break;
        const attr: (typeof attrs)[number] = { at: i, name: name[0] };
        attrs.push(attr);
        i += name[0].length;
        const eq = /^\s*=\s*/.exec(code.slice(i, i + 200));
        if (!eq) continue;
        i += eq[0].length;
        attr.str = js.byOpen.get(i);
        if (attr.str) i = attr.str.after;
        else if (code[i] === '{') {
          const to = braceEnd(code, i, js);
          if (to < 0) break;
          const inner = i + 1 + /^\s*/.exec(code.slice(i + 1, to))![0].length;
          const str = js.byOpen.get(inner);
          if (str && code.slice(str.after, to).trim() === '}') attr.str = str;
          i = to;
        } else break;
      }
      if (!ok) continue;
      const component = /^[A-Z]|\./.test(m[1]);
      for (const a of attrs) {
        addData(base + a.at, a.name, 'attribute');
        if (a.str) addAttr(a.name, valueOf(a.str), base + a.str.start, {}, component);
      }
    }
  };

  const scanJs = (s: string, base: number, track: boolean, jsx: boolean): void => {
    const js = readJsText(s);
    const { code } = js;
    if (track) codes.push({ from: base, code });
    const known = new Set<JsString>();
    const valueOf = (str: JsString): string => jsStringText(s, str);

    const selector = (a: CallArg, via: string): void => {
      const value = valueOf(a.str);
      if (/^\s*</.test(value)) return; // $('<div class="x">') makes an element
      if (via === 'matches' && /^[\w-]+\.\w+$/.test(value)) return; // may be a file name, not tag.class
      known.add(a.str);
      scanSelector(value, base + a.str.start, via, a.ends);
    };
    for (const m of code.matchAll(CLASS_LIST)) {
      for (const a of callStrings(js, m.index + m[0].length - 1)) {
        if (a.arg > 0 && (m[1] === 'toggle' || m[1] === 'contains')) continue;
        known.add(a.str);
        addList('class', valueOf(a.str), base + a.str.start, `classList.${m[1]}`, a.ends);
      }
    }
    for (const m of code.matchAll(METHODS)) {
      const args = callStrings(js, m.index + m[0].length - 1);
      const first = args.filter((a) => a.arg === 0);
      if (/^(?:querySelector|closest|matches)/.test(m[1])) first.forEach((a) => selector(a, m[1]));
      else if (/Attribute$/.test(m[1])) {
        for (const a of first) {
          const name = valueOf(a.str);
          const part = a.ends.openEnd || /\u0001$/.test(name) ? 'start' : undefined;
          if (!a.ends.openStart && !/\u0001./.test(name)) addData(base + a.str.start, name.replace(/\u0001+$/, ''), m[1], part);
        }
        if (m[1] !== 'setAttribute' || first.length !== 1 || first[0].ends.openEnd) continue;
        for (const a of args.filter((x) => x.arg === 1)) {
          known.add(a.str);
          addAttr(valueOf(first[0].str), valueOf(a.str), base + a.str.start, a.ends);
        }
      } else {
        const type = m[1] === 'getElementById' ? 'id' : 'class';
        for (const a of first) {
          known.add(a.str);
          addList(type, valueOf(a.str), base + a.str.start, m[1], a.ends);
        }
      }
    }
    for (const m of code.matchAll(DOLLAR)) {
      for (const a of callStrings(js, m.index + m[0].length - 1)) if (a.arg === 0) selector(a, m[0].replace(/\W+$/, '') || '$');
    }
    for (const m of code.matchAll(/\.\s*className\s*(\+?)=\s*(?=["'`])/g)) {
      const str = js.byOpen.get(m.index + m[0].length);
      const next = str && /^[^\S\n]*([^])/.exec(code.slice(str.after, str.after + 200))?.[1];
      if (!str || (next !== undefined && !';,)}\n+\r'.includes(next))) continue;
      known.add(str);
      addList('class', valueOf(str), base + str.start, 'className', { openStart: m[1] === '+', openEnd: next === '+' });
    }
    for (const m of code.matchAll(/\bdataset\s*[?!]?\.\s*([A-Za-z_$][\w$]*)/g)) {
      add('data', base + m.index + m[0].length - m[1].length, dataNameOf(m[1]), 'dataset', undefined, m[1]);
    }
    for (const m of code.matchAll(/\bdataset\s*(?:\?\.\s*)?\[\s*(?=["'`])/g)) {
      const str = js.byOpen.get(m.index + m[0].length);
      const key = str && valueOf(str);
      if (str && key && /^[\w$-]+$/.test(key) && /^\s*\]/.test(code.slice(str.after, str.after + 50))) {
        known.add(str);
        add('data', base + str.start, dataNameOf(key), 'dataset', undefined, key);
      }
    }
    // const { adId } = el.dataset: the key is the attribute, but it is often a local name as well
    for (const m of code.matchAll(/\{([^{}]*)\}\s*=\s*[\w$.()\s]*\bdataset\b/g)) {
      for (const k of m[1].matchAll(/(?<=^|,)\s*([A-Za-z_$][\w$]*)/g)) {
        const offset = base + m.index + 1 + k.index + k[0].length - k[1].length;
        if (!byOffset.has(offset)) {
          byOffset.set(offset, { name: dataNameOf(k[1]), type: 'data', offset, written: k[1], via: 'dataset destructured', proven: false });
        }
      }
    }
    if (jsx) scanJsx(js, valueOf, base);

    for (const str of js.strings) {
      if (known.has(str)) continue;
      const value = valueOf(str);
      if (str.quote === '`' && /(?:^|[^\w$.])css\s*$/.test(code.slice(Math.max(0, str.open - 12), str.open))) {
        scanCss(value, base + str.start, true);
        continue;
      }
      const ends = {
        openStart: /\+\s*$/.test(code.slice(Math.max(0, str.open - 100), str.open)),
        openEnd: /^\s*\+/.test(code.slice(str.after, str.after + 100)),
      };
      if (ends.openStart || ends.openEnd || /[\u0001=<]/.test(value)) scanMarkup(value, base + str.start, ends);
    }
  };

  const scanPhp = (s: string, base: number): void => {
    const js = readJsText(s, true);
    for (const str of js.strings) {
      const raw = jsStringText(s, str);
      const value = str.quote === "'" ? raw : raw.replace(/\{\$[^{}]*\}|\$\w+(?:->\w+|\[[^\]]*\])*/g, holes);
      const ends = {
        openStart: /\.\s*$/.test(js.code.slice(Math.max(0, str.open - 100), str.open)),
        openEnd: /^\s*\./.test(js.code.slice(str.after, str.after + 100)),
      };
      scanMarkup(value, base + str.start, ends);
    }
  };

  const kind = webTextKind(rel);
  if (kind === 'css' || kind === 'scss') scanCss(text, 0, kind === 'scss');
  else if (kind === 'js' || kind === 'jsx') scanJs(text, 0, true, kind === 'jsx');
  else if (kind !== undefined) {
    if (kind === 'php') for (const m of text.matchAll(/<\?(?:php\b|=)([^]*?)(?:\?>|$)/g)) scanPhp(m[1], m.index + m[0].indexOf(m[1], 3 - 1));
    scanHtml(text.replace(/<\?[^]*?(?:\?>|$)|<%[^]*?%>/g, holes), 0, true);
  }

  const sites: WebNameSite[] = [];
  let line = 1;
  let lineStart = 0;
  for (const site of [...byOffset.values()].sort((a, b) => a.offset - b.offset)) {
    for (let nl = text.indexOf('\n', lineStart); nl >= 0 && nl < site.offset; nl = text.indexOf('\n', lineStart)) {
      line++;
      lineStart = nl + 1;
    }
    sites.push({ ...site, line, column: site.offset - lineStart + 1 });
  }
  return {
    sites,
    isCode: (offset) => {
      const part = codes.find((c) => offset >= c.from && offset < c.from + c.code.length);
      return part !== undefined && part.code[offset - part.from] !== HOLE && part.code[offset - part.from] !== ' ';
    },
  };
}
