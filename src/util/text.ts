/** Ordinal string comparison for sort(): by UTF-16 code unit, no locale (same result on every machine). */
export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** b826: the message of a caught value: an Error's message, anything else as String(value). One copy for every catch. */
export const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * b742: each lone `\r` (an old Mac line end: a `\r` not followed by `\n`) as `\n`. Same length, so every offset into
 * the text stays valid; `\r\n` pairs are untouched. Use it where source text enters a parser or a line split
 * (tree-sitter counts rows on `\n` only). Never written back to disk.
 */
export function normalizeLoneCr(text: string): string {
  return text.includes('\r') ? text.replace(/\r(?!\n)/g, '\n') : text;
}

/**
 * Split text into lines. Default (keepEol true): each line keeps its own line ending, so `\r\n` survives and
 * joining the pieces gives the text back; '' gives []; only `\n` ends a line (writers use it). With keepEol false
 * (readers): split on CRLF, LF or a lone CR (b742), line endings dropped, and the empty piece after a final newline
 * is dropped (same rule as languages/typescript/outline.ts lineCount).
 */
export function splitLines(text: string, opts?: { keepEol?: boolean }): string[] {
  if (text.length === 0) return [];
  if (opts?.keepEol ?? true) return text.split(/(?<=\n)/);
  const lines = normalizeLoneCr(text).split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * b1212: split text into lines that keep their own line ends, where a line ends at LF, CRLF or a lone CR (the .c4
 * reader's rule, b1105). Joining the pieces gives the text back byte for byte; '' gives []. For the plan text editors,
 * whose line numbers come from that reader (splitLines with keepEol splits on LF only).
 */
export function splitLinesAnyEol(text: string): string[] {
  if (text.length === 0) return [];
  return text.split(/(?<=\n|\r(?!\n))/);
}

/** b1212: the number of line breaks in `text`; LF, CRLF and a lone CR count one each. */
export const lineBreakCount = (text: string): number => (text.match(/\r\n|\r|\n/g) ?? []).length;

/** Edit distance (insert, delete, replace = 1 each). Moved from util/lookup.ts (b219). */
export function levenshtein(a: string, b: string): number {
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * b219: the one choice `input` most likely meant, or undefined. Compared lower-case; the closest by levenshtein wins
 * (ties: first in `choices`) when its distance is <= max(1, floor(input.length / 3)); otherwise a choice that starts
 * with the input (input of 3+ characters). An exact case-insensitive match is returned too ('Tags' -> 'tags').
 */
export function didYouMean(input: string, choices: readonly string[]): string | undefined {
  const q = input.toLowerCase();
  let best: string | undefined;
  let bestDist = Infinity;
  for (const c of choices) {
    const d = levenshtein(q, c.toLowerCase());
    if (d < bestDist) { best = c; bestDist = d; }
  }
  if (best !== undefined && bestDist <= Math.max(1, Math.floor(q.length / 3))) return best;
  return q.length >= 3 ? choices.find((c) => c.toLowerCase().startsWith(q)) : undefined;
}

/** b440: a Commander camelCase option key as the flag the user types: `appendDescriptionFile` -> `--append-description-file`. */
export function optionFlag(key: string): string {
  return `--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
}

/** A text as a literal inside a regular expression. */
export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
