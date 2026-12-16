import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { log } from '../log';
import { gitBin } from '../util/gitBin';
import { normalizeLoneCr } from '../util/text';

/**
 * Read a function/method's source lines straight from the repo on disk.
 * 1-based, inclusive range. Never throws: a stale line range or a file
 * that moved since the snapshot was taken must not crash view generation.
 */
export function readFunctionSource(repoRoot: string, file: string, startLine: number, endLine: number): string[] {
  const result = sliceLines(readFileLines(repoRoot, file), startLine, endLine);
  log('source', 'readFunctionSource', { repoRoot, file, startLine, endLine, linesReturned: result.length });
  return result;
}

/**
 * Read a source file once and split it into lines, for callers that take many
 * ranges from one file (sliceLines). Null when the file is not readable; never throws.
 */
export function readFileLines(repoRoot: string, file: string): string[] | null {
  try {
    return linesOfText(fs.readFileSync(path.join(repoRoot, file), 'utf8'));
  } catch (err) {
    log('source', 'readFileLines error: file not readable', { repoRoot, file, error: (err as Error)?.message });
    return null;
  }
}

/** b574: a file's text split as readFileLines splits it (a lone CR ends a line too), for a text the caller already read. */
export function linesOfText(code: string): string[] {
  return normalizeLoneCr(code).split('\n');
}

/**
 * Lines startLine..endLine (1-based, inclusive; endLine clamped to the file) of a
 * readFileLines result. [] for a missing file, an invalid range or a startLine
 * past the end: a stale line range must not crash view generation.
 */
export function sliceLines(lines: string[] | null, startLine: number, endLine: number): string[] {
  if (lines === null) return [];
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) {
    log('source', 'sliceLines error: invalid range', { startLine, endLine });
    return [];
  }
  if (startLine > lines.length) {
    log('source', 'sliceLines error: startLine out of range', { startLine, endLine, lineCount: lines.length });
    return [];
  }
  // slice end is exclusive; endLine is inclusive 1-based -> slice to endLine (clamped)
  return lines.slice(startLine - 1, Math.min(endLine, lines.length));
}

/** b1176: a source line longer than this is cut in the page's code snippets (normal code is never this long). */
export const LONG_LINE_CHARS = 500;
/** b1176: how much of a cut line a snippet keeps: a window of this many characters around the element. */
export const SNIPPET_WINDOW_CHARS = 200;
/** b1176: characters of a cut line kept before the element's name, so the window shows what leads into it. */
const WINDOW_LEAD_CHARS = 40;
/** b1176: a file is minified when its longest line is at least this long ... */
export const MINIFIED_LINE_CHARS = 5000;
/** b1176: ... and its lines average at least this many characters (few line breaks for its size). */
export const MINIFIED_AVERAGE_CHARS = 300;
const ELLIPSIS = '…';
const DECL_BEFORE = /(?:^|[^\w$])(?:function|class|def|fn|func|get|set|async|static)[\s*]*$/;

/**
 * b1176: whether a file's text is minified or bundled: its longest line is at least MINIFIED_LINE_CHARS and its lines
 * average at least MINIFIED_AVERAGE_CHARS. Null (no file) is not minified.
 */
export function isMinifiedText(lines: string[] | null): boolean {
  if (lines === null || lines.length === 0) return false;
  let total = 0;
  let longest = 0;
  for (const l of lines) {
    total += l.length;
    if (l.length > longest) longest = l.length;
  }
  return longest >= MINIFIED_LINE_CHARS && total / lines.length >= MINIFIED_AVERAGE_CHARS;
}

/** b1176: a window of SNIPPET_WINDOW_CHARS of a long line from `start`, with an ellipsis on each side that was cut. */
function cutLine(line: string, start: number): string {
  const from = Math.max(0, Math.min(start, line.length - SNIPPET_WINDOW_CHARS));
  const to = Math.min(line.length, from + SNIPPET_WINDOW_CHARS);
  return (from > 0 ? ELLIPSIS : '') + line.slice(from, to) + (to < line.length ? ELLIPSIS : '');
}

/** b1176: where each wanted name stands in one long line: every whole-word hit, and the hits right after a declaration keyword. */
type NameHits = Map<string, { hits: number[]; declared: number[] }>;

function indexNames(line: string, names: ReadonlySet<string>): NameHits {
  const out: NameHits = new Map();
  const word = /[A-Za-z_$][\w$]*/g;
  for (let m = word.exec(line); m !== null; m = word.exec(line)) {
    if (!names.has(m[0])) continue;
    let e = out.get(m[0]);
    if (!e) out.set(m[0], (e = { hits: [], declared: [] }));
    e.hits.push(m.index);
    if (DECL_BEFORE.test(line.slice(Math.max(0, m.index - 17), m.index))) e.declared.push(m.index);
  }
  return out;
}

/**
 * b1176: reads the code snippets of one file's elements. A snippet is sliceLines, except that a line longer than
 * LONG_LINE_CHARS is cut to a SNIPPET_WINDOW_CHARS window with an ellipsis where it was cut, so the page never
 * carries a whole minified line once per element; lines that are not too long stay as they are (normal code is
 * unchanged). Columns are not stored per element, so on the element's first line the window sits around its name:
 * the `nth` whole-word hit right after a declaration keyword (function, class, get, ...), else the `nth` hit, else
 * column 0 (`nth` counts the same-named elements that start on that line before it). Other cut lines start at
 * column 0. `names` are the short names that will be asked for; each long line is indexed once, on first use.
 */
export function createSnippetReader(
  lines: string[] | null,
  names: Iterable<string>,
): (startLine: number, endLine: number, name: string, nth?: number) => string[] {
  const wanted = new Set(names);
  const indexes = new Map<number, NameHits>();
  return (startLine, endLine, name, nth = 0) => {
    const slice = sliceLines(lines, startLine, endLine);
    if (!slice.some((l) => l.length > LONG_LINE_CHARS)) return slice;
    return slice.map((l, i) => {
      if (l.length <= LONG_LINE_CHARS) return l;
      let col = 0;
      if (i === 0) {
        let idx = indexes.get(startLine);
        if (!idx) indexes.set(startLine, (idx = indexNames(l, wanted)));
        const e = idx.get(name);
        const pick = e ? (e.declared.length > nth ? e.declared : e.hits) : [];
        if (pick.length > 0) col = pick[Math.min(nth, pick.length - 1)];
      }
      return cutLine(l, col - WINDOW_LEAD_CHARS);
    });
  };
}

/**
 * Read a component/file's recent git history. Mirrors history/git.ts's
 * execFileSync-with-arg-array pattern: never a shell string. Not a git
 * repo, no history for the file, or git failing for any reason -> [],
 * logged, never thrown (view generation must not crash over this).
 */
export function readComponentHistory(
  repoRoot: string,
  filePath: string,
  limit?: number
): { commit: string; date: string; message: string }[] {
  const max = limit ?? 5;
  const args = [
    '-C', repoRoot,
    'log',
    '--follow',
    '-n', `${max}`,
    '--format=%H|%ad|%s',
    '--date=short',
    '--',
    filePath,
  ];

  let output: string;
  try {
    output = execFileSync(gitBin(), args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    log('source', 'readComponentHistory error', { repoRoot, filePath, error: (err as Error)?.message });
    return [];
  }

  if (!output.trim()) {
    log('source', 'readComponentHistory: no history', { repoRoot, filePath });
    return [];
  }

  const entries = output
    .trim()
    .split('\n')
    .map((line) => {
      const first = line.indexOf('|');
      const second = line.indexOf('|', first + 1);
      if (first === -1 || second === -1) return null;
      return {
        commit: line.slice(0, first),
        date: line.slice(first + 1, second),
        message: line.slice(second + 1),
      };
    })
    .filter((e): e is { commit: string; date: string; message: string } => e !== null);

  log('source', 'readComponentHistory', { repoRoot, filePath, count: entries.length });

  return entries;
}

export type ComponentHistoryEntry = ReturnType<typeof readComponentHistory>[number];

/**
 * readComponentHistory with a per-file memo: one `git log --follow` per distinct file, however many components name it.
 * Make one reader per build (never module-level: the memo would grow across scans in a long-lived process). Each call
 * returns fresh entry objects, so no two nodes share an array.
 */
export function componentHistoryReader(repoRoot: string, limit?: number): (filePath: string) => ComponentHistoryEntry[] {
  const memo = new Map<string, ComponentHistoryEntry[]>();
  return (filePath) => {
    let entries = memo.get(filePath);
    if (!entries) {
      entries = readComponentHistory(repoRoot, filePath, limit);
      memo.set(filePath, entries);
    }
    return entries.map((e) => ({ ...e }));
  };
}
