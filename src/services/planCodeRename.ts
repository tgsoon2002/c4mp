/**
 * ED-4 slice 3 (b1003): the plan edit of a code rename. `renameRefsEdit` rewrites the plan links (`link path#old`) and
 * the test `case` values that name the renamed code; `codeRenamePlanEdit` composes it with the c-item rename (Q5, D2,
 * D3): `renameEdit` first (a rename cannot be chained and must start from the real state), then a PlanEditChain with
 * the link, case and title edits addressed by the NEW fqn, as ONE PlanEdit for the gated write.
 * L3 (Plan editing): imports Plan editing, Plan files (.c4) and Plan reading and names; nothing from src/cli, src/mcp,
 * src/query or src/sim.
 */
import type { Plan, PlanElement } from '../types';
import { replaceLinkValues, replaceTestCaseValues } from '../c4/editLink';
import { locateElement } from '../c4/editMeta';
import { localId, TEST_NAME_SEP } from '../names';
import { parsePlanTexts } from '../plan/parser';
import { renameEdit } from './planMove';
import type { MoveEditResult } from './planMove';
import { PlanEditChain } from './planEditChain';
import { setEdit } from './planOps';
import type { EditResult, PlanEdit } from './planOps';
import { cmdError, targetInfoOf } from './planState';
import type { CmdError, PlanState } from './planState';

/** What a code rename asks of the plan: `rel` the file (repo-relative), `from`/`to` the whole old and new name (`Class.m`; a test case `describe › it`, ` > ` accepted), `cItems` whether c-items follow (Q5), `members` (a class, b1300): links and test cases of `from.x` follow too. */
export interface CodeRenameReq { rel: string; from: string; to: string; kind: 'code' | 'test'; cItems: boolean; members?: true }

/** rewriteRefs result: the edit (a refusal when nothing names the old code) and how many link values and test cases it rewrote. */
export interface RefsOutcome { result: EditResult; links: number; cases: number }

/** Result of codeRenamePlanEdit: `edit` null = the plan needs no change; `cItem` = the c-item whose id was renamed. */
export type CodeRenamePlan =
  | { ok: true; edit: PlanEdit | null; links: number; cases: number; cItem: { from: string; to: string } | null }
  | { ok: false; error: CmdError };

const refuse = (message: string, code: CmdError['code'] = 'invalid'): EditResult => ({ ok: false, error: cmdError(code, message), target: null });

/** The name as the plan stores it: a test case name uses ` › ` (the ASCII ` > ` is accepted). */
const asName = (req: CodeRenameReq, name: string): string => (req.kind === 'test' ? name.split(' > ').join(TEST_NAME_SEP) : name);

/** The link of `el` names `rel#name` (the `#name` tail, the path resolved). */
const linksName = (req: CodeRenameReq, l: PlanElement['links'][number], name: string): boolean => l.path === req.rel && l.name !== null && asName(req, l.name) === name;

/**
 * Rewrite every plan link `path#from` (any element whose link path is `rel`) to `#to` and every test `case` `rel#from`
 * to `rel#to`, element by element, index-aligned with `el.links` / `el.tests` (refused when the .c4 text has another
 * count, as unlinkEdit does). Post: no link or case reads the old value and every rewritten one reads the new value.
 * Nothing names the old code: refused `not-found` (the caller decides what that means).
 */
export function rewriteRefs(state: PlanState, req: CodeRenameReq): RefsOutcome {
  const none = (message: string, code: CmdError['code'] = 'invalid'): RefsOutcome => ({ result: refuse(message, code), links: 0, cases: 0 });
  const from = asName(req, req.from);
  const to = asName(req, req.to);
  if (from === to || to === '') return none(`nothing to rename: ${req.to || '(empty)'} is the current name or empty`);
  const oldCase = `${req.rel}#${from}`;
  const newCase = `${req.rel}#${to}`;
  // b1300: the new name of a plan name, null when the rename does not touch it; with `members` also `Class.m`
  const renamed = (name: string): string | null =>
    (name === from ? to : req.members && name.startsWith(`${from}.`) ? `${to}${name.slice(from.length)}` : null);
  const linkTo = (l: PlanElement['links'][number]): string | null => (l.path === req.rel && l.name !== null ? renamed(asName(req, l.name)) : null);
  const caseTo = (id: string): string | null => {
    const name = id.startsWith(`${req.rel}#`) ? renamed(id.slice(req.rel.length + 1)) : null;
    return name === null ? null : `${req.rel}#${name}`;
  };
  const casesOf = (el: PlanElement): { old: string; to: string }[] => [...new Set((el.tests ?? []).map(t => t.case))]
    .flatMap(old => { const next = old ? caseTo(old) : null; return old && next !== null ? [{ old, to: next }] : []; });
  let texts = state.texts;
  let links = 0;
  let cases = 0;
  let target: PlanElement | null = null;
  const hits: { id: string; links: Map<number, string>; cases: { to: string; count: number }[] }[] = [];
  for (const el of state.plan.elements) {
    const linkAt = new Map(el.links.flatMap((l, i): [number, string][] => { const next = linkTo(l); return next === null ? [] : [[i, next]]; }));
    const caseHits = casesOf(el);
    if (linkAt.size === 0 && caseHits.length === 0) continue;
    const file = el.source.file;
    const text = texts.get(file);
    const spans = text === undefined ? null : locateElement(text, el.id);
    if (text === undefined || !spans) return none(`${el.id} cannot be located in ${file} (not a plan file read by this command); nothing written`);
    if (linkAt.size > 0 && el.links.length !== spans.linkLines.length) {
      return none(`the links of ${el.id} cannot be matched to its text lines (${el.links.length} read, ${spans.linkLines.length} found in ${file}); nothing written`);
    }
    if (caseHits.length > 0 && (el.tests ?? []).length !== spans.tests.length) {
      return none(`the test cases of ${el.id} cannot be matched to its text (${(el.tests ?? []).length} read, ${spans.tests.length} found in ${file}); nothing written`);
    }
    let edited = text;
    if (linkAt.size > 0) {
      let k = 0;
      const r = replaceLinkValues(edited, el.id, raw => {
        const next = linkAt.get(k++);
        return next === undefined ? null : `${raw.slice(0, raw.indexOf('#') + 1)}${next}`;
      });
      edited = r.text;
      links += r.count;
    }
    const caseCounts: { to: string; count: number }[] = [];
    for (const c of caseHits) {
      const r = replaceTestCaseValues(edited, el.id, c.old, c.to);
      edited = r.text;
      cases += r.count;
      caseCounts.push({ to: c.to, count: (el.tests ?? []).filter(t => t.case === c.old).length });
    }
    texts = new Map(texts).set(file, edited);
    hits.push({ id: el.id, links: linkAt, cases: caseCounts });
    target ??= el;
  }
  if (target === null || links + cases === 0) return none(`no plan link or test case names ${req.rel}#${from}`, 'not-found');
  const after = parsePlanTexts(state.repoRoot, texts);
  const post = (plan: Plan): string | null => {
    for (const el of plan.elements) {
      if (el.links.some(l => linkTo(l) !== null)) return `${el.id} still links ${oldCase} after the edit`;
      if (casesOf(el).length > 0) return `${el.id} still has the test case ${oldCase} after the edit`;
    }
    for (const h of hits) {
      const el = plan.elements.find(e => e.id === h.id);
      if (!el) return `${h.id} is gone after the edit`;
      if (![...h.links].every(([i, name]) => el.links[i] !== undefined && linksName(req, el.links[i], name))) return `a link of ${h.id} does not read ${newCase} after the edit`;
      if (h.cases.some(c => (el.tests ?? []).filter(t => t.case === c.to).length < c.count)) return `a test case of ${h.id} does not read ${newCase} after the edit`;
    }
    return null;
  };
  const notes = [`${links} plan link${links === 1 ? '' : 's'} and ${cases} test case${cases === 1 ? '' : 's'} rewritten: ${oldCase} -> ${newCase}`];
  const edit: PlanEdit = { target: targetInfoOf(target), newTexts: texts, after, post, notes, needsScan: false, lost: [], linkChecks: [] };
  return { result: { ok: true, edit }, links, cases };
}

/** The plan edit of the links and test cases of a code rename, as an EditResult for a PlanEditChain (see rewriteRefs). */
export function renameRefsEdit(state: PlanState, req: CodeRenameReq): EditResult {
  return rewriteRefs(state, req).result;
}

/** One relation as a comparable text. */
const relKeys = (plan: Plan): string => JSON.stringify(plan.relations.map(r => [r.from, r.to, r.label]).sort());

/** The last segment of a code name (`Class.m`) or of a test case name (`describe › it`). */
function lastOfName(req: CodeRenameReq, name: string): string {
  return (req.kind === 'test' ? name.split(TEST_NAME_SEP) : name.split('.')).pop() as string;
}

/** D3 (b1009): the c-items a code rename touches: they link the code (`link rel#from`) and carry its old name as local id or title (full or last segment). None without `req.cItems`. */
export function cItemsOfRename(state: PlanState, req: CodeRenameReq): PlanElement[] {
  if (!req.cItems) return [];
  const from = asName(req, req.from);
  const last = lastOfName(req, from);
  return state.plan.elements.filter(el => el.links.some(l => linksName(req, l, from)) && (localId(el.id) === last || el.title === from || el.title === last));
}

/**
 * The whole plan edit of a code rename (b671 4.4a). 1. Q5/D3: the c-item that links the code and has the old name as
 * its id or title (id: renamed by `renameEdit` so every reference and wireframe follows; D2: an id already taken
 * refuses everything, an id the plan cannot take keeps the c-item with a note). 2. A PlanEditChain on the state the
 * rename returns: `renameRefsEdit`, then `setEdit(title)` on the new fqn. 3. One PlanEdit: the chain texts, `moved`,
 * `wireframes` and `report.rewritten` of the rename, needsScan false (the code is not renamed yet when the gate runs).
 * Its post holds on the FINAL plan: the chain's own posts, plus the rename's shape (same elements, every moved id
 * once, no old id, same relations as the rename left them); the rename's own post is proven on the rename's plan
 * (it compares titles and links with the plan before the edit, which this edit changes on purpose).
 * `edit` null: nothing in the plan names the code.
 */
export function codeRenamePlanEdit(state: PlanState, req: CodeRenameReq): CodeRenamePlan {
  const from = asName(req, req.from);
  const to = asName(req, req.to);
  const linked = cItemsOfRename(state, req);
  const notes: string[] = [];
  let built: Extract<MoveEditResult, { ok: true }> | null = null;
  let cur = state;
  const idEl = linked.find(el => localId(el.id) === lastOfName(req, from));
  if (idEl) {
    const newId = lastOfName(req, to);
    const newFqn = idEl.parent === null ? newId : `${idEl.parent}.${newId}`;
    if (newFqn !== idEl.id && state.plan.elements.some(e => e.id === newFqn)) {
      return { ok: false, error: cmdError('invalid', `${newFqn} already exists: the c-item ${idEl.id} cannot take the id '${newId}'; nothing renamed`) };
    }
    const r = newFqn === idEl.id ? null : renameEdit(state, idEl.id, newId);
    if (r && r.ok) {
      const why = r.post(r.after);
      if (why !== null) return { ok: false, error: cmdError('invalid', `the c-item rename failed its own check: ${why}`) };
      built = r;
      cur = { ...state, texts: r.newTexts, plan: r.after };
    } else if (r) {
      notes.push(`the c-item ${idEl.id} keeps its id (cannot be renamed to '${newId}': ${r.problems.join('; ')})`);
    }
  }
  const nowId = (id: string): string => built?.moved.get(id) ?? id;
  const chain = new PlanEditChain(cur);
  let links = 0;
  let cases = 0;
  const refs = chain.apply(s => {
    const o = rewriteRefs(s, req);
    links = o.links;
    cases = o.cases;
    return o.result;
  });
  if (!refs.ok && refs.error.code !== 'not-found') return { ok: false, error: refs.error };
  for (const el of linked) {
    const title = el.title === from ? to : el.title === lastOfName(req, from) ? lastOfName(req, to) : null;
    if (title === null) continue;
    const r = chain.apply(s => setEdit(s, nowId(el.id), [{ key: 'title', value: title }]));
    if (!r.ok) return { ok: false, error: r.error };
  }
  const chained = chain.edit();
  const cItem = idEl && built ? { from: idEl.id, to: nowId(idEl.id) } : null;
  if (chained === null && built === null) return { ok: true, edit: null, links, cases, cItem };
  const final = chain.state;
  const target = chained?.target ?? targetInfoOf(final.plan.elements.find(e => e.id === nowId((idEl as PlanElement).id)) as PlanElement);
  const renamed = built;
  const post = (plan: Plan): string | null => {
    const why = chained?.post(plan) ?? null;
    if (why !== null || renamed === null) return why;
    if (plan.elements.length !== renamed.after.elements.length) return `the edit changed the number of elements (${renamed.after.elements.length} -> ${plan.elements.length})`;
    const newIds = new Set(renamed.moved.values());
    for (const [oldId, newId] of renamed.moved) {
      if (plan.elements.filter(e => e.id === newId).length !== 1) return `${newId} should exist exactly once after the edit`;
      if (!newIds.has(oldId) && plan.elements.some(e => e.id === oldId)) return `${oldId} still exists after the edit`;
    }
    return relKeys(plan) === relKeys(renamed.after) ? null : 'the relations after the edit differ from the relations after the c-item rename';
  };
  const edit: PlanEdit = {
    target, newTexts: final.texts, after: final.plan, post, needsScan: false, lost: [], linkChecks: [],
    notes: [...new Set([...(built?.notes ?? []), ...(chained?.notes ?? []), ...notes])],
    ...(built ? { moved: built.moved, wireframes: built.wireframes, report: { rewritten: built.rewritten } } : {}),
  };
  return { ok: true, edit, links, cases, cItem };
}
