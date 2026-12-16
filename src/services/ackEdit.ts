/**
 * FIND-3 (b326, K2(b-d)): the ack editing service behind `c4mp ack add|remove|list`. The ack file is
 * `<projectDir>/acknowledged.json` (src/findings/ackFile.ts). `add` runs the check once to say what the new entry covers
 * (with link drift for a link-drift entry, b1171)
 * and refuses an entry that covers a critical finding unless `force`; every write is a dry run unless `yes`, refused when
 * the file changed since it was read, atomic, and read back (rolled back on a bad read-back).
 * Acks are presentation only: the plan write gate never reads them.
 * L3: imports nothing from src/cli/ (entry points).
 */
import * as path from 'path';
import type { C4pmConfig, PlanFinding, ProjectPaths } from '../types';
import { applyAcks, OPT_IN_RULES, optInNotRun, optInRule } from '../findings/ack';
import { ACK_FILE_NAME, ackFileFor, ackTarget, loadAcks, sameAck, serializeAckFile, writeAckFileGuarded } from '../findings/ackFile';
import type { LoadedAcks } from '../findings/ackFile';
import type { AckEntry } from '../findings/types';
import { openProject } from '../scan/project';
import { runCheck } from '../query/check';
import type { GuardedOutcome } from '../query/guardedWrite';
import { ensureInternalDirFor } from '../outputs';
import { todayIso } from '../util/dates';
import { CMD_NAME } from '../constants';

// The entry printer, for the command (src/cli reaches the findings engine through this L3 service, LAY-11).
export { ackTarget };

/** What `ack add` / `ack remove` name: a rule and exactly one of id or glob. */
export interface AckKey { rule: string; id?: string; glob?: string }

type Opened = { project: ProjectPaths; loaded: LoadedAcks & { file: string } } | { error: string; reasons: string[] };

/** The project and its read ack file; a refusal when there is no project folder, or the ack file does not parse. */
function openAcks(repoRoot: string, cli: Partial<C4pmConfig>): Opened {
  const { project } = openProject(repoRoot, cli);
  if (!project) return { error: `no project folder: run ${CMD_NAME} init first (${ACK_FILE_NAME} lives in .c4mp/projects/<id>/)`, reasons: [] };
  const loaded = loadAcks(project);
  if (loaded.error !== null) {
    const [message, ...reasons] = loaded.error.split('\n');
    return { error: message, reasons };
  }
  return { project, loaded: { ...loaded, file: ackFileFor(project) } };
}

/** A refusal for a key with neither or both of id and glob, or an empty rule. */
function keyProblem(k: AckKey): string | null {
  if (k.rule.trim() === '') return 'the rule must not be empty';
  if ((k.id === undefined) === (k.glob === undefined)) return 'give exactly one of --id or --glob';
  if ((k.id ?? k.glob ?? '').trim() === '') return `${k.id !== undefined ? '--id' : '--glob'} must not be empty`;
  return null;
}

const describe = (a: AckEntry): string => `${a.rule} ${ackTarget(a)}`;

function counts(found: PlanFinding[]): string {
  const n = (s: PlanFinding['severity']): number => found.filter((f) => f.severity === s).length;
  return `${found.length} ${found.length === 1 ? 'finding' : 'findings'} (${n('critical')} critical, ${n('warning')} warning, ${n('info')} info)`;
}

/** b1171: what one check run gives the ack commands: the findings, the opt-in rules that ran, the link drift git note. */
interface Current { findings: PlanFinding[]; ran: ReadonlySet<string>; driftNote: string | null }

/**
 * Every current finding of the repo (runCheck at info, acked ones included) and the opt-in rules that ran; null when the
 * repo has no plan. b1171: `linkDrift` also runs the opt-in git rule link-drift (an ack of it is counted with it).
 */
function currentFindings(repoRoot: string, cli: Partial<C4pmConfig>, linkDrift = false): Current | null {
  const result = runCheck(repoRoot, cli, linkDrift ? { linkDrift: true } : {});
  if (!result) return null;
  return { findings: result.findings, ran: new Set(result.acks?.optInRan ?? []), driftNote: result.linkDrift?.note ?? null };
}

/** b1171: true when an entry of `rule` is counted only with the rule link-drift run (check --link-drift). */
const needsLinkDrift = (rule: string): boolean => optInRule(rule) === 'link-drift';

/** b1171: why an entry of an opt-in rule that did not run is not checked: the git note, else how to turn the rule on. */
function notCheckedWhy(rule: string, cur: Current): string {
  const r = optInRule(rule) ?? rule;
  return `${r} is opt-in and did not run (${r === 'link-drift' && cur.driftNote ? cur.driftNote : OPT_IN_RULES[r] ?? 'opt-in'})`;
}

/** Write (yes) or not, and the outcome object of the guarded write. */
function finish(repoRoot: string, project: ProjectPaths, loaded: LoadedAcks & { file: string }, entries: AckEntry[], lines: string[], yes: boolean): GuardedOutcome {
  const file = path.relative(repoRoot, loaded.file).split(path.sep).join('/');
  if (yes) {
    ensureInternalDirFor(project, loaded.file);
    writeAckFileGuarded(loaded.file, loaded.text, serializeAckFile({ schemaVersion: 1, entries }));
  }
  return { result: { lines }, file, changed: true, written: yes };
}

/**
 * `c4mp ack add`: a new entry `{rule, id|glob, reason, added: today}` at the end of the file. Refused for a duplicate,
 * an empty reason, and (without `force`) when the entry covers a critical finding now. An entry that covers nothing is
 * allowed (a note says check will report it as stale). b1171: a link-drift entry is counted with the rule run (git); an
 * entry of an opt-in rule that does not run (config off, no git history) says "not checked" instead of covering 0.
 */
export function addAck(repoRoot: string, cli: Partial<C4pmConfig>, k: AckKey & { reason: string; force?: boolean }, yes: boolean): GuardedOutcome {
  const problem = keyProblem(k);
  if (problem) return { error: problem, reasons: [] };
  if (k.reason.trim() === '') return { error: '--reason must not be empty: say why the finding is accepted', reasons: [] };
  const opened = openAcks(repoRoot, cli);
  if ('error' in opened) return opened;
  const entry: AckEntry = {
    rule: k.rule.trim(), ...(k.id !== undefined ? { id: k.id.trim() } : { glob: (k.glob as string).trim() }), reason: k.reason.trim(), added: todayIso(),
  };
  if (opened.loaded.entries.some((e) => sameAck(e, entry))) return { error: `${describe(entry)} is already acknowledged`, reasons: [] };

  // b1171: an ack of link-drift is counted with the rule run (check --link-drift), not against a pass where it never runs
  const drift = needsLinkDrift(entry.rule);
  const cur = currentFindings(repoRoot, cli, drift);
  const unchecked = cur !== null && optInNotRun(entry.rule, cur.ran);
  const covered = cur && !unchecked ? applyAcks(cur.findings, [entry]).acknowledged : [];
  const critical = covered.filter((f) => f.severity === 'critical');
  if (critical.length > 0 && k.force !== true) {
    return {
      error: `${describe(entry)} covers ${critical.length} critical ${critical.length === 1 ? 'finding' : 'findings'}; acknowledging a critical finding needs --force`,
      reasons: critical.map((f) => `${f.id}: ${f.message}`),
    };
  }
  const what = unchecked && cur ? `not checked: ${notCheckedWhy(entry.rule, cur)}` : `covers ${counts(covered)}`;
  const lines = [`+ ${describe(entry)}  "${entry.reason}"  added ${entry.added}: ${what}`];
  if (cur === null) lines.push('note: the repo has no plan, so nothing was checked');
  else if (unchecked) lines.push(`note: ${CMD_NAME} check lists this entry as not checked while the rule does not run, never as stale`);
  else if (covered.length === 0) lines.push(`note: covers no finding now; ${CMD_NAME} check${drift ? ' --link-drift' : ''} reports it as a stale ack (rule names: ${CMD_NAME} check --format json)`);
  if (drift && !unchecked && cur !== null) lines.push(`note: link-drift is opt-in: counted with ${CMD_NAME} check --link-drift (git); a check without the flag lists this entry as not checked, never as stale`);
  if (critical.length > 0) lines.push(`note: --force: ${critical.length} critical ${critical.length === 1 ? 'finding is' : 'findings are'} acknowledged`);
  return finish(repoRoot, opened.project, opened.loaded, [...opened.loaded.entries, entry], lines, yes);
}

/** `c4mp ack remove`: drop the entry with this rule and id (or glob). Refused when there is none. Runs no check. */
export function removeAck(repoRoot: string, cli: Partial<C4pmConfig>, k: AckKey, yes: boolean): GuardedOutcome {
  const problem = keyProblem(k);
  if (problem) return { error: problem, reasons: [] };
  const opened = openAcks(repoRoot, cli);
  if ('error' in opened) return opened;
  const key: AckEntry = { rule: k.rule.trim(), ...(k.id !== undefined ? { id: k.id.trim() } : { glob: (k.glob as string).trim() }), reason: '', added: '' };
  const hit = opened.loaded.entries.find((e) => sameAck(e, key));
  if (!hit) {
    return { error: `no ack of ${describe(key)} in ${ACK_FILE_NAME}`, reasons: opened.loaded.entries.map(describe) };
  }
  return finish(repoRoot, opened.project, opened.loaded, opened.loaded.entries.filter((e) => e !== hit), [`- ${describe(hit)}  "${hit.reason}"`], yes);
}

/**
 * One entry of `ack list` with how many current findings it covers (null when the repo has no plan, or when `notChecked`).
 * b1171: `notChecked` says why an entry of an opt-in rule that did not run was not counted (neither stale nor covering).
 */
export interface ListedAck { entry: AckEntry; covers: number | null; notChecked?: string }

/**
 * `c4mp ack list`: the entries with what each covers now (one check run, with link drift when an entry is of link-drift,
 * b1171). A bad file is an error, a missing file no entries. `stale` counts the entries that cover 0 (not the unchecked).
 */
export function listAcks(repoRoot: string, cli: Partial<C4pmConfig>): { file: string; entries: ListedAck[]; stale: number } | { error: string; reasons: string[] } {
  const opened = openAcks(repoRoot, cli);
  if ('error' in opened) return opened;
  const file = path.relative(repoRoot, opened.loaded.file).split(path.sep).join('/');
  if (opened.loaded.entries.length === 0) return { file, entries: [], stale: 0 };
  // b1171: a link-drift entry is counted with the rule run (git), so it is checked here instead of looking stale
  const cur = currentFindings(repoRoot, cli, opened.loaded.entries.some((e) => needsLinkDrift(e.rule)));
  const entries: ListedAck[] = opened.loaded.entries.map((entry) => {
    if (cur === null) return { entry, covers: null };
    if (optInNotRun(entry.rule, cur.ran)) return { entry, covers: null, notChecked: notCheckedWhy(entry.rule, cur) };
    return { entry, covers: applyAcks(cur.findings, [entry]).acknowledged.length };
  });
  return { file, entries, stale: entries.filter((e) => e.covers === 0).length };
}
