/**
 * b1311 (Phase 43): `c4mp edit rename .x|#x|[data-x] <new>`: rename a CSS class, id or data- attribute. The places come
 * from the Web names scanner (webNameSitesOf, b1305): only proven places are edited, each at its exact span; same-word
 * places that are not proven (comments, built names) are listed as `check by hand`. Write path: commitCodeAndPlan
 * (src/services/codeEdit.ts), which writes every file or none and puts the uncommitted-changes note in the report; the
 * plan is not touched (it has no CSS names).
 */
import * as path from 'path';
import { unifiedDiff } from '../c4/textDiff';
import { EditError } from '../edit/errors';
import { parseErrorCount } from '../edit/parseCheck';
import { getHandlers, handlerFor } from '../languages';
import { releaseTree } from '../languages/treesitter';
import { openQueryBase } from '../query/context';
import { QueryError } from '../query/errors';
import { readSearchFileBytes } from '../query/search';
import { webNameSitesOf, webTargetOf, type WebFileSite, type WebTarget } from '../query/webNames';
import type { C4pmConfig, LanguageHandler } from '../types';
import type { FileChange } from '../util/fsCommit';
import { datasetNameOf, webTextKind } from '../webNames/scanWebNames';
import { commitCodeAndPlan, editErrorReport, uncommittedNotes } from './codeEdit';
import type { WriteReport } from './planState';
import type { TextReplacePlan } from './textReplace';

const COMMAND = 'edit rename';
const SHOWN = 10;
const invalid = (message: string): EditError => new EditError('invalid', message);

export interface WebRenameRequest {
  /** `.x`, `#x` or `[data-x]`. */
  target: string;
  /** With or without the sign: `.y` or `y`, `#y` or `y`, `data-y` or `[data-y]`. */
  newName: string;
}

/** True for `.x`, `#x` and `[data-x]`, also a malformed one (it then gets the web refusal, not a code lookup). */
export function isWebRenameTarget(target: string): boolean {
  try {
    return webTargetOf(target) !== undefined;
  } catch {
    return true;
  }
}

/** The target as webTargetOf reads it; a refusal of it is an 'invalid' edit error. */
function targetOf(input: string): WebTarget {
  try {
    const t = webTargetOf(input);
    if (!t) throw invalid(`"${input}" is not a CSS class (.x), id (#x) or data- attribute ([data-x])`);
    return t;
  } catch (e) {
    if (e instanceof QueryError) throw invalid(e.message);
    throw e;
  }
}

/** The new name of the same type as `old`: the sign may be left out. Anything that is no valid name is refused. */
function newTargetOf(old: WebTarget, newName: string): WebTarget {
  const given = newName.trim();
  const wrongSign = old.type === 'class' ? /^[#[]/ : old.type === 'id' ? /^[.[]/ : /^[.#]/;
  if (wrongSign.test(given) || (old.type === 'data' && !/^(\[)?data-/.test(given))) {
    throw invalid(`"${newName}" is not the same kind of name as ${old.label}${old.type === 'data' ? ' (data-name or [data-name])' : ''}`);
  }
  const sign = old.type === 'class' ? '.' : '#';
  const text = old.type === 'data' ? (given.startsWith('[') ? given : `[${given}]`) : given.startsWith(sign) ? given : `${sign}${given}`;
  return targetOf(text);
}

/** What a place holds after the rename: a dataset spelling (`adId`) stays one, anything else is the new name. */
function writtenFor(site: WebFileSite, old: WebTarget, neu: WebTarget): string {
  if (old.type === 'data' && site.written !== old.name && site.written === datasetNameOf(old.name)) return datasetNameOf(neu.name);
  return neu.name;
}

function checkByHand(sites: WebFileSite[], old: WebTarget): string[] {
  const where = [...new Set(sites.map((s) => `${s.file}:${s.line}`))];
  if (where.length === 0) return [];
  const shown = where.slice(0, SHOWN).join(', ');
  const more = where.length > SHOWN ? ` and ${where.length - SHOWN} more` : '';
  return [`check by hand: ${old.label} is still written at ${shown}${more}; not proven to be this name (a comment, text, or a name built from parts)`];
}

/** Build the rename without writing. Throws EditError ('invalid', 'not-found', 'parse-worse'). */
export function planWebRename(repoRoot: string, cli: Partial<C4pmConfig>, req: WebRenameRequest): TextReplacePlan {
  const old = targetOf(req.target);
  const neu = newTargetOf(old, req.newName);
  if (neu.name === old.name) throw invalid(`nothing to rename: ${neu.label} is the current name`);

  let base;
  try {
    base = openQueryBase(repoRoot, { cli });
  } catch (e) {
    if (e instanceof QueryError) throw invalid(e.message);
    throw e;
  }
  const taken = webNameSitesOf(base, neu).proven[0];
  if (taken) throw invalid(`${neu.label} is already used (${taken.file}:${taken.line}); renaming ${old.label} to it would merge two styles`);
  const sites = webNameSitesOf(base, old);
  if (sites.proven.length === 0) {
    throw new EditError('not-found', `no proven place of ${old.label} in ${sites.filesSearched} files searched (see refs ${old.label})`);
  }

  const byFile = new Map<string, WebFileSite[]>();
  for (const s of sites.proven) byFile.set(s.file, [...(byFile.get(s.file) ?? []), s]);
  const handlers = getHandlers(base.config.languages);
  const changes: FileChange[] = [];
  const diffs: { file: string; diff: string }[] = [];
  const replaced: { file: string; count: number }[] = [];
  const parsed = new Map<string, { handler: LanguageHandler; rel: string; errors: number }>();
  for (const [rel, list] of byFile) {
    const abs = path.join(base.repoRoot, rel);
    const got = readSearchFileBytes(abs);
    if (!got || 'skip' in got) throw invalid(`${rel} cannot be read as text, nothing written`);
    const text = got.buf.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(got.buf)) throw invalid(`${rel} is not UTF-8, nothing written`);
    // each span from the end of the file backwards: an earlier offset stays right (a lone CR was one unit in the scan too)
    let next = text;
    for (const s of [...list].sort((a, b) => b.offset - a.offset)) {
      if (next.slice(s.offset, s.offset + s.written.length) !== s.written) {
        throw invalid(`${rel}:${s.line} no longer holds '${s.written}' at the place the scan found, nothing written`);
      }
      next = next.slice(0, s.offset) + writtenFor(s, old, neu) + next.slice(s.offset + s.written.length);
    }
    const kind = webTextKind(rel);
    const handler = kind === 'js' || kind === 'jsx' || kind === 'php' ? handlerFor(rel, handlers) : undefined;
    if (handler) {
      const before = handler.parse(text, rel);
      const errors = parseErrorCount(before);
      releaseTree(before);
      const after = handler.parse(next, rel);
      const added = parseErrorCount(after) - errors;
      releaseTree(after);
      if (added > 0) throw new EditError('parse-worse', `the rename adds ${added} parse error${added === 1 ? '' : 's'} to ${rel}, nothing written`);
      parsed.set(abs, { handler, rel, errors });
    }
    replaced.push({ file: rel, count: list.length });
    changes.push({ path: abs, before: text, after: next });
    diffs.push({ file: rel, diff: unifiedDiff(rel, text, next) });
  }

  const notes = [
    ...uncommittedNotes(base.repoRoot, replaced.map((r) => r.file)),
    ...checkByHand(sites.unproven, old),
    'the plan, file names, dot folders and .c4 plan files are not changed',
  ];
  const verify = (file: string, text: string): string | null => {
    const p = parsed.get(file);
    if (!p) return null;
    const tree = p.handler.parse(text, p.rel);
    const worse = parseErrorCount(tree) > p.errors;
    releaseTree(tree);
    return worse ? `parse-worse: the rename adds parse errors to ${p.rel}` : null;
  };
  const report: WriteReport = {
    ok: true, command: COMMAND, dryRun: true, written: false, target: null, files: diffs,
    findings: { new: [], fixed: [] }, notes, error: null,
    headline: `${COMMAND} ${old.label} -> ${neu.label}`,
    replaced,
  };
  return { changes, verify, report };
}

/** Plan the rename; with `yes` write it, all files or none. An EditError becomes the error report. */
export function runWebRename(repoRoot: string, cli: Partial<C4pmConfig>, req: WebRenameRequest, opts: { yes?: boolean }): WriteReport {
  let plan: TextReplacePlan;
  try {
    plan = planWebRename(repoRoot, cli, req);
  } catch (e) {
    if (e instanceof EditError) return editErrorReport(COMMAND, opts, e);
    throw e;
  }
  return opts.yes === true ? commitCodeAndPlan(plan.changes, plan.verify, null, plan.report) : plan.report;
}
