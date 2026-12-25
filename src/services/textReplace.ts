/**
 * Phase 43 (b1302): `c4mp edit replace-text <old> <new>` — replace a literal text in many files (CSS classes,
 * prefixes, data- attributes, labels). Dry run unless --yes; --yes writes all files or none.
 */
import * as fs from 'fs';
import * as path from 'path';
import { unifiedDiff } from '../c4/textDiff';
import { EditError } from '../edit/errors';
import { parseErrorCount } from '../edit/parseCheck';
import { getHandlers, handlerFor } from '../languages';
import { releaseTree } from '../languages/treesitter';
import { readSearchFileBytes, searchExtsOf, SEARCH_MAX_FILE_BYTES, wordMatcher } from '../query/search';
import { openProject } from '../scan/project';
import { sourceFiles } from '../scan/sourceFiles';
import type { C4pmConfig, LanguageHandler } from '../types';
import type { FileChange } from '../util/fsCommit';
import { escapeRegex } from '../util/text';
import { commitCodeAndPlan, editErrorReport, uncommittedNotes } from './codeEdit';
import type { WriteReport } from './planState';

const COMMAND = 'edit replace-text';
const ALWAYS_NOTE = 'file names, dot folders and .c4 plan files are not changed';
const invalid = (message: string): EditError => new EditError('invalid', message);

export interface TextReplaceRequest {
  old: string;
  new: string;
  word?: boolean;
  ignoreCase?: boolean;
  ext?: string[];
  path?: string[];
}

export interface TextReplacePlan {
  changes: FileChange[];
  verify: (file: string, text: string) => string | null;
  report: WriteReport;
}

function hasLineBreak(s: string): boolean {
  return s.includes('\n') || s.includes('\r');
}

/** Repo-relative path: slashes, no trailing slash, no leading `./`. */
function normRel(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

/** Path-segment aware: `src/a` is that file or files under the folder, not `src/ab`. */
function underPath(file: string, folderOrFile: string): boolean {
  const n = normRel(folderOrFile);
  if (n === '') return false;
  return file === n || file.startsWith(`${n}/`);
}

function utf8Of(buf: Buffer): string | null {
  const text = buf.toString('utf8');
  return Buffer.from(text, 'utf8').equals(buf) ? text : null;
}

/** Left-to-right, not overlapping. `insideLonger` is matches wordMatcher would leave out. */
function replaceLiteral(
  text: string,
  old: string,
  neu: string,
  ignoreCase: boolean,
  word: boolean,
): { text: string; count: number; insideLonger: number } {
  // a regex gives positions in `text` itself: lower-casing first can change the length (Turkish dotted I) and shift them
  const find = new RegExp(escapeRegex(old), ignoreCase ? 'gi' : 'g');
  const edge = wordMatcher(old);
  let out = '';
  let last = 0;
  let count = 0;
  let insideLonger = 0;
  for (let m = find.exec(text); m; m = find.exec(text)) {
    const whole = edge(text, m.index);
    if (!whole) insideLonger++;
    if (word && !whole) {
      find.lastIndex = m.index + 1;
      continue;
    }
    out += text.slice(last, m.index) + neu;
    last = m.index + m[0].length;
    count++;
  }
  if (count === 0) return { text, count: 0, insideLonger };
  return { text: out + text.slice(last), count, insideLonger };
}

function skippedNote(
  skipped: { binary: number; tooBig: number; notUtf8: string[] },
): string | null {
  const parts: string[] = [];
  if (skipped.binary > 0) parts.push(`${skipped.binary} binary`);
  if (skipped.tooBig > 0) parts.push(`${skipped.tooBig} too big (over ${SEARCH_MAX_FILE_BYTES} bytes)`);
  if (skipped.notUtf8.length > 0) parts.push(`${skipped.notUtf8.length} not UTF-8 (${skipped.notUtf8.join(', ')})`);
  return parts.length > 0 ? `skipped: ${parts.join(', ')}` : null;
}

export function planTextReplace(repoRoot: string, cli: Partial<C4pmConfig>, req: TextReplaceRequest): TextReplacePlan {
  if (req.old === '') throw invalid('old must not be empty');
  if (req.old === req.new) throw invalid(`nothing to replace: '${req.old}' is already the new text`);
  if (hasLineBreak(req.old) || hasLineBreak(req.new)) throw invalid('old and new must not hold a line break');

  const { config } = openProject(repoRoot, cli);
  const extensions = searchExtsOf(req.ext);
  const walked = sourceFiles(repoRoot, config, extensions);
  const pathArgs = (req.path ?? []).map(normRel).filter((p) => p !== '');
  let files = walked;
  if (pathArgs.length > 0) {
    for (const p of pathArgs) {
      if (!walked.some((f) => underPath(f, p))) throw invalid(`'${p}' matches no file`);
    }
    files = walked.filter((f) => pathArgs.some((p) => underPath(f, p)));
  }

  const ignoreCase = req.ignoreCase === true;
  const word = req.word === true;
  const handlers = getHandlers(config.languages);
  const skipped = { binary: 0, tooBig: 0, notUtf8: [] as string[] };
  let filesSearched = 0;
  const changes: FileChange[] = [];
  const diffs: { file: string; diff: string }[] = [];
  const replaced: { file: string; count: number }[] = [];
  const parsed = new Map<string, { handler: LanguageHandler; rel: string; errors: number }>();
  let insideLonger = 0;
  let total = 0;

  for (const rel of files) {
    const abs = path.join(repoRoot, rel);
    const got = readSearchFileBytes(abs);
    if (!got) continue;
    if ('skip' in got) {
      skipped[got.skip]++;
      continue;
    }
    const text = utf8Of(got.buf);
    if (text === null) {
      skipped.notUtf8.push(rel);
      continue;
    }
    filesSearched++;
    const next = replaceLiteral(text, req.old, req.new, ignoreCase, word);
    insideLonger += next.insideLonger;
    if (next.count === 0) continue;
    const handler = handlerFor(rel, handlers);
    if (handler) {
      const beforeTree = handler.parse(text, rel);
      const errors = parseErrorCount(beforeTree);
      releaseTree(beforeTree);
      const afterTree = handler.parse(next.text, rel);
      const added = parseErrorCount(afterTree) - errors;
      releaseTree(afterTree);
      if (added > 0) {
        throw new EditError(
          'parse-worse',
          `the replace adds ${added} parse error${added === 1 ? '' : 's'} to ${rel}, nothing written`,
        );
      }
      parsed.set(abs, { handler, rel, errors });
    }
    total += next.count;
    replaced.push({ file: rel, count: next.count });
    changes.push({ path: abs, before: text, after: next.text });
    diffs.push({ file: rel, diff: unifiedDiff(rel, text, next.text) });
  }

  if (total === 0) throw invalid(`nothing found in ${filesSearched} files searched`);

  const notes: string[] = uncommittedNotes(repoRoot, replaced.map((r) => r.file));
  const skip = skippedNote(skipped);
  if (skip) notes.push(skip);
  notes.push(ALWAYS_NOTE);
  if (!word && insideLonger > 0) {
    notes.push(`${insideLonger} of ${total} matches are inside a longer word; --word leaves them out`);
  }

  const verify = (file: string, text: string): string | null => {
    const p = parsed.get(file);
    if (!p) return null;
    const tree = p.handler.parse(text, p.rel);
    const worse = parseErrorCount(tree) > p.errors;
    releaseTree(tree);
    return worse ? `parse-worse: the replace adds parse errors to ${p.rel}` : null;
  };

  const report: WriteReport = {
    ok: true, command: COMMAND, dryRun: true, written: false, target: null, files: diffs,
    findings: { new: [], fixed: [] }, notes, error: null,
    headline: `${COMMAND} '${req.old}' -> '${req.new}'`,
    replaced,
  };
  return { changes, verify, report };
}

export function runTextReplace(
  repoRoot: string,
  cli: Partial<C4pmConfig>,
  req: TextReplaceRequest,
  opts: { yes?: boolean },
): WriteReport {
  let plan: TextReplacePlan;
  try {
    plan = planTextReplace(repoRoot, cli, req);
  } catch (e) {
    if (e instanceof EditError) return editErrorReport(COMMAND, opts, e);
    throw e;
  }
  return opts.yes === true ? commitCodeAndPlan(plan.changes, plan.verify, null, plan.report) : plan.report;
}
