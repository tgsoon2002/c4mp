/**
 * b1305: refs for CSS classes, ids and data- attributes (`.ad-box`, `#main`, `[data-ad-id]`). Reads the text of the
 * files with the Web names scanner; no code scan. Proven places are those the scanner proves; the rest of the same
 * whole word, and parts of built names that may make it, are listed as not proven.
 */
import * as path from 'path';
import { sourceFiles } from '../scan/sourceFiles';
import { normalizeLoneCr } from '../util/text';
import { datasetNameOf, scanWebNames, WEB_NAME_EXTENSIONS, type WebNameSite, type WebNameType } from '../webNames/scanWebNames';
import { queryBaseOf, type QueryBase, type QueryContext } from './context';
import { QueryError } from './errors';
import { readSearchFileBytes, searchExtensions, wordMatcher } from './search';

export interface WebTarget {
  type: WebNameType;
  /** Without its sign: `ad-box`, `main`, `data-ad-id`. */
  name: string;
  /** As written for refs: `.ad-box`, `#main`, `[data-ad-id]`. */
  label: string;
}

export type WebFileSite = WebNameSite & { file: string };

export interface WebNameSites {
  target: WebTarget;
  /** Places a rename may edit: `written` at `offset` of the file (UTF-16 units of the text read as UTF-8). */
  proven: WebFileSite[];
  /** Same word or a part of a built name; `via` 'text' for a plain whole-word match. */
  unproven: WebFileSite[];
  filesSearched: number;
}

export interface WebRefSite {
  file: string;
  line: number;
  column: number;
  kind: 'definition' | 'use';
  via: string;
}

export interface WebRefsResult {
  /** `file` / `line`: the first definition (a css selector), else the first proven use; absent when none is proven. */
  target: { name: string; type: WebNameType; file?: string; line?: number };
  files: number;
  total: number;
  refs: WebRefSite[];
  unproven: WebRefSite[];
}

const NAME = /^-?(?:[A-Za-z_\u0080-￿]|--)[\w\u0080-￿-]*$/;

/** `.x`, `#x` or `[data-x]` (the `]` may be left out); undefined for anything else, which refs reads as code. */
export function webTargetOf(input: string): WebTarget | undefined {
  const t = input.trim();
  const bad = (what: string): never => {
    throw new QueryError('invalid', `"${input}" is not ${what}; a name holds letters, digits, - and _ (refs .ad-box, refs "#main", refs "[data-ad-id]")`);
  };
  if (t.startsWith('[data-')) {
    const name = t.slice(1).replace(/\]$/, '');
    return /^data-[\w-]*\w$/.test(name) ? { type: 'data', name, label: `[${name}]` } : bad('a data- attribute');
  }
  if (t.startsWith('#')) return NAME.test(t.slice(1)) ? { type: 'id', name: t.slice(1), label: t } : bad('an id');
  if (t.startsWith('.') && NAME.test(t.slice(1))) return { type: 'class', name: t.slice(1), label: t };
  return undefined;
}

/** A part of a built name that may make `name`. */
function partFits(site: WebNameSite, name: string): boolean {
  if (site.part === 'start') return name.startsWith(site.name);
  if (site.part === 'end') return name.endsWith(site.name);
  if (site.part === 'middle') return name.includes(site.name);
  return site.name === name;
}

const NAME_CHAR = /[\w\u0080-￿-]/;

/** Every proven and not proven place of one name in the files `search` reads (plus .less), without a code scan. */
export function webNameSitesOf(on: QueryBase | QueryContext, target: WebTarget): WebNameSites {
  const base = queryBaseOf(on);
  const exts = [...new Set([...searchExtensions(), ...WEB_NAME_EXTENSIONS])];
  const files = sourceFiles(base.repoRoot, base.config, exts);
  const needles = [target.name, ...(target.type === 'data' ? [datasetNameOf(target.name)] : [])];
  const words = needles.filter((w) => w !== '').map((w) => [w, wordMatcher(w)] as const);
  const proven: WebFileSite[] = [];
  const unproven: WebFileSite[] = [];
  let filesSearched = 0;
  for (const rel of files) {
    const got = readSearchFileBytes(path.join(base.repoRoot, rel));
    if (!got || 'skip' in got) continue;
    filesSearched++;
    const text = normalizeLoneCr(got.buf.toString('utf8'));
    const scan = scanWebNames(rel, text);
    const seen = new Set<number>();
    for (const s of scan.sites) {
      if (s.proven) seen.add(s.offset); // a proven name of another type is not this one
      if (s.type !== target.type && s.type !== 'any') continue;
      if (s.proven && s.name === target.name) proven.push({ ...s, file: rel });
      else if (!s.proven && partFits(s, target.name)) {
        unproven.push({ ...s, file: rel });
        seen.add(s.offset);
      }
    }
    // the same whole word anywhere else (a data- name also as dataset writes it): comments, other strings, prose;
    // in JS code only as an object key ({ adId: 1 }, a fake dataset)
    const hits: { at: number; written: string }[] = [];
    for (const [needle, isWord] of words) {
      for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
        const end = at + needle.length;
        if (!isWord(text, at) || NAME_CHAR.test(text[at - 1] ?? '') || NAME_CHAR.test(text[end] ?? '') || seen.has(at)) continue;
        if (scan.isCode(at) && !(/[{,]\s*$/.test(text.slice(Math.max(0, at - 50), at)) && /^\s*:/.test(text.slice(end, end + 20)))) continue;
        hits.push({ at, written: needle });
      }
    }
    let line = 1;
    let lineStart = 0;
    for (const { at, written } of hits.sort((a, b) => a.at - b.at)) {
      for (let nl = text.indexOf('\n', lineStart); nl >= 0 && nl < at; nl = text.indexOf('\n', lineStart)) {
        line++;
        lineStart = nl + 1;
      }
      unproven.push({ name: target.name, type: target.type, line, column: at - lineStart + 1, offset: at, written, via: 'text', proven: false, file: rel });
    }
  }
  const byPlace = (a: WebFileSite, b: WebFileSite): number => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.offset - b.offset);
  return { target, proven: proven.sort(byPlace), unproven: unproven.sort(byPlace), filesSearched };
}

const viaText = (s: WebFileSite, target: WebTarget): string => {
  if (s.part) return `${s.via === 'built name' ? '' : `${s.via}, `}built name: ${s.part === 'start' ? `${s.written}...` : s.part === 'end' ? `...${s.written}` : `...${s.written}...`}`;
  if (s.written !== target.name && s.type === 'data') return `${s.via} ${s.written}`;
  return s.via;
};

/** The refs answer for a class, id or data- name: same shape as refsOf, `via` says how each place was read. */
export function webRefsOf(on: QueryBase | QueryContext, target: WebTarget, kind?: string): WebRefsResult {
  const sites = webNameSitesOf(on, target);
  const asRef = (s: WebFileSite): WebRefSite => ({
    file: s.file,
    line: s.line,
    column: s.column,
    kind: s.via === 'selector' ? 'definition' : 'use',
    via: viaText(s, target),
  });
  let refs = sites.proven.map(asRef);
  let unproven = sites.unproven.map(asRef);
  if (refs.length === 0 && unproven.length === 0) {
    const also = target.type === 'data' ? ` or dataset.${datasetNameOf(target.name)}` : '';
    throw new QueryError('not-found', `no ${target.type === 'data' ? 'data- attribute' : target.type} "${target.label}"${also} in ${sites.filesSearched} files searched`);
  }
  const first = refs.find((r) => r.kind === 'definition') ?? refs[0];
  if (kind !== undefined) {
    refs = refs.filter((s) => s.kind === kind);
    unproven = unproven.filter((s) => s.kind === kind);
  }
  return {
    target: { name: target.label, type: target.type, ...(first && { file: first.file, line: first.line }) },
    files: new Set(refs.map((r) => r.file)).size,
    total: refs.length,
    refs,
    unproven,
  };
}
