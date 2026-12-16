/**
 * b318 (PLANOPS-1): one pure builder per plan edit (link, set, add, relate). A builder takes the loaded plan state and
 * validated arguments and returns a `PlanEdit` (the new file texts, the postcondition, notes, which checks the gate needs)
 * or a refusal. It writes nothing and runs no scan. The command files (linkCmd, setCmd, addCmd, relateCmd) are thin
 * wrappers: parse options, load the state, call a builder, then `linkCheckError` and `runWrite` over `writeSpecOf`.
 * Bulk apply (later) folds the same builders and writes once through the same gate.
 * Each `parseXArgs` is the part that runs BEFORE the plan is loaded (so argument errors come first, as before).
 * b477: part of the Plan editing service (L3, with linkCheck.ts and fieldRules.ts); imports nothing from src/cli/.
 */
import * as fs from 'fs';
import * as path from 'path';
import { addElementText, addTargetOf } from '../c4/editAdd';
import type { AddElementSpec } from '../c4/editAdd';
import { addLinkText, removeLinkText } from '../c4/editLink';
import { addRelationText } from '../c4/editRelate';
import { setFieldsText } from '../c4/editSet';
import type { SetField } from '../c4/editSet';
import { addTestText, locateElement, locateModelBlock, removeElementMetadata, removeTestText, setElementMetadata } from '../c4/editMeta';
import { unifiedDiff } from '../c4/textDiff';
import { starterWireframe } from '../c4/wireframeRefs';
import { c4Id, isReservedId } from '../names';
import { loadSims } from '../sim/load';
import { derivedUid, UID_KEY } from '../util/uid';
import { addRuleOf, addableKinds, topLevelKinds } from '../plan/kinds';
import type { AddRule } from '../plan/kinds';
import { formatLink, parseLink } from '../plan/links';
import { isClaimModePlan } from '../c4/ownership';
import { parsePlanTexts } from '../plan/parser';
import { isTestRef } from '../util/testIds';
import { didYouMean, errorText } from '../util/text';
import { closestItems, lookupElement, pickOne } from '../util/lookup';
import type { LookupItem } from '../util/lookup';
import { planItems } from '../plan/planItems';
import { planRemoval } from '../c4/removeElement';
import type { Plan, PlanElement, PlanLink } from '../types';
import { timed } from '../log';
import { CLAIM_SWITCH_NOTE, cmdError, resolveTarget, scanWithPlan, targetInfoOf, withText } from './planState';
import type { Candidate, CmdError, Opts, PlanState, TargetInfo, WriteSpec } from './planState';
import { checkFieldValue, doneNeedsOwner } from './fieldRules';
import { linkProblems } from './linkCheck';
import { CMD_NAME } from '../constants';

/** One plan edit, ready for the gate. `lost` = element ids the edit removes (becomes the gate's `allowLost`). */
export interface PlanEdit {
  target: TargetInfo;
  /** The whole edited plan: every plan file with its new text. */
  newTexts: Map<string, string>;
  /** The plan parsed from `newTexts`. */
  after: Plan;
  /** Postcondition on the edited plan (in memory and again on the plan re-read from disk). String = failure reason. */
  post: (plan: Plan) => string | null;
  notes: string[];
  /** The gate needs the full check scan. */
  needsScan: boolean;
  lost: string[];
  /** Links of `fqn` that must resolve (needs a scan); `only` picks which of its links are checked (default all). */
  linkChecks: { fqn: string; only?: (l: PlanLink) => boolean }[];
  /** plan move / rename (PLAN_MOVE.md 4): the gate's old -> new map, wireframe edits, extra report fields. */
  moved?: WriteSpec['moved'];
  wireframes?: WriteSpec['wireframes'];
  report?: WriteSpec['report'];
  /** plan remove --test (Phase 26, A8): the test blocks the edit removes (the gate's `allowLostTests`). */
  lostTests?: WriteSpec['allowLostTests'];
}

/** `done` (b325): the refusal only says the edit is already in the plan (plan apply skips the op; single commands refuse as before). */
export type EditResult = { ok: true; edit: PlanEdit } | { ok: false; error: CmdError; target: TargetInfo | null; done?: true };

const refuse = (error: CmdError, target: TargetInfo | null = null): EditResult => ({ ok: false, error, target });
/** b325: a refusal that means "already done" (see EditResult). */
const already = (error: CmdError, target: TargetInfo | null = null): EditResult => ({ ok: false, error, target, done: true });
export const isCmdError = (x: unknown): x is CmdError => typeof x === 'object' && x !== null && 'code' in x && 'message' in x;
const optString = (opts: Opts, k: string): string | undefined => (typeof opts[k] === 'string' ? (opts[k] as string) : undefined);

/** `a, b or c`. */
export const orList = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`);

/** The gate/write input of an edit; `opts` carries yes, force, check, json. */
export function writeSpecOf(command: string, opts: Opts, state: PlanState, edit: PlanEdit): WriteSpec {
  return {
    command, opts, state, target: edit.target, newTexts: edit.newTexts, notes: edit.notes, scan: edit.needsScan,
    allowLost: edit.lost, post: edit.post,
    ...(edit.moved ? { moved: edit.moved } : {}),
    ...(edit.wireframes ? { wireframes: edit.wireframes } : {}),
    ...(edit.report ? { report: edit.report } : {}),
    ...(edit.lostTests ? { allowLostTests: edit.lostTests } : {}),
  };
}

/**
 * Run the edit's link checks (one scan). Returns the refusal, or null when every checked link resolves.
 * A scan that cannot run is a refusal too (nothing is written).
 */
export function linkCheckError(state: PlanState, edit: PlanEdit): CmdError | null {
  if (edit.linkChecks.length === 0) return null;
  try {
    const problems = timed('link check', () => edit.linkChecks.flatMap(c => linkProblems(state, edit.after, c.fqn, c.only)));
    if (problems.length > 0) return cmdError('invalid', problems.join('\n'));
  } catch (err) {
    return cmdError('invalid', `the link check could not run, nothing written: ${errorText(err)}`);
  }
  return null;
}

// --- link ----------------------------------------------------------------------------------------------------

export interface LinkArgs { rel: string; frag: string | null; linkArg: string; title?: string }

const sameLink = (a: PlanLink, b: PlanLink): boolean =>
  a.path === b.path && a.name === b.name && a.lines?.start === b.lines?.start && a.lines?.end === b.lines?.end;

export function parseLinkArgs(linkArg: string, title?: string): LinkArgs | CmdError {
  const hash = linkArg.indexOf('#');
  const rel = (hash < 0 ? linkArg : linkArg.slice(0, hash)).replace(/^\.\//, '');
  const frag = hash < 0 ? null : linkArg.slice(hash + 1);
  if (rel === '' || frag === '' || path.isAbsolute(rel)) {
    return cmdError('invalid', `the link must be a repo-relative path or path#name, got '${linkArg}'`);
  }
  if (title !== undefined) {
    const bad = checkFieldValue('title', title);
    if (bad) return cmdError('invalid', bad);
  }
  return { rel, frag, linkArg, ...(title !== undefined ? { title } : {}) };
}

export function linkEdit(state: PlanState, target: string, args: LinkArgs): EditResult {
  const resolved = resolveTarget(state, target, { codeToo: true });
  if (!resolved.ok) return refuse(resolved.error);
  const el = resolved.el;
  const info = targetInfoOf(el);
  if (el.kind === 'subregion') return refuse(cmdError('invalid', `${el.id} is a subregion: a subregion claims nothing; link one of its components`), info);

  const file = el.source.file;
  const oldText = state.texts.get(file);
  if (oldText === undefined) return refuse(cmdError('invalid', `the file of the element is not a plan file read by this command: ${file}`), info);

  const linkText = formatLink(args.rel, path.posix.dirname(file), args.frag, state.repoRoot);
  let edited: ReturnType<typeof addLinkText>;
  try {
    edited = addLinkText(oldText, el.id, linkText, args.title);
  } catch (err) {
    return refuse(cmdError('invalid', errorText(err)), info);
  }
  if (!edited.changed) return refuse(cmdError('invalid', `could not edit ${el.id} in ${file} (text not editable)`), info);
  const newTexts = withText(state, file, edited.text);

  const after = parsePlanTexts(state.repoRoot, newTexts);
  const afterEl = after.elements.find(e => e.id === el.id);
  if (!afterEl || afterEl.links.length !== el.links.length + 1) {
    return refuse(cmdError('invalid', `the new link was not read back from the edited text (${linkText})`), info);
  }
  if (afterEl.links.every(l => el.links.some(b => sameLink(b, l)))) {
    return already(cmdError('invalid', `${el.id} already links ${args.linkArg}; nothing added`), info);
  }

  const notes: string[] = [];
  if (args.frag !== null && !isClaimModePlan(state.plan) && isClaimModePlan(after)) notes.push(CLAIM_SWITCH_NOTE);

  return {
    ok: true,
    edit: {
      target: info, newTexts, after, notes, needsScan: true, lost: [],
      linkChecks: [{ fqn: el.id, only: l => !el.links.some(b => sameLink(b, l)) }],
      post: plan => {
        const now = plan.elements.find(e => e.id === el.id);
        if (!now || now.links.length !== el.links.length + 1) return `${el.id} should have ${el.links.length + 1} links after the edit`;
        return null;
      },
    },
  };
}

/** A uid written as UID_RE, found inside a line (the anchors of UID_RE would only match a whole string). */
const UID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function addUidsInText(text: string, into: Set<string>): void {
  const found = text.match(UID_IN_TEXT);
  UID_IN_TEXT.lastIndex = 0;
  if (found) for (const uid of found) into.add(uid.toLowerCase());
}

/**
 * b1098: the next free uid derived from `base`. The same base gives the same uid. When that uid is already taken,
 * the next candidate is derived from `base #2`, `base #3`, ... and never from a random source.
 */
export function firstFreeDerivedUid(taken: ReadonlySet<string>, base: string): string {
  let uid = derivedUid(base);
  for (let n = 2; taken.has(uid); n++) {
    if (n > taken.size + 2) throw new Error(`no free derived uid for ${base}`);
    uid = derivedUid(`${base} #${n}`);
  }
  return uid;
}

/**
 * b1098: uids still referenced: every plan element's uid, every uid written in a plan file, and every uid a sim
 * file of this project still names. An add right after a remove must not reuse one of these.
 */
export function referencedUids(state: PlanState): Set<string> {
  const taken = new Set<string>();
  for (const el of state.plan.elements) {
    const uid = el.metadata[UID_KEY];
    if (typeof uid === 'string' && uid !== '') taken.add(uid);
  }
  for (const text of state.texts.values()) addUidsInText(text, taken);
  if (state.project) for (const text of loadSims(state.project).texts.values()) addUidsInText(text, taken);
  return taken;
}

/**
 * b1098: the uid a dry run prints and `--yes` writes. Derived from the plan as read (`planShape`), the kind of edit
 * and the fqn or target, the same idea as plan apply. The same request on an unchanged plan gives the same uid; a
 * changed plan gives another. A hit on a uid still referenced takes the next derived candidate.
 */
export function mintPlanUid(state: PlanState, kind: string, target: string): string {
  return firstFreeDerivedUid(referencedUids(state), `${kind} ${derivedUid(planShape(state.plan))} ${target}`);
}

/** b899: give the element `fqn` (any kind, planned code too) a new uid. Sims store uids only and mint one when the element has none. b1098: derived from the plan and the fqn, so a dry run and --yes agree. */
export function uidEdit(state: PlanState, fqn: string): EditResult {
  const el = state.plan.elements.find(e => e.id === fqn);
  if (!el) return refuse(cmdError('not-found', `no element ${fqn}`));
  const info = targetInfoOf(el);
  if (el.metadata[UID_KEY] !== undefined) return refuse(cmdError('invalid', `${fqn} already has uid ${el.metadata[UID_KEY]}; nothing added`), info);
  const file = el.source.file;
  const oldText = state.texts.get(file);
  if (oldText === undefined) return refuse(cmdError('invalid', `the file of the element is not a plan file read by this command: ${file}`), info);
  const uid = mintPlanUid(state, 'plan uid', fqn);
  const edited = setElementMetadata(oldText, fqn, UID_KEY, uid);
  if (!edited.changed) return refuse(cmdError('invalid', `could not add a uid to ${fqn} in ${file} (text not editable)`), info);
  const newTexts = withText(state, file, edited.text);
  return {
    ok: true,
    edit: {
      target: { uid, fqn, kind: el.kind }, newTexts, after: parsePlanTexts(state.repoRoot, newTexts),
      notes: [], needsScan: false, lost: [], linkChecks: [],
      post: plan => {
        const now = plan.elements.filter(e => e.id === fqn);
        return now.length === 1 && now[0].metadata[UID_KEY] === uid ? null : `${fqn} should have uid ${uid} after the edit`;
      },
    },
  };
}

/** `path[#name | #Lx-Ly]` of a link as the user types it (for refusal texts). */
const linkLabel = (l: PlanLink): string =>
  l.path + (l.name ? `#${l.name}` : l.lines ? `#L${l.lines.start}${l.lines.end !== l.lines.start ? `-L${l.lines.end}` : ''}` : '');

/**
 * b904 plan unlink: remove the one body link line of the target that matches `args.linkArg` (path[#name], titles
 * ignored). Refused when none matches, when several lines match (hand-made duplicates) or when the read links cannot
 * be paired with the text lines. The gate scans afterwards, so a removal that leaves code unowned is refused there.
 */
export function unlinkEdit(state: PlanState, target: string, args: LinkArgs): EditResult {
  const resolved = resolveTarget(state, target, { codeToo: true });
  if (!resolved.ok) return refuse(resolved.error);
  const el = resolved.el;
  const info = targetInfoOf(el);
  if (el.kind === 'subregion') return refuse(cmdError('invalid', `${el.id} is a subregion: a subregion claims nothing; it has no link to remove`), info);

  const file = el.source.file;
  const oldText = state.texts.get(file);
  if (oldText === undefined) return refuse(cmdError('invalid', `the file of the element is not a plan file read by this command: ${file}`), info);

  const want = parseLink(args.linkArg, '_.c4');
  const hits = el.links.flatMap((l, i) => (sameLink(l, want) ? [i] : []));
  const removeHint = `to delete the whole element use c4mp plan remove ${el.id}`;
  if (hits.length === 0) {
    const have = el.links.length === 0 ? 'it has no links' : `links: ${el.links.map(linkLabel).join(', ')}`;
    return already(cmdError('invalid', `${el.id} has no link '${args.linkArg}' (${have}); ${removeHint}`), info);
  }
  if (hits.length > 1) {
    return refuse(cmdError('invalid', `${el.id} has ${hits.length} link lines for '${args.linkArg}': a hand edit made duplicates (plan link refuses a second identical link); remove the extra line from the .c4 file by hand and run ${CMD_NAME} plan unlink again`), info);
  }
  const lines = locateElement(oldText, el.id)?.linkLines.length ?? 0;
  if (el.links.length !== lines) {
    return refuse(cmdError('invalid', `the links of ${el.id} cannot be matched to its text lines (${el.links.length} read, ${lines} found in ${file}); nothing written`), info);
  }

  const edited = removeLinkText(oldText, el.id, hits[0]);
  if (!edited.changed) return refuse(cmdError('invalid', `could not remove the link of ${el.id} in ${file} (text not editable)`), info);
  const newTexts = withText(state, file, edited.text);
  return {
    ok: true,
    edit: {
      target: info, newTexts, after: parsePlanTexts(state.repoRoot, newTexts), notes: [], needsScan: true, lost: [], linkChecks: [],
      post: plan => {
        const now = plan.elements.find(e => e.id === el.id);
        return now && now.links.length === el.links.length - 1 ? null : `${el.id} should have ${el.links.length - 1} links after the edit`;
      },
    },
  };
}

// --- set -----------------------------------------------------------------------------------------------------

const SET_META_KEYS = ['status', 'owner', 'sprint', 'priority', 'signature', 'purpose', 'shape', 'role'];   // shape: C1 C2 (b834), a person's head; role: b908, a foundation component
/** b908: the keys `plan set --unset` may remove (the metadata keys). */
export const SET_UNSET_KEYS = SET_META_KEYS;
const SET_BODY_KEYS = ['title', 'description', 'technology'];
export const SET_ALLOWED_KEYS = [...SET_META_KEYS, ...SET_BODY_KEYS];
const SET_NEVER_KEYS = ['uid', 'layout'];

/** `key=value` pairs, split on the FIRST `=` (the value may contain `=`); every key and value is checked. */
export function parseSetArgs(pairs: string[]): SetField[] | CmdError {
  const out: SetField[] = [];
  for (const p of pairs) {
    const eq = p.indexOf('=');
    if (eq <= 0) return cmdError('invalid', `'${p}' is not key=value`);
    const key = p.slice(0, eq);
    if (SET_NEVER_KEYS.includes(key)) {
      return cmdError('invalid', `${key} cannot be changed with set (${key === 'uid' ? `uids are written by ${CMD_NAME} plan ids and ${CMD_NAME} plan add` : `layout is written by ${CMD_NAME} plan apply-layout`})`);
    }
    if (!SET_ALLOWED_KEYS.includes(key)) {
      const m = didYouMean(key, SET_ALLOWED_KEYS);   // b219
      return cmdError('invalid', `unknown key '${key}'${m ? `, did you mean '${m}'?` : '.'} Allowed: ${SET_ALLOWED_KEYS.join(', ')}`);
    }
    if (out.some(f => f.key === key)) return cmdError('invalid', `key '${key}' is given twice`);
    out.push({ key, value: p.slice(eq + 1) });
  }
  for (const f of out) {
    const bad = checkFieldValue(f.key, f.value);
    if (bad) return cmdError('invalid', bad);
  }
  return out;
}

/** b908: the keys of `plan set --unset`: metadata keys only (SET_UNSET_KEYS); uid/layout as in parseSetArgs; not also set. */
export function parseUnsetArgs(keys: string[], fields: SetField[]): string[] | CmdError {
  const out: string[] = [];
  for (const key of keys) {
    if (SET_NEVER_KEYS.includes(key)) return cmdError('invalid', `${key} cannot be removed with set (${key === 'uid' ? `uids are written by ${CMD_NAME} plan ids and ${CMD_NAME} plan add` : `layout is written by ${CMD_NAME} plan apply-layout`})`);
    if (!SET_UNSET_KEYS.includes(key)) {
      const m = didYouMean(key, SET_UNSET_KEYS);
      return cmdError('invalid', `--unset takes a metadata key${m ? `; did you mean '${m}'?` : '.'} Allowed: ${SET_UNSET_KEYS.join(', ')}`);
    }
    if (out.includes(key) || fields.some(f => f.key === key)) return cmdError('invalid', `key '${key}' is given twice`);
    out.push(key);
  }
  return out;
}

/** Does the parsed element already hold this value? */
function isCurrent(el: { title: string; description: string | null; technology: string | null; metadata: Record<string, string> }, f: SetField): boolean {
  if (f.key === 'title') return el.title === f.value;
  if (f.key === 'description') return el.description === f.value;
  if (f.key === 'technology') return el.technology === f.value;
  return el.metadata[f.key] === f.value;
}

export function setEdit(state: PlanState, target: string, fields: SetField[], unset: string[] = []): EditResult {
  const resolved = resolveTarget(state, target, { codeToo: true });
  if (!resolved.ok) return refuse(resolved.error);
  const el = resolved.el;
  const info = targetInfoOf(el);

  const status = fields.find(f => f.key === 'status')?.value;
  if (status !== undefined) {
    const problem = doneNeedsOwner(status, fields.find(f => f.key === 'owner')?.value ?? el.metadata.owner);
    if (problem) return refuse(cmdError('invalid', problem), info);
  }

  const file = el.source.file;
  const oldText = state.texts.get(file);
  if (oldText === undefined) return refuse(cmdError('invalid', `the file of the element is not a plan file read by this command: ${file}`), info);
  let edited: ReturnType<typeof setFieldsText>;
  try {
    edited = setFieldsText(oldText, el.id, fields);
    for (const key of unset) edited = { ...edited, text: removeElementMetadata(edited.text, el.id, key).text };   // b908
  } catch (err) {
    return refuse(cmdError('invalid', errorText(err)), info);
  }
  if (edited.text === oldText && (fields.some(f => !isCurrent(el, f)) || unset.some(k => el.metadata[k] !== undefined))) {
    return refuse(cmdError('invalid', `could not edit ${el.id} in ${file} (text not editable)`), info);
  }
  const newTexts = withText(state, file, edited.text);

  return {
    ok: true,
    edit: {
      target: info, newTexts, after: parsePlanTexts(state.repoRoot, newTexts), notes: [], lost: [], linkChecks: [],
      needsScan: status === 'done' || status === 'in-progress',
      post: plan => {
        const now = plan.elements.filter(e => e.id === el.id);
        if (now.length !== 1) return `${el.id} should exist exactly once after the edit, found ${now.length}`;
        for (const f of fields) if (!isCurrent(now[0], f)) return `${f.key} of ${el.id} is not '${f.value}' after the edit`;
        for (const k of unset) if (now[0].metadata[k] !== undefined) return `${k} of ${el.id} is still set after the edit`;
        return null;
      },
    },
  };
}

// --- relate --------------------------------------------------------------------------------------------------

export interface RelateArgs { label?: string }

export function parseRelateArgs(label?: string): RelateArgs | CmdError {
  if (label !== undefined) {
    const bad = checkFieldValue('label', label);
    if (bad) return cmdError('invalid', bad);
  }
  return label !== undefined ? { label } : {};
}

export function relateEdit(state: PlanState, fromArg: string, toArg: string, args: RelateArgs): EditResult {
  const from = resolveTarget(state, fromArg, { codeToo: true });
  if (!from.ok) return refuse({ ...from.error, message: `from: ${from.error.message}` });
  const to = resolveTarget(state, toArg, { codeToo: true });
  if (!to.ok) return refuse({ ...to.error, message: `to: ${to.error.message}` }, targetInfoOf(from.el));
  const info = targetInfoOf(from.el);

  if (from.el.id === to.el.id) return refuse(cmdError('invalid', `${from.el.id} cannot relate to itself`), info);
  const dup = state.plan.relations.find(r => r.from === from.el.id && r.to === to.el.id);
  if (dup) {
    const same = dup.label === (args.label ?? dup.label);   // b325: a different label is not "already done"
    return (same ? already : refuse)(cmdError('invalid', `${from.el.id} -> ${to.el.id} already exists${dup.label ? ` ('${dup.label}')` : ''}; nothing added`), info);
  }

  const file = from.el.source.file;
  const oldText = state.texts.get(file);
  if (oldText === undefined) return refuse(cmdError('invalid', `the file of the element is not a plan file read by this command: ${file}`), info);
  let edited: ReturnType<typeof addRelationText>;
  try {
    edited = addRelationText(oldText, from.el.id, to.el.id, args.label);
  } catch (err) {
    return refuse(cmdError('invalid', errorText(err)), info);
  }
  if (!edited.changed) return refuse(cmdError('invalid', `could not edit ${from.el.id} in ${file} (text not editable)`), info);
  const newTexts = withText(state, file, edited.text);

  const wantedLabel = args.label ?? null;
  return {
    ok: true,
    edit: {
      target: info, newTexts, after: parsePlanTexts(state.repoRoot, newTexts), notes: [], needsScan: false, lost: [], linkChecks: [],
      post: plan => {
        const now = plan.relations.filter(r => r.from === from.el.id && r.to === to.el.id);
        if (now.length !== 1) return `${from.el.id} -> ${to.el.id} should exist exactly once after the edit, found ${now.length}`;
        if (now[0].label !== wantedLabel) return `the label of ${from.el.id} -> ${to.el.id} is not as asked`;
        if (plan.relations.length !== state.plan.relations.length + 1) return 'the edit changed the number of relations by more than one';
        return null;
      },
    },
  };
}

// --- add -----------------------------------------------------------------------------------------------------

/** The word that stands for "a top-level kind, chosen with --as" (never guessed from the name: 'Admin' may be a person or a tool). */
export const ADD_CONTEXT = 'context';
const ADD_CODE_ONLY_KEYS = ['signature', 'purpose'];
const ADD_META_KEYS = ['status', 'owner', 'sprint', 'priority', 'signature', 'purpose'];
/** Keys `--meta` may not set: uid and layout are written by the tool, the rest have their own option (and value check). */
const ADD_META_REFUSED = ['uid', 'layout', ...ADD_META_KEYS];

export interface AddArgs {
  kindWord: string;
  kind: AddRule;
  name: string;
  meta: [string, string][];
  status?: string;
  title?: string;
  description?: string;
  tech?: string;
  parent?: string;
  id?: string;
  link?: string;
  /** `plan add test --case`: a hand link (test case id or role-test helper file). */
  case?: string;
}

/** Options `plan add test` takes besides --parent and --case (the rest describe an element, a test block has none). */
const ACCESSORY_REFUSED = ['as', 'title', 'id', 'description', 'tech', 'link', ...ADD_META_KEYS];

/** Options → validated add arguments (the checks that need no plan). `opts` uses the CLI option names. */
export function parseAddArgs(kindWordArg: string, name: string, opts: Opts): AddArgs | CmdError {
  let kindWord = kindWordArg;
  const as = optString(opts, 'as');
  if (kindWord === ADD_CONTEXT) {
    if (as === undefined || !topLevelKinds().includes(as)) {
      return cmdError('invalid', `plan add ${ADD_CONTEXT} needs --as ${orList(topLevelKinds())}${as === undefined ? '' : `, got '${as}'`}`);
    }
    kindWord = as;
  } else if (as !== undefined) {
    return cmdError('invalid', `--as is only for 'plan add ${ADD_CONTEXT}'`);
  }
  const kind = addRuleOf(kindWord);
  if (!kind) return cmdError('invalid', `kind must be one of ${[...addableKinds(), ADD_CONTEXT].join(', ')}, got '${kindWord}'`);
  const caseId = optString(opts, 'case');
  if (kind.accessory) {
    const extra = [...ACCESSORY_REFUSED.filter(k => optString(opts, k) !== undefined), ...(Array.isArray(opts.meta) && opts.meta.length > 0 ? ['meta'] : [])];
    if (extra.length > 0) return cmdError('invalid', `plan add ${kindWord} takes only --parent and --case, got ${extra.map(k => `--${k}`).join(', ')}`);
    for (const [k, v] of [['name', name], ['case', caseId]] as const) {
      if (v === undefined) continue;
      if (v.trim() === '' || /[\r\n]/.test(v)) return cmdError('invalid', `the test ${k} must be non-empty and on one line`);
    }
    return { kindWord, kind, name, meta: [], ...(optString(opts, 'parent') !== undefined ? { parent: optString(opts, 'parent') } : {}), ...(caseId !== undefined ? { case: caseId } : {}) };
  }
  if (caseId !== undefined) return cmdError('invalid', `--case is only for 'plan add test'`);

  const meta: [string, string][] = [];
  for (const k of ADD_META_KEYS) {
    const v = optString(opts, k);
    if (v === undefined) continue;
    if (ADD_CODE_ONLY_KEYS.includes(k) && !kind.code) return cmdError('invalid', `--${k} is only for planned-fn, planned-class and planned-type`);
    const bad = checkFieldValue(k, v);
    if (bad) return cmdError('invalid', bad);
    meta.push([k, v]);
  }
  // b210: --meta key=value (repeatable), split on the FIRST '='; the key may be dotted (index.<name>). The writer checks the key form.
  const metaArgs = Array.isArray(opts.meta) ? (opts.meta as string[]) : [];
  for (const p of metaArgs) {
    const eq = p.indexOf('=');
    if (eq <= 0) return cmdError('invalid', `--meta '${p}' is not key=value`);
    const k = p.slice(0, eq);
    if (ADD_META_REFUSED.includes(k)) return cmdError('invalid', `--meta cannot set '${k}'${k === 'uid' || k === 'layout' ? ' (written by the tool)' : ` (use --${k})`}`);
    if (meta.some(([mk]) => mk === k)) return cmdError('invalid', `metadata key '${k}' is given twice`);
    const bad = checkFieldValue(k, p.slice(eq + 1));
    if (bad) return cmdError('invalid', bad);
    meta.push([k, p.slice(eq + 1)]);
  }
  const status = optString(opts, 'status');
  const ownerProblem = doneNeedsOwner(status, optString(opts, 'owner'));
  if (ownerProblem) return cmdError('invalid', ownerProblem);
  const title = optString(opts, 'title');
  const description = optString(opts, 'description');
  const tech = optString(opts, 'tech');
  for (const [k, v] of [['name', name], ['title', title], ['description', description], ['tech', tech]] as const) {
    if (v === undefined) continue;
    const bad = checkFieldValue(k, v);
    if (bad) return cmdError('invalid', bad);
  }
  const defined = <T>(k: string, v: T | undefined) => (v !== undefined ? { [k]: v } : {});
  return {
    kindWord, kind, name, meta,
    ...defined('status', status), ...defined('title', title), ...defined('description', description), ...defined('tech', tech),
    ...defined('parent', optString(opts, 'parent')), ...defined('id', optString(opts, 'id')), ...defined('link', optString(opts, 'link')),
  };
}

/** `mintUid` makes the uid of the new element from its fqn: derived from the plan for plan add (b1098); plan apply passes its own (b1169). */
export function addEdit(state: PlanState, args: AddArgs, mintUid: (fqn: string) => string = (fqn) => mintPlanUid(state, 'plan add', fqn)): EditResult {
  if (args.kind.accessory) return addTestEdit(state, args);
  const { kindWord, kind, name, meta, status } = args;
  const isCode = kind.code;
  const topLevel = kind.parents.length === 0;

  // The parent rule is the kind table's (parents []: top level of the model, no --parent).
  let parentId: string | null = null;
  let file: string | undefined;
  let at: { extendIndex: number } | undefined;   // W5 (b301): the parent's extend block the child goes into
  if (topLevel) {
    if (args.parent !== undefined) return refuse(cmdError('invalid', `a ${kindWord} is a top-level element and takes no --parent`));
    // the model block of the file that holds the first system, else of the first plan file that has one
    const systemFile = state.plan.elements.find(e => e.kind === 'system')?.source.file;
    file = [...(systemFile !== undefined ? [systemFile] : []), ...state.texts.keys()].find(f => locateModelBlock(state.texts.get(f) ?? '') !== null);
    if (file === undefined) return refuse(cmdError('invalid', 'no plan file has a model { } block to add a top-level element to'));
  } else {
    if (args.parent === undefined) return refuse(cmdError('invalid', `a ${kindWord} goes under a ${orList(kind.parents)}: --parent <target> is required`));
    const parent = resolveTarget(state, args.parent);
    if (!parent.ok) return refuse(parent.error);
    if (!kind.parents.includes(parent.el.kind)) {
      return refuse(cmdError('invalid', `a ${kindWord} goes under a ${orList(kind.parents)}, but '${args.parent}' is a ${parent.el.kind}`));
    }
    parentId = parent.el.id;
    // W5 (b301, C13): the file that already holds the parent's children of the same view (addTargetOf)
    const target = addTargetOf(state.plan, state.texts, parentId, kind.plan);
    file = target.file;
    if (target.extendIndex !== null) at = { extendIndex: target.extendIndex };
  }

  // PS-3.16: a keyword cannot be an element id. An explicit --id is refused; the default id gets `_<kind>`.
  const notes: string[] = [];
  if (args.id !== undefined && isReservedId(args.id, topLevel)) {
    return refuse(cmdError('invalid', `id '${args.id}' is a plan keyword and cannot be an element id; pick another --id`));
  }
  let id = args.id ?? c4Id(name);
  if (args.id === undefined && isReservedId(id, topLevel)) {
    const safe = `${id}_${kind.plan}`;
    notes.push(`id '${id}' is a plan keyword; using '${safe}' (pass --id to choose)`);
    id = safe;
  }
  const fqn = parentId === null ? id : `${parentId}.${id}`;
  const existing = state.plan.elements.find(e => e.id === fqn);
  if (existing) return (existing.kind === kind.plan ? already : refuse)(cmdError('invalid', `${fqn} already exists (${existing.kind} '${existing.title}'); nothing added`, { hint: 'use --id to pick another id' }));

  const oldText = state.texts.get(file);
  if (oldText === undefined) return refuse(cmdError('invalid', `the file of the parent is not a plan file read by this command: ${file}`));

  let linkSpec: string | undefined;
  if (args.link !== undefined) {
    const hash = args.link.indexOf('#');
    const linkTarget = (hash < 0 ? args.link : args.link.slice(0, hash)).replace(/^\.\//, '');
    const frag = hash < 0 ? null : args.link.slice(hash + 1);
    if (linkTarget === '' || frag === '') return refuse(cmdError('invalid', `--link must look like path or path#name, got '${args.link}'`));
    linkSpec = formatLink(linkTarget, path.posix.dirname(file), frag, state.repoRoot);
  }

  const uid = isCode ? undefined : mintUid(fqn);
  const spec: AddElementSpec = {
    id,
    kind: kind.plan,
    title: args.title ?? name,
    ...(args.description !== undefined ? { description: args.description } : {}),
    ...(args.tech !== undefined ? { technology: args.tech } : {}),
    ...(linkSpec !== undefined ? { links: [linkSpec] } : {}),
    metadata: [...(uid ? [[UID_KEY, uid] as [string, string]] : []), ...meta],
  };
  let edited: ReturnType<typeof addElementText>;
  try {
    edited = addElementText(oldText, parentId, spec, at);
  } catch (err) {
    return refuse(cmdError('invalid', errorText(err)));
  }
  if (!edited.changed) return refuse(cmdError('invalid', `could not insert under ${parentId ?? 'model'} in ${file} (text not editable)`));
  const newTexts = withText(state, file, edited.text);
  const after = parsePlanTexts(state.repoRoot, newTexts);

  if (linkSpec !== undefined && linkSpec.includes('#') && !isClaimModePlan(state.plan) && isClaimModePlan(after)) {
    notes.push(CLAIM_SWITCH_NOTE);
  }

  const wantedMeta = new Map(spec.metadata);
  return {
    ok: true,
    edit: {
      target: { uid: uid ?? null, fqn, kind: kind.plan },
      newTexts, after, notes, lost: [],
      linkChecks: linkSpec !== undefined ? [{ fqn }] : [],
      needsScan: linkSpec !== undefined || status === 'done' || status === 'in-progress',
      post: plan => {
        const el: PlanElement[] = plan.elements.filter(e => e.id === fqn);
        if (el.length !== 1) return `${fqn} should exist exactly once after the edit, found ${el.length}`;
        if (el[0].parent !== parentId || el[0].kind !== kind.plan || el[0].title !== spec.title) return `${fqn} was not written as asked (parent, kind or title differ)`;
        for (const [k, v] of wantedMeta) if (el[0].metadata[k] !== v) return `${fqn} metadata ${k} is '${el[0].metadata[k]}', wanted '${v}'`;
        return null;
      },
    },
  };
}

// --- test blocks (Phase 26, T26-13, D16/D18) --------------------------------------------------------------------

type TestOf = (el: PlanElement | undefined, name: string) => number;
const testsNamed: TestOf = (el, name) => (el?.tests ?? []).filter(t => t.name === name).length;

/**
 * `plan add test "<name>" --parent X [--case <id>]`: a one-line `test` block at the end of X's body (D16). X must be a
 * container, component, function or method (ACCESSORY_ADD_KINDS); a second block of the same name under X is refused;
 * `--case` must name a detected test case id or a role-test file of a scan with the plan (a hand link is never guessed).
 */
export function addTestEdit(state: PlanState, args: AddArgs): EditResult {
  const { kindWord, kind, name } = args;
  if (args.parent === undefined) return refuse(cmdError('invalid', `a ${kindWord} goes under a ${orList(kind.parents)}: --parent <target> is required`));
  const parent = resolveTarget(state, args.parent, { codeToo: true });
  if (!parent.ok) return refuse(parent.error);
  const el = parent.el;
  const info = targetInfoOf(el);
  if (!kind.parents.includes(el.kind)) {
    return refuse(cmdError('invalid', `a ${kindWord} goes under a ${orList(kind.parents)}, but '${args.parent}' is a ${el.kind}`), info);
  }
  if (testsNamed(el, name) > 0) return already(cmdError('invalid', `${el.id} already has test '${name}'; nothing added`), info);
  const caseId = args.case ?? null;
  if (caseId !== null) {
    let known: boolean;
    try {
      known = isTestRef(scanWithPlan(state, state.plan), caseId);
    } catch (err) {
      return refuse(cmdError('invalid', `the case check could not run, nothing written: ${errorText(err)}`), info);
    }
    if (!known) {
      return refuse(cmdError('invalid', `--case '${caseId}' is neither a test case id (file#describe › name) nor a test file of the scan`, {
        hint: `${CMD_NAME} outline <test file> --repo . lists its test cases`,
      }), info);
    }
  }
  const file = el.source.file;
  const oldText = state.texts.get(file);
  if (oldText === undefined) return refuse(cmdError('invalid', `the file of the parent is not a plan file read by this command: ${file}`), info);
  let edited: ReturnType<typeof addTestText>;
  try {
    edited = addTestText(oldText, el.id, { name, case: caseId });
  } catch (err) {
    return refuse(cmdError('invalid', errorText(err)), info);
  }
  if (!edited.changed) return refuse(cmdError('invalid', `could not insert under ${el.id} in ${file} (text not editable)`), info);
  const newTexts = withText(state, file, edited.text);
  return {
    ok: true,
    edit: {
      target: info, newTexts, after: parsePlanTexts(state.repoRoot, newTexts), notes: [], needsScan: false, lost: [], linkChecks: [],
      post: plan => {
        const now = plan.elements.find(e => e.id === el.id);
        const hit = (now?.tests ?? []).filter(t => t.name === name);
        if (hit.length !== 1) return `${el.id} should have test '${name}' exactly once after the edit, found ${hit.length}`;
        if (hit[0].case !== caseId) return `test '${name}' of ${el.id} was not written as asked (case differs)`;
        return null;
      },
    },
  };
}

/** `plan remove X --test "<name>"`: deletes that test block of X (its line, when it has one to itself); the gate allows only it. */
export function removeTestEdit(state: PlanState, target: string, name: string): EditResult {
  const resolved = resolveTarget(state, target, { codeToo: true });
  if (!resolved.ok) return refuse(resolved.error);
  const el = resolved.el;
  const info = targetInfoOf(el);
  const had = testsNamed(el, name);
  if (had === 0) {
    const names = (el.tests ?? []).map(t => `'${t.name}'`);
    return already(cmdError('invalid', `${el.id} has no test '${name}'${names.length > 0 ? ` (tests: ${names.join(', ')})` : ' (it has no test blocks)'}`), info);
  }
  const file = el.source.file;
  const oldText = state.texts.get(file);
  if (oldText === undefined) return refuse(cmdError('invalid', `the file of the element is not a plan file read by this command: ${file}`), info);
  const edited = removeTestText(oldText, el.id, name);
  if (!edited.changed) return refuse(cmdError('invalid', `could not remove test '${name}' of ${el.id} in ${file} (text not editable)`), info);
  const newTexts = withText(state, file, edited.text);
  return {
    ok: true,
    edit: {
      target: info, newTexts, after: parsePlanTexts(state.repoRoot, newTexts), notes: [], needsScan: false, lost: [], linkChecks: [],
      lostTests: [{ parent: el.id, name }],
      post: plan => {
        const left = testsNamed(plan.elements.find(e => e.id === el.id), name);
        return left === had - 1 ? null : `${el.id} should have ${had - 1} test '${name}' after the edit, found ${left}`;
      },
    },
  };
}

// --- wireframe starter (W9, b305) ------------------------------------------------------------------------------

/**
 * `plan wireframe <screen>`: a new io/<screen fqn>.html from starterWireframe, as a create edit through the gate (no .c4
 * change). Refuses a target that is not a screen, a plan without a folder (K1: no io/ for wireframes) and a file that is
 * already there (never overwrites). Without io/site.css the file still lays out (its link is dropped); the note says so.
 */
export function wireframeStarterEdit(state: PlanState, screenFqn: string): EditResult {
  const el = state.plan.elements.find(e => e.id === screenFqn);
  if (el === undefined) return refuse(cmdError('invalid', `no plan element ${screenFqn}`));
  const info = targetInfoOf(el);
  if (el.kind !== 'screen') {
    return refuse(cmdError('invalid', `${el.id} is a ${el.kind}, not a screen: plan wireframe writes io/<screen fqn>.html for screens only`), info);
  }
  if (state.planDir === null) {
    return refuse(cmdError('invalid', 'the plan has no folder (it is the whole repo), so there is no io/ folder for wireframes'), info);
  }
  const ioDir = path.join(state.planDir, 'io');
  const abs = path.join(ioDir, `${el.id}.html`);
  const file = path.relative(state.repoRoot, abs).split(path.sep).join('/');
  if (fs.existsSync(abs)) {
    return refuse(cmdError('invalid', `${file} exists; plan wireframe never overwrites a wireframe`, { hint: 'edit the file, or remove it first' }), info);
  }
  const newText = starterWireframe(state.plan, el.id);
  const notes = fs.existsSync(path.join(ioDir, 'site.css'))
    ? []
    : ['io/site.css does not exist: the file links it, and its classes give no sizes until you write it (check warns wireframe-bad-stylesheet until then)'];
  const ids = (plan: Plan) => plan.elements.map(e => `${e.kind} ${e.id}`).join('\n');
  const before = ids(state.plan);
  return {
    ok: true,
    edit: {
      target: info, newTexts: state.texts, after: state.plan, notes, needsScan: false, lost: [], linkChecks: [],
      wireframes: [{ from: file, to: file, oldText: '', newText, diff: unifiedDiff(file, '', newText), create: true }],
      post: plan => (ids(plan) === before ? null : 'the plan changed while the wireframe was written'),
    },
  };
}

// --- remove (b325: the plan apply op; plan remove itself still prints through removeElement) -------------------

export interface RemoveArgs { relations?: boolean }

const candidateOf = (m: LookupItem): Candidate => ({ uid: m.uid ?? null, fqn: m.fqn ?? m.id, title: m.title });

/**
 * b325: `plan remove <target> [--relations]` as a plan edit: the same element lookup (every tier, planned code too) and
 * the same lines as plan remove (planRemoval); `lost` = every removed element, so the gate lets exactly these go.
 * No element matching is "already done" (a re-run of a batch skips it). Children in other files refuse the edit.
 */
export function removeEdit(state: PlanState, target: string, args: RemoveArgs = {}): EditResult {
  const entries = planItems(state.plan, { code: true });
  const items = entries.map(e => e.item);
  const picked = pickOne(lookupElement(target, items, { all: true }));
  if (!picked.ok) {
    if (picked.reason === 'none') return already(cmdError('not-found', `no plan element matches '${target}'`, { candidates: closestItems(target, items, 5).map(candidateOf) }));
    return refuse(cmdError('ambiguous', `'${target}' matches ${picked.matches.length} elements, use a uid:`, { candidates: picked.matches.map(candidateOf) }));
  }
  const el = entries.find(e => e.item === picked.item)!.el;
  const info = targetInfoOf(el);
  const result = planRemoval(state.texts, state.plan, el.id, { relations: args.relations === true });
  if (!result.ok) return refuse(cmdError('invalid', result.reason), info);
  if (result.blocked) {
    return refuse(cmdError('invalid', `children of ${el.id} live in other files; remove them first: ${result.otherFileChildren.join(', ')}`), info);
  }
  const newTexts = new Map(state.texts);
  for (const f of result.files) newTexts.set(f.file, f.newText);
  const removed = result.removedElements;
  return {
    ok: true,
    edit: {
      target: info, newTexts, after: parsePlanTexts(state.repoRoot, newTexts), notes: [], needsScan: false, lost: removed, linkChecks: [],
      post: plan => {
        const left = plan.elements.filter(e => removed.includes(e.id)).map(e => e.id);
        return left.length === 0 ? null : `${left.join(', ')} should be gone after the edit`;
      },
    },
  };
}

// --- plan apply (b325, PLANOPS-2b): many ops, one fold, one gate run ------------------------------------------

export const APPLY_OP_KINDS = ['link', 'unlink', 'set', 'add', 'relate', 'remove'] as const;
export type ApplyOpKind = typeof APPLY_OP_KINDS[number];

/** One checked op of an ops file; `label` is how the report names it (`link auth src/auth/`). */
export type ApplyOp = { label: string } & (
  | { op: 'link' | 'unlink'; target: string; args: LinkArgs }
  | { op: 'set'; target: string; fields: SetField[]; unset: string[] }
  | { op: 'add'; args: AddArgs }
  | { op: 'relate'; from: string; to: string; args: RelateArgs }
  | { op: 'remove'; target: string; relations: boolean; test?: string }
);

/** The fields of each op: the positional arguments (required) and the options of the single command, CLI names. */
const OP_FIELDS: Record<ApplyOpKind, { required: string[]; optional: string[] }> = {
  link: { required: ['target', 'path'], optional: ['title'] },
  unlink: { required: ['target', 'path'], optional: [] },
  set: { required: ['target'], optional: ['pairs', 'unset'] },
  add: {
    required: ['kind', 'name'],
    optional: ['parent', 'as', 'title', 'id', 'description', 'tech', 'link', 'status', 'owner', 'sprint', 'priority', 'meta', 'signature', 'purpose', 'case'],
  },
  relate: { required: ['from', 'to'], optional: ['label'] },
  remove: { required: ['target'], optional: ['relations', 'test'] },
};
/** Repeatable options (and set's pairs): a string or a list of strings. */
const LIST_FIELDS = ['pairs', 'unset', 'meta'];
const BOOL_FIELDS = ['relations'];
/** Options of `plan apply` itself: never per op. */
const APPLY_OPTIONS = ['yes', 'force', 'check', 'json', 'repo', 'lang', 'ignore', 'tests'];

/** One op object to checked op arguments (the checks the single command makes before it loads the plan). */
function parseApplyOp(raw: unknown): ApplyOp | CmdError {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return cmdError('invalid', 'an op must be an object like { "op": "link", "target": "auth", "path": "src/auth/" }');
  }
  const o = raw as Record<string, unknown>;
  const kind = o.op;
  if (typeof kind !== 'string' || !(APPLY_OP_KINDS as readonly string[]).includes(kind)) {
    const m = typeof kind === 'string' ? didYouMean(kind, [...APPLY_OP_KINDS]) : null;
    return cmdError('invalid', `op must be ${orList([...APPLY_OP_KINDS])}${typeof kind === 'string' ? `, got '${kind}'${m ? `; did you mean '${m}'?` : ''}` : ''}`);
  }
  const op = kind as ApplyOpKind;
  const allowed = [...OP_FIELDS[op].required, ...OP_FIELDS[op].optional];
  for (const [k, v] of Object.entries(o)) {
    if (k === 'op') continue;
    if (APPLY_OPTIONS.includes(k)) return cmdError('invalid', `'${k}' is an option of plan apply itself, not of one op`);
    if (!allowed.includes(k)) {
      const m = didYouMean(k, allowed);
      return cmdError('invalid', `${op} has no field '${k}'${m ? `; did you mean '${m}'?` : ''} (fields: ${allowed.join(', ')})`);
    }
    if (BOOL_FIELDS.includes(k) ? typeof v !== 'boolean'
      : LIST_FIELDS.includes(k) ? !(typeof v === 'string' || (Array.isArray(v) && v.every(x => typeof x === 'string')))
        : typeof v !== 'string') {
      return cmdError('invalid', `${k} must be ${BOOL_FIELDS.includes(k) ? 'true or false' : LIST_FIELDS.includes(k) ? 'a string or a list of strings' : 'a string'}`);
    }
  }
  const missing = OP_FIELDS[op].required.filter(k => o[k] === undefined);
  if (missing.length > 0) return cmdError('invalid', `${op} needs ${missing.map(k => `'${k}'`).join(' and ')}`);
  const str = (k: string): string | undefined => o[k] as string | undefined;
  const list = (k: string): string[] => (o[k] === undefined ? [] : typeof o[k] === 'string' ? [o[k] as string] : (o[k] as string[]));

  switch (op) {
    case 'link':
    case 'unlink': {
      const args = parseLinkArgs(str('path')!, op === 'link' ? str('title') : undefined);
      if (isCmdError(args)) return args;
      return { op, target: str('target')!, args, label: `${op} ${str('target')} ${str('path')}` };
    }
    case 'set': {
      const fields = parseSetArgs(list('pairs'));
      if (isCmdError(fields)) return fields;
      const unset = parseUnsetArgs(list('unset'), fields);
      if (isCmdError(unset)) return unset;
      if (fields.length === 0 && unset.length === 0) return cmdError('invalid', 'set needs "pairs": ["key=value", ...] or "unset": ["key"]');
      return { op, target: str('target')!, fields, unset, label: `set ${str('target')} ${[...list('pairs'), ...unset.map(k => `--unset ${k}`)].join(' ')}` };
    }
    case 'add': {
      const opts: Opts = { ...o, meta: list('meta') };
      const args = parseAddArgs(str('kind')!, str('name')!, opts);
      if (isCmdError(args)) return args;
      return { op, args, label: `add ${str('kind')} ${str('name')}${str('parent') !== undefined ? ` --parent ${str('parent')}` : ''}` };
    }
    case 'relate': {
      const args = parseRelateArgs(str('label'));
      if (isCmdError(args)) return args;
      return { op, from: str('from')!, to: str('to')!, args, label: `relate ${str('from')} ${str('to')}` };
    }
    case 'remove': {
      if (o.relations === true && o.test !== undefined) return cmdError('invalid', 'relations does not go with test');
      return {
        op, target: str('target')!, relations: o.relations === true, ...(str('test') !== undefined ? { test: str('test') } : {}),
        label: `remove ${str('target')}${str('test') !== undefined ? ` --test '${str('test')}'` : ''}`,
      };
    }
  }
}

/** `ops[i]: <message>`: the error of op i of the file. */
const atOp = (i: number, err: CmdError): CmdError => ({ ...err, message: `ops[${i}]: ${err.message}` });

/**
 * b325: the ops file `{ "schemaVersion": 1, "ops": [{ "op": "link" | "unlink" | "set" | "add" | "relate" | "remove", ... }] }`
 * (S5; the fields are the single commands' argument and option names) to checked ops. The first bad op i is refused
 * as `ops[i]: ...`; nothing needs the plan yet.
 */
export function parseApplyOps(text: string): ApplyOp[] | CmdError {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return cmdError('invalid', `the ops file is not JSON: ${errorText(err)}`);
  }
  const shape = 'the ops file must be { "schemaVersion": 1, "ops": [ ... ] }';
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return cmdError('invalid', shape);
  const file = raw as Record<string, unknown>;
  const extra = Object.keys(file).filter(k => k !== 'schemaVersion' && k !== 'ops');
  if (extra.length > 0) return cmdError('invalid', `${shape}; unknown field ${extra.map(k => `'${k}'`).join(', ')}`);
  if (file.schemaVersion !== 1) return cmdError('invalid', `schemaVersion must be 1, got ${JSON.stringify(file.schemaVersion ?? null)}`);
  if (!Array.isArray(file.ops)) return cmdError('invalid', `${shape}; ops is not a list`);
  const ops: ApplyOp[] = [];
  for (const [i, o] of file.ops.entries()) {
    const op = parseApplyOp(o);
    if (isCmdError(op)) return atOp(i, op);
    ops.push(op);
  }
  return ops;
}

/** The folded batch: the gate input of plan apply, or the first bad op as `ops[i]: ...`. */
export type ApplyFold =
  | {
      ok: true;
      /** The target of the one applied op; null for several (or none). */
      target: TargetInfo | null;
      newTexts: Map<string, string>;
      after: Plan;
      notes: string[];
      needsScan: boolean;
      /** Only from remove ops (the gate's allowLost / allowLostTests). */
      lost: string[];
      lostTests: NonNullable<WriteSpec['allowLostTests']>;
      post: (plan: Plan) => string | null;
      applied: number;
      skipped: number;
    }
  | { ok: false; error: CmdError; target: TargetInfo | null };

function opEdit(state: PlanState, op: ApplyOp, mintUid: (fqn: string) => string): EditResult {
  switch (op.op) {
    case 'link': return linkEdit(state, op.target, op.args);
    case 'unlink': return unlinkEdit(state, op.target, op.args);
    case 'set': return setEdit(state, op.target, op.fields, op.unset);
    case 'add': return addEdit(state, op.args, mintUid);
    case 'relate': return relateEdit(state, op.from, op.to, op.args);
    case 'remove': return op.test !== undefined ? removeTestEdit(state, op.target, op.test) : removeEdit(state, op.target, { relations: op.relations });
  }
}

/** b325: the plan without source positions, as one string (two plans with the same content give the same string). */
export function planShape(plan: Plan): string {
  return JSON.stringify(
    { elements: plan.elements, relations: plan.relations, extends: plan.extends ?? [] },
    (key, value) => (key === 'source' ? undefined : value),
  );
}

/**
 * b325: fold the ops through the pure builders on one plan state. Each op sees the plan as the ops before it left it
 * (the texts and the parsed plan move on; the scan session stays: one scan core for the whole batch); its link check
 * runs as in the single command. An op already done (link there, unlink gone, add/test there, same relation, element
 * removed, set to the same values) is skipped with a note, so a re-run of the file changes nothing. The first refused
 * op ends the fold as `ops[i]: ...`. The result goes through the write gate once (runWrite): one validation, one write.
 * So a later op can name an element an earlier op added (by fqn or short name). b1169: an added element's uid is
 * derived from (plan as read, op index, fqn), not random: the dry run and --yes on the same plan write the same uid.
 */
export function applyOpsEdit(state: PlanState, ops: ApplyOp[]): ApplyFold {
  let cur = state;
  const edits: PlanEdit[] = [];
  const notes: string[] = [];
  let skipped = 0;
  // b1169: the uid of an added element comes from (the plan as read, op index, fqn), so the dry run shows the uid --yes writes
  let seed: string | undefined;
  const mintFor = (i: number) => (fqn: string) => derivedUid(`plan apply ${(seed ??= derivedUid(planShape(state.plan)))} ops[${i}] ${fqn}`);
  for (const [i, op] of ops.entries()) {
    const built = opEdit(cur, op, mintFor(i));
    if (!built.ok) {
      if (built.done) {
        skipped++;
        notes.push(`ops[${i}] ${op.label}: already done, skipped (${built.error.message})`);
        continue;
      }
      return { ok: false, error: atOp(i, built.error), target: built.target };
    }
    const edit = built.edit;
    if ([...edit.newTexts].every(([f, t]) => cur.texts.get(f) === t)) {
      skipped++;
      notes.push(`ops[${i}] ${op.label}: already done, skipped (no change)`);
      continue;
    }
    const bad = linkCheckError(cur, edit);
    if (bad) return { ok: false, error: atOp(i, bad), target: edit.target };
    edits.push(edit);
    for (const n of edit.notes) if (!notes.includes(n)) notes.push(n);
    cur = { ...cur, texts: edit.newTexts, plan: edit.after };
  }
  const shape = planShape(cur.plan);
  const only = edits.length === 1 ? edits[0] : null;
  return {
    ok: true,
    target: only?.target ?? null,
    newTexts: cur.texts,
    after: cur.plan,
    notes,
    needsScan: edits.some(e => e.needsScan),
    lost: edits.flatMap(e => e.lost),
    lostTests: edits.flatMap(e => e.lostTests ?? []),
    // one op: its own postcondition; always: the plan read back equals the folded plan
    post: plan => (only ? only.post(plan) : null) ?? (planShape(plan) === shape ? null : 'the plan after the write is not the plan the ops built'),
    applied: edits.length,
    skipped,
  };
}
