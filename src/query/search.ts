import * as fs from 'fs';
import * as path from 'path';
import { allLanguageExtensions, sourceFiles } from '../scan/sourceFiles';
import { QueryError } from './errors';
import { queryBaseOf } from './context';
import type { QueryBase, QueryContext } from './context';
import { ownerOf } from './owner';
import type { SnapshotFile } from '../types';
import { errorText, normalizeLoneCr } from '../util/text';
import { REGEX_BATCH_BYTES, acquireRegexSlot, startRegexMatcher, type RegexMatcher } from './regexBudget';

/**
 * Text files `search` reads when `--ext` is not given: every registered language (allLanguageExtensions, whatever --lang says)
 * plus the usual markup, style, data and template files. The ONE place this list lives.
 */
const SEARCH_TEXT_EXTRAS = ['.html', '.htm', '.css', '.scss', '.md', '.json', '.yaml', '.yml', '.txt', '.vue', '.svelte', '.tpl', '.twig', '.ejs', '.hbs'];
export function searchExtensions(): string[] {
  return [...new Set([...allLanguageExtensions(), ...SEARCH_TEXT_EXTRAS])];
}

export const SEARCH_DEFAULT_MAX = 50;
export const SEARCH_MAX_MAX = 1000;
export const SEARCH_MAX_CONTEXT = 10;
/** Files above this size are skipped and counted. */
export const SEARCH_MAX_FILE_BYTES = 1024 * 1024;
export const SEARCH_TEXT_MAX = 200;

export interface SearchHit {
  file: string;
  line: number;
  /** The line, trimmed, cut to SEARCH_TEXT_MAX chars. */
  text: string;
  /** Innermost scanned function, method or class around the line (`Class.method`); null when none or the file is not parsed. */
  function: string | null;
  /** Id of the owning plan component or scanned component; null when the file is not in the scan. */
  owner: string | null;
  /** Only with context > 0: the lines around the hit (trimmed, cut like `text`). */
  before?: string[];
  after?: string[];
}

export interface SearchResult {
  query: string;
  results: SearchHit[];
  /** All hits found, also those cut by max. */
  total: number;
  filesSearched: number;
  filesSkipped: { binary: number; tooBig: number };
  truncated: boolean;
}

/** `--count` / `--files` JSON: every matching file, over all hits (not cut by max). */
export interface SearchFileCount {
  file: string;
  count: number;
}

export interface SearchCounts {
  files: SearchFileCount[];
  total: number;
}

export interface SearchOptions {
  query: string;
  /** Extra literal texts; a line matches if it matches the query or any of these (OR). */
  any?: string[];
  regex?: boolean;
  caseSensitive?: boolean;
  /** Whole-word match (see wordMatcher). Refused with regex. */
  word?: boolean;
  ext?: string[];
  max?: number;
  context?: number;
  /** One count per file over all hits; exclusive with files and context. */
  count?: boolean;
  /** File names (JSON still has counts); exclusive with count and context. */
  files?: boolean;
  /** b734: time budget of the regex worker per batch (default regexBudgetMs(): C4MP_REGEX_BUDGET_MS or 5000); tests set a small one. */
  regexBudgetMs?: number;
  /**
   * b1179: aborting it stops a regex search: a search waiting for a worker leaves the line, a running one has its
   * worker terminated; either rejects with QueryError invalid `search cancelled`. A literal search ignores it.
   */
  signal?: AbortSignal;
}

/** Letters of any alphabet, ASCII digits, `_`, `$`. `-` is not an ident char (only a word char when the needle holds `-`). */
const IDENT_CHAR = /[\p{L}0-9_$]/u;

function isIdentChar(ch: string): boolean {
  return IDENT_CHAR.test(ch);
}

/**
 * Edge test for a whole-word match of `needle` at `index` in `haystack` (b1301; b1302 reuses this).
 * Word characters: letters of any alphabet, digits, `_`, `$`; `-` too when `needle` holds a `-`
 * (so `ad-box` does not match `ad-box-large` or `my-ad-box`). An edge is checked only when that
 * end of `needle` is a word character, with `-` not counted, so `ad-` matches `ad-top` and not
 * `read-only`; `ad` still matches in `ad-box`.
 */
export function wordMatcher(needle: string): (haystack: string, index: number) => boolean {
  const hyphenWord = needle.includes('-');
  const n = needle.length;
  const checkStart = n > 0 && isIdentChar(needle[0]);
  const checkEnd = n > 0 && isIdentChar(needle[n - 1]);
  return (haystack: string, index: number): boolean => {
    if (index < 0 || index + n > haystack.length) return false;
    if (checkStart && index > 0) {
      const before = haystack[index - 1];
      if (isIdentChar(before) || (hyphenWord && before === '-')) return false;
    }
    if (checkEnd && index + n < haystack.length) {
      const after = haystack[index + n];
      if (isIdentChar(after) || (hyphenWord && after === '-')) return false;
    }
    return true;
  };
}

/** A line test for literal texts (OR); the texts are prepared once, not per line. */
function literalMatcher(texts: string[], caseSensitive: boolean, word: boolean): (line: string) => boolean {
  const fold = (t: string): string => (caseSensitive ? t : t.toLowerCase());
  const needles = texts.map(fold).map((text) => ({ text, edge: word ? wordMatcher(text) : null }));
  return (line) => {
    const hay = fold(line);
    return needles.some(({ text, edge }) => {
      if (!edge) return hay.includes(text);
      for (let i = hay.indexOf(text); i >= 0; i = hay.indexOf(text, i + 1)) if (edge(hay, i)) return true;
      return false;
    });
  };
}

function cut(line: string): string {
  const t = line.trim();
  return t.length > SEARCH_TEXT_MAX ? t.slice(0, SEARCH_TEXT_MAX) : t;
}

/** `--ext` as search and `edit replace-text` take it: trim, add a leading dot; omitted: searchExtensions(). */
export function searchExtsOf(ext?: string[]): string[] {
  return ext
    ? ext.map((e) => e.trim()).filter((e) => e !== '').map((e) => (e.startsWith('.') ? e : `.${e}`))
    : searchExtensions();
}

/**
 * One file of the search/replace walk: too big, binary (a NUL byte), vanished/unreadable (`null`), or the bytes.
 * Callers that write the text back must still refuse bytes that are not valid UTF-8.
 */
export function readSearchFileBytes(abs: string): { skip: 'tooBig' | 'binary' } | { buf: Buffer } | null {
  try {
    if (fs.statSync(abs).size > SEARCH_MAX_FILE_BYTES) return { skip: 'tooBig' };
    const buf = fs.readFileSync(abs);
    if (buf.includes(0)) return { skip: 'binary' };
    return { buf };
  } catch {
    return null;
  }
}

function intIn(value: number | undefined, def: number, min: number, max: number, label: string): number {
  const v = value ?? def;
  if (!Number.isInteger(v) || v < min || v > max) {
    throw new QueryError('invalid', `${label} must be an integer from ${min} to ${max} (got ${String(value)})`);
  }
  return v;
}

/** Innermost element of the file that holds `line`: the smallest range, the later start on a tie. */
function enclosing(file: SnapshotFile | undefined, line: number): string | null {
  let best: { name: string; size: number; start: number } | null = null;
  for (const e of file?.elements ?? []) {
    if (line < e.startLine || line > e.endLine) continue;
    const size = e.endLine - e.startLine;
    if (!best || size < best.size || (size === best.size && e.startLine > best.start)) best = { name: e.name, size, start: e.startLine };
  }
  return best ? best.name : null;
}

/**
 * Content search over the text files of the repo. Same walk and ignore rules as the scan (scan/sourceFiles.ts:
 * config ignore, --ignore, dot folders, node_modules, dist, build, ...), so no second matcher; symlinks are not followed,
 * so nothing outside the repo is read. Skips (and counts) binary files (a NUL byte) and files over SEARCH_MAX_FILE_BYTES.
 * Literal text, case-insensitive, unless `regex` / `caseSensitive`. Hits are sorted by file, then line.
 * The enclosing function comes from the scan's outline of the file (files without a handler give null). b680: the scan
 * (`full()`) runs only when there is a hit, so a search with no hit never parses the repo.
 * b734: a regex is matched in a worker thread with a time budget (regexBudget.ts), so the result is a Promise and a
 * catastrophic pattern fails with `regex took too long (over N ms); simplify it` instead of hanging.
 * Errors: invalid (empty query, bad regex, regex over its time budget, max, context, word+regex, count/files/context).
 */
export async function searchContent(
  on: QueryBase | QueryContext,
  opts: SearchOptions & ({ count: true } | { files: true }),
): Promise<SearchCounts>;
export async function searchContent(on: QueryBase | QueryContext, opts: SearchOptions): Promise<SearchResult>;
export async function searchContent(
  on: QueryBase | QueryContext,
  opts: SearchOptions,
): Promise<SearchResult | SearchCounts> {
  const base = queryBaseOf(on);
  const query = opts.query ?? '';
  if (typeof query !== 'string' || query.trim() === '') throw new QueryError('invalid', 'query must not be empty');
  const extra = opts.any ?? [];
  if (extra.some((t) => typeof t !== 'string' || t.trim() === '')) throw new QueryError('invalid', 'query must not be empty');
  if (opts.regex === true && extra.length > 0) {
    throw new QueryError('invalid', 'several texts cannot be used with --regex');
  }
  if (opts.word === true && opts.regex === true) {
    throw new QueryError('invalid', '--word cannot be used with --regex (the pattern can hold \\b itself)');
  }
  if (opts.count === true && opts.files === true) {
    throw new QueryError('invalid', '--count cannot be used with --files');
  }
  const summary = opts.count === true || opts.files === true;
  const max = intIn(opts.max, SEARCH_DEFAULT_MAX, 1, SEARCH_MAX_MAX, 'max');
  const context = intIn(opts.context, 0, 0, SEARCH_MAX_CONTEXT, 'context');
  if (summary && context > 0) {
    throw new QueryError('invalid', `${opts.count === true ? '--count' : '--files'} cannot be used with --context`);
  }

  // b734: a regex is matched in a worker with a time budget (regexBudget.ts); literal text stays on this thread
  let matches: ((line: string) => boolean) | null = null;
  let matcher: RegexMatcher | null = null;
  let release: (() => void) | null = null;
  if (opts.regex) {
    const flags = opts.caseSensitive ? '' : 'i';
    try {
      new RegExp(query, flags);
    } catch (err) {
      throw new QueryError('invalid', `regex is not valid: ${errorText(err)}`);
    }
    // b1180: at most REGEX_MAX_RUNNING regex workers at once; more searches wait in line (or fail when it is full)
    release = await acquireRegexSlot(opts.signal);
    try {
      matcher = startRegexMatcher(query, flags, opts.regexBudgetMs, opts.signal);
    } catch (err) {
      release();
      throw err;
    }
  } else {
    matches = literalMatcher([query, ...extra], opts.caseSensitive === true, opts.word === true);
  }

  try {
    const extensions = searchExtsOf(opts.ext);
    const files = sourceFiles(base.repoRoot, base.config, extensions);
    // b680: the scan is needed only for a hit's function and owner, so it runs at the first hit (none: no scan).
    let scan: { ctx: QueryContext; byFile: Map<string, SnapshotFile> } | undefined;
    const scanOf = (): { ctx: QueryContext; byFile: Map<string, SnapshotFile> } => {
      if (!scan) {
        const ctx = base.full();
        scan = { ctx, byFile: new Map(ctx.snapshot.files.map((f) => [f.file, f])) };
      }
      return scan;
    };

    const results: SearchHit[] = [];
    const fileCounts: SearchFileCount[] = [];
    const skipped = { binary: 0, tooBig: 0 };
    let total = 0;
    let filesSearched = 0;
    /** Records the hits (0-based line indexes, ascending) of one file, in file order. */
    const addHits = (rel: string, lines: string[], hitIndexes: Iterable<number>): void => {
      if (summary) {
        const n = Array.from(hitIndexes).length;
        if (n > 0) fileCounts.push({ file: rel, count: n });
        total += n;
        return;
      }
      for (const i of hitIndexes) {
        total++;
        if (results.length >= max) continue;
        const { ctx, byFile } = scanOf();
        const file = byFile.get(rel);
        const fn = enclosing(file, i + 1);
        let owner: string | null = null;
        if (file) {
          try {
            owner = ownerOf(ctx, rel, fn ?? undefined).id;
          } catch {
            owner = ownerOf(ctx, rel).id;
          }
        }
        const hit: SearchHit = { file: rel, line: i + 1, text: cut(lines[i]), function: fn, owner };
        if (context > 0) {
          hit.before = lines.slice(Math.max(0, i - context), i).map(cut);
          hit.after = lines.slice(i + 1, i + 1 + context).map(cut);
        }
        results.push(hit);
      }
    };
    // regex only: files read but not matched yet, sent to the worker REGEX_BATCH_BYTES at a time
    let batch: { rel: string; text: string; lines: string[] }[] = [];
    let batchSize = 0;
    const flush = async (): Promise<void> => {
      if (batch.length === 0 || !matcher) return;
      const todo = batch;
      batch = [];
      batchSize = 0;
      const hits = await matcher.matchLines(todo.map((f) => f.text));
      todo.forEach((f, k) => addHits(f.rel, f.lines, hits[k]));
    };

    for (const rel of files) {
      const abs = path.join(base.repoRoot, rel);
      const got = readSearchFileBytes(abs);
      if (!got) continue; // vanished or unreadable since the walk
      if ('skip' in got) {
        skipped[got.skip]++;
        continue;
      }
      const buf = got.buf;
      filesSearched++;
      const text = normalizeLoneCr(buf.toString('utf8'));
      const lines = text.split(/\r?\n/);
      if (matches) {
        const hitIndexes: number[] = [];
        for (let i = 0; i < lines.length; i++) if (matches(lines[i])) hitIndexes.push(i);
        addHits(rel, lines, hitIndexes);
        continue;
      }
      batch.push({ rel, text, lines });
      batchSize += text.length;
      if (batchSize >= REGEX_BATCH_BYTES) await flush();
    }
    await flush();
    if (summary) return { files: fileCounts, total };
    return { query, results, total, filesSearched, filesSkipped: skipped, truncated: total > results.length };
  } finally {
    matcher?.close();
    release?.();
  }
}
