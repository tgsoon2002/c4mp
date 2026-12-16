import * as path from 'path';
import type { FileOutline, Plan, PlanElement, PlanFinding, Snapshot } from '../types';
import { BOARD_FILE_ID } from '../board/check';
import { fileOfId } from './group';

/**
 * E3 (b813): what locateFinding reads. `boardFile` and `simDir` are absolute (boardFileFor / simDirFor of the project),
 * null without a project; `boardText` is the board file's text, null when it is missing or unreadable.
 */
export interface LocateContext {
  plan: Plan | null;
  snapshot: Snapshot;
  boardFile: string | null;
  boardText: string | null;
  simDir: string | null;
}

/** Where a finding is shown: `file` repo-relative (plan, code) or absolute (board, sim); `line` 1-based. */
export interface FindingLocation {
  file: string;
  line: number;
  endLine: number | null;
}

/** A path to a file in a folder (`a/b.ts`, `../.c4mp/x/io/home.html`): one `/`, a file name with an extension, no space. */
const PATH_LIKE = /^[^\s#]*\/[^\s#/]+\.[A-Za-z0-9]+$/;
/** An s-item id, alone or with a step or stage part (`s-1`, `s-1:2-3`, `s-1:stage-2`). */
const SIM_ITEM = /^(s-[1-9][0-9]*)(?::|$)/;
/** The `<file>:<line>` a parse-error message starts with (checkPlan writes `${issue.file}:${issue.line} ...`). */
const FILE_LINE = /^(.+?):(\d+)(?=\s|$)/;

const elementsOf = new WeakMap<Plan, Map<string, PlanElement>>();
const outlinesOf = new WeakMap<Snapshot, Map<string, FileOutline>>();
let boardLines: { text: string; lines: Map<string, number> } | null = null;

function elementIndex(plan: Plan): Map<string, PlanElement> {
  let m = elementsOf.get(plan);
  if (!m) { m = new Map(plan.elements.map((e) => [e.id, e])); elementsOf.set(plan, m); }
  return m;
}

function outlineIndex(snapshot: Snapshot): Map<string, FileOutline> {
  let m = outlinesOf.get(snapshot);
  if (!m) { m = new Map(snapshot.files.map((f) => [f.file, f])); outlinesOf.set(snapshot, m); }
  return m;
}

/** id -> line of its `"id": "<id>"` in the board text (the first one); one text is kept, so a run reads it once. */
function boardIdLines(text: string): Map<string, number> {
  if (boardLines?.text === text) return boardLines.lines;
  const lines = new Map<string, number>();
  text.split('\n').forEach((s, i) => {
    const m = /"id"\s*:\s*"([^"\\]+)"/.exec(s);
    if (m && !lines.has(m[1])) lines.set(m[1], i + 1);
  });
  boardLines = { text, lines };
  return lines;
}

const at = (file: string, line: number, endLine: number | null = null): FindingLocation => ({ file, line, endLine });

function elementAt(el: PlanElement): FindingLocation {
  return at(el.source.file, el.source.line, el.source.endLine ?? null);
}

function isFileId(id: string, ctx: LocateContext): boolean {
  return outlineIndex(ctx.snapshot).has(id) || (ctx.plan?.files.includes(id) ?? false) || PATH_LIKE.test(id);
}

/**
 * E3 (b813): the file and line of one check finding, in this order (PHASE_17_PLAN 4.4):
 * 1. a plan element id: its `.c4` source line .. endLine; an edge id `A -> B` (layer rules): the element A;
 * 2. `parse-error`: the `<file>:<line>` its message starts with, else the id file at line 1;
 * 3. `path#name`: the code element's startLine .. endLine in the snapshot, else that file at line 1;
 * 4. a file id (snapshot or plan file, or a path to a file): line 1;
 * 5. a board item id: its `"id": "<id>"` line in board.json; `board.json` itself or an unseen `b<N>`: line 1;
 * 6. an s-item id (`s-<N>`, with any `:step` part): `<simDir>/s-<N>.json` line 1; a `sim-parse` file name: that file.
 * Null when nothing matches: the caller (locateFindings) puts it on the first plan file. Pure, no fs.
 */
export function locateFinding(f: PlanFinding, ctx: LocateContext): FindingLocation | null {
  const elements = ctx.plan ? elementIndex(ctx.plan) : null;
  const el = elements?.get(f.id);
  if (el) return elementAt(el);
  const edge = f.id.split(' -> ');
  if (edge.length === 2 && elements?.has(edge[0])) return elementAt(elements.get(edge[0])!);

  if (f.rule === 'parse-error') {
    const m = FILE_LINE.exec(f.message);
    return m ? at(m[1], Number(m[2])) : at(f.id, 1);
  }

  const file = fileOfId(f.id);
  if (file !== null) {
    const name = f.id.slice(file.length + 1);
    const code = outlineIndex(ctx.snapshot).get(file)?.elements.find((e) => e.name === name);
    if (code) return at(file, code.startLine, code.endLine);
    if (isFileId(file, ctx)) return at(file, 1);
  }
  if (isFileId(f.id, ctx)) return at(f.id, 1);

  if (ctx.boardFile !== null) {
    const line = ctx.boardText !== null ? boardIdLines(ctx.boardText).get(f.id) : undefined;
    if (line !== undefined) return at(ctx.boardFile, line);
    if (f.id === BOARD_FILE_ID || /^b[0-9]+$/.test(f.id)) return at(ctx.boardFile, 1);
  }

  if (ctx.simDir !== null) {
    const sim = SIM_ITEM.exec(f.id);
    if (sim) return at(path.join(ctx.simDir, `${sim[1]}.json`), 1);
    if (f.rule === 'sim-parse' && f.id.endsWith('.json')) return at(path.join(ctx.simDir, f.id), 1);
  }
  return null;
}
