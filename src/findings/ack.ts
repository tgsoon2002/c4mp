import { createIgnoreMatcher } from '../ignoreMatch';
import type { PlanFinding } from '../types';
import { canonicalRule } from '../plan/renames';
import { fileOfId } from './group';
import type { AckEntry } from './types';

/** A test per ack: same rule, and the same id or a glob hit on the id or on its file. Throws on an ack with neither or both of id/glob. */
function ackTest(a: AckEntry): (f: PlanFinding) => boolean {
  const rule = canonicalRule(a.rule);   // b456: an ack written with an old rule id (layer-misplaced) matches the current id
  if ((a.id === undefined) === (a.glob === undefined)) {
    throw new Error(`ack for rule '${a.rule}' needs exactly one of id or glob`);
  }
  if (a.id !== undefined) { const id = a.id; return (f) => f.rule === rule && f.id === id; }
  const m = createIgnoreMatcher([a.glob as string]);
  return (f) => {
    if (f.rule !== rule) return false;
    const file = fileOfId(f.id);
    return m.matches(f.id) || (file !== null && m.matches(file));
  };
}

export interface AckResult {
  /** findings no ack covers, in input order */
  kept: PlanFinding[];
  /** findings hidden by an ack */
  acknowledged: PlanFinding[];
  /** acks that matched no finding of `findings` */
  stale: AckEntry[];
}

/** Split `findings` by acks. Run it on the RAW findings so stale acks do not depend on any severity filter. */
export function applyAcks(findings: PlanFinding[], acks: AckEntry[]): AckResult {
  const matchers = acks.map((a) => ({ a, test: ackTest(a), hit: false }));
  const kept: PlanFinding[] = [];
  const acknowledged: PlanFinding[] = [];
  for (const f of findings) {
    let acked = false;
    for (const m of matchers) if (m.test(f)) { m.hit = true; acked = true; }
    (acked ? acknowledged : kept).push(f);
  }
  return { kept, acknowledged, stale: matchers.filter((m) => !m.hit).map((m) => m.a) };
}

/**
 * b1171: the rules that run only when asked, with how to turn each on. In a pass where such a rule did not run, an ack
 * of it can match nothing, so it is "not checked in this run" (AckState.notChecked), never stale. A new opt-in rule joins here.
 */
export const OPT_IN_RULES: Readonly<Record<string, string>> = {
  'link-drift': 'check --link-drift',
  'layer-skip': 'config layers.skip: true',
  'no-tests': 'config tests.noTests: true',
};

/** b1171: the current id of `rule` (old ids allowed) when it is an opt-in rule (OPT_IN_RULES), else null. */
export function optInRule(rule: string): string | null {
  const r = canonicalRule(rule);
  return Object.prototype.hasOwnProperty.call(OPT_IN_RULES, r) ? r : null;
}

/** b1171: true when `rule` is an opt-in rule that is not in `ran` (the opt-in rules this pass ran). */
export function optInNotRun(rule: string, ran: ReadonlySet<string>): boolean {
  const r = optInRule(rule);
  return r !== null && !ran.has(r);
}

/** b1171: split the entries applyAcks found stale into the really stale ones and those of an opt-in rule that did not run. */
export function splitNotChecked(stale: AckEntry[], ran: ReadonlySet<string>): { stale: AckEntry[]; notChecked: AckEntry[] } {
  return { stale: stale.filter((a) => !optInNotRun(a.rule, ran)), notChecked: stale.filter((a) => optInNotRun(a.rule, ran)) };
}
