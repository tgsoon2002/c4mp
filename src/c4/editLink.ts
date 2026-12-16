import { log } from '../log';
import { c4LinkToken, locateElement, quoteC4String, unquoteC4Token, wholeLineSplice } from './editMeta';
import { defaultIndentUnit, nextLineBreak, textCursor } from './textEdit';

/**
 * Add `link <linkText> ['title']` to the body of the element with this fqn. Position: after the last existing
 * `link` line, else after the last `technology`/`description` line, else first in the body (so before
 * `metadata`); an element without a body gets one. `linkText` is the text that goes after `link` (normally from
 * formatLink, relative to the .c4 file); it is quoted when it holds whitespace, a brace or a quote, because a
 * bare link ends at whitespace or a brace (c4.md section 4). Pure: every byte outside the insertion is identical.
 * Element not found or text too broken to edit: unchanged. Throws for an empty link or a line break in a value.
 * Does not check for a duplicate (the caller does).
 */
export function addLinkText(
  fileText: string,
  fqn: string,
  linkText: string,
  title?: string,
): { text: string; changed: boolean } {
  if (linkText.length === 0 || /[\r\n]/.test(linkText)) throw new Error('link must be non-empty and have no line breaks');
  if (title !== undefined && /[\r\n]/.test(title)) throw new Error('link title must not contain line breaks');
  const unchanged = { text: fileText, changed: false };

  const spans = locateElement(fileText, fqn);
  if (!spans) return unchanged;
  if (spans.open !== null && spans.close === null) return unchanged;   // unterminated body

  const line =
    `link ${c4LinkToken(linkText)}` +
    (title !== undefined ? ` ${quoteC4String(title)}` : '');

  const cur = textCursor(fileText);
  const { lineStart, indentOf, startsLine, splice } = cur;
  const eol = cur.eolAt(spans.idStart);
  const baseIndent = indentOf(spans.idStart);
  const unit = defaultIndentUnit(baseIndent);

  if (spans.open === null) {
    log('editLink', 'adding body', { fqn });
    return splice(spans.headerEnd, ` {${eol}${baseIndent}${unit}${line}${eol}${baseIndent}}`);
  }

  // Insert after the last line of its kind: the last link line, else the last technology/description line.
  const after = (l: { kwStart: number; end: number }) => {
    const br = nextLineBreak(fileText, l.end);   // b1212: LF, CRLF or a lone CR
    const rest = fileText.slice(l.end, br === null ? fileText.length : br.start);
    const indent = startsLine(l.kwStart) ? indentOf(l.kwStart) : baseIndent + unit;
    // Only whitespace or a // comment after the line: the new line goes on the next line.
    if (br !== null && /^[ \t]*(\/\/.*)?$/.test(rest)) return splice(br.end, `${indent}${line}${eol}`);
    return splice(l.end, `${eol}${indent}${line}`);
  };
  const anchor = (ls: { kwStart: number; end: number }[]) => (ls.length > 0 ? ls.reduce((a, b) => (b.end > a.end ? b : a)) : null);
  const lastLink = anchor(spans.linkLines);
  if (lastLink) return after(lastLink);
  const lastText = anchor([...spans.technologyLines, ...spans.descriptionLines]);
  if (lastText) return after(lastText);

  // Nothing to follow: first in the body.
  const fb = spans.firstBodyStart;
  if (fb !== null && spans.firstBodyLine! > spans.openLine! && startsLine(fb)) {
    return splice(lineStart(fb), `${indentOf(fb)}${line}${eol}`);
  }
  if (fb === null && spans.close !== null && startsLine(spans.close)) {
    return splice(lineStart(spans.close), `${baseIndent}${unit}${line}${eol}`);   // empty multi-line body
  }
  return splice(spans.open + 1, ` ${line}`);   // inline body: `{ ... }`
}

/**
 * Remove the `index`-th body `link` line (text order) of the element with this fqn: the whole line when nothing else
 * is on it, else the tokens plus the blanks before them. The body stays, even when it ends up empty. Pure: every other
 * byte is identical. Element or line not found: unchanged. Sibling of addLinkText.
 */
export function removeLinkText(fileText: string, fqn: string, index: number): { text: string; changed: boolean } {
  const l = locateElement(fileText, fqn)?.linkLines[index];
  if (!l) return { text: fileText, changed: false };
  const cur = textCursor(fileText);
  const s = wholeLineSplice(fileText, cur, l.kwStart, l.end);
  return cur.splice(s.at, s.ins, s.del);
}

/**
 * Rewrite the link tokens of one element. `change` gets each link line's value as the plan model reads it (unquoted)
 * and returns the new value, or null to leave that line alone. A new value is written with the rule of addLinkText
 * (quoted when it holds whitespace, a brace or a quote); the title string after the link stays. Pure; every byte
 * outside a changed token is identical. Element not found: unchanged, count 0. count = lines whose token changed.
 */
export function replaceLinkValues(
  fileText: string,
  fqn: string,
  change: (raw: string) => string | null,
): { text: string; count: number } {
  const spans = locateElement(fileText, fqn);
  if (!spans) return { text: fileText, count: 0 };
  const edits: { start: number; end: number; ins: string }[] = [];
  for (const l of spans.linkLines) {
    const tok = fileText.slice(l.value.start, l.value.end);
    const raw = unquoteC4Token(tok);
    const next = change(raw);
    if (next === null || next === raw) continue;
    if (next.length === 0 || /[\r\n]/.test(next)) throw new Error('link must be non-empty and have no line breaks');
    edits.push({ start: l.value.start, end: l.value.end, ins: c4LinkToken(next) });
  }
  let text = fileText;
  for (const e of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, e.start) + e.ins + text.slice(e.end);
  return { text, count: edits.length };
}

/**
 * Rewrite the `case '<id>'` values of one element's test blocks: every value equal to `from` becomes `to`
 * (quoteC4String). Pure; the rest is byte-identical. Element not found or no match: unchanged, count 0.
 */
export function replaceTestCaseValues(
  fileText: string,
  fqn: string,
  from: string,
  to: string,
): { text: string; count: number } {
  const spans = locateElement(fileText, fqn);
  if (!spans) return { text: fileText, count: 0 };
  const edits: { start: number; end: number }[] = [];
  for (const t of spans.tests) {
    if (!t.case) continue;
    if (unquoteC4Token(fileText.slice(t.case.start, t.case.end)) === from) edits.push(t.case);
  }
  const ins = quoteC4String(to);
  let text = fileText;
  for (const e of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, e.start) + ins + text.slice(e.end);
  return { text, count: edits.length };
}
