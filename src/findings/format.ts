// FIND-2 (b323, K2(g)): the text of `c4mp check`. Pure: findings in, text out. JSON, GitHub and MCP output do not pass here.
import { CMD_NAME } from '../constants';
import type { PlanFinding } from '../types';
import { present } from './present';
import { OPT_IN_RULES, optInRule } from './ack';
import { ACK_FILE_NAME, ackTarget } from './ackFile';
import type { AckEntry, FindingRow, HiddenGroup } from './types';

export interface CheckTextOptions {
  /** true shows info findings too (no hidden line); default false: info hidden behind one summary line (K2(g)) */
  all?: boolean;
  /** false gives one line per finding; default true: `file#name` findings of one severity + rule + file share a line */
  group?: boolean;
  /** FIND-3 (b326): the entries of acknowledged.json; their findings are not listed and not in the header counts, one ack line counts them */
  acks?: AckEntry[];
  /** FIND-3: the stale entries as collectFindings computed them on the raw findings (default: present()'s, on the given findings) */
  staleAcks?: AckEntry[];
  /** b1171: entries of an opt-in rule that did not run (collectFindings' acks.notChecked): one "not checked in this run" note */
  notCheckedAcks?: AckEntry[];
}

/** Names listed on a grouped line before "+N more" (all of them with --all). */
const NAMES_SHOWN = 8;

/** Severity padded to 9, rule padded to at least 16 with one space after it, key, two spaces, text. */
function line(severity: string, rule: string, key: string, text: string): string {
  return `${severity.padEnd(9)}${rule.padEnd(Math.max(16, rule.length + 1))}${key}  ${text}`;
}

/** One row: the raw finding line when it holds one finding, else `<file>  N findings: a, b, ... (+M more)`. */
function rowLine(r: FindingRow, all: boolean): string {
  if (r.count === 1) { const f = r.findings[0]; return line(f.severity, f.rule, f.id, f.message); }
  const names = r.ids.map((id) => id.slice(id.indexOf('#') + 1));
  const cut = all ? names.length : NAMES_SHOWN;
  const more = names.length > cut ? ` (+${names.length - cut} more)` : '';
  return line(r.severity, r.rule, r.key, `${r.count} findings: ${names.slice(0, cut).join(', ')}${more}`);
}

/** `35 info hidden: planned-not-built x19, missing-store x9 - use --all to show` (rules by count, most first); null when nothing is hidden. */
export function hiddenInfoLine(hidden: HiddenGroup[]): string | null {
  const info = hidden.filter((h) => h.severity === 'info').sort((a, b) => b.count - a.count);
  if (info.length === 0) return null;
  const total = info.reduce((n, h) => n + h.count, 0);
  return `${total} info hidden: ${info.map((h) => `${h.rule} x${h.count}`).join(', ')} - use --all to show`;
}

/**
 * FIND-3 (b326): `12 acknowledged in acknowledged.json; 1 stale ack matches nothing: shared-auto glob src/old/** (c4mp ack list)`;
 * b1171: `...; 1 not checked in this run (link-drift: check --link-drift)` for entries of an opt-in rule that did not run.
 * null when there is no ack, no stale and no unchecked entry.
 */
export function ackLine(acknowledged: number, stale: AckEntry[], notChecked: AckEntry[] = []): string | null {
  if (acknowledged === 0 && stale.length === 0 && notChecked.length === 0) return null;
  let text = `${acknowledged} acknowledged in ${ACK_FILE_NAME}`;
  if (stale.length > 0) {
    const what = stale.map((a) => `${a.rule} ${ackTarget(a)}`).join(', ');
    text += `; ${stale.length} stale ${stale.length === 1 ? 'ack matches' : 'acks match'} nothing: ${what} (${CMD_NAME} ack list)`;
  }
  if (notChecked.length > 0) {
    // b1171: the rule of these entries is opt-in and did not run this time; how to run it, once per rule
    const rules = [...new Set(notChecked.map((a) => optInRule(a.rule) ?? a.rule))];
    const how = rules.map((r) => `${r}: ${OPT_IN_RULES[r] ?? 'opt-in'}`).join(', ');
    text += `; ${notChecked.length} not checked in this run (${how})`;
  }
  return text;
}

/**
 * The text of `c4mp check`: a header with the repo name and the counts by severity of the given findings that no ack
 * covers, then those findings through `present` (grouped by file; info hidden unless `all`), then the hidden-info line,
 * then the ack line (FIND-3) when acknowledged.json has entries.
 */
export function formatCheckText(findings: PlanFinding[], repoName: string, o: CheckTextOptions = {}): string {
  const all = o.all === true;
  const p = present(findings, { showInfo: all, group: o.group !== false, acks: o.acks ?? [] });
  const counted = [...p.shown.flatMap((r) => r.findings.map((f) => f.severity)), ...p.hidden.flatMap((h) => Array<PlanFinding['severity']>(h.count).fill(h.severity))];
  const count = (s: PlanFinding['severity']): number => counted.filter((x) => x === s).length;
  const lines = [`${CMD_NAME} check · ${repoName} · ${counted.length} findings (${count('critical')} critical, ${count('warning')} warning, ${count('info')} info)`];
  for (const r of p.shown) lines.push(rowLine(r, all));
  const hiddenLine = hiddenInfoLine(p.hidden);
  if (hiddenLine) lines.push(hiddenLine);
  const acked = ackLine(p.acknowledged, o.staleAcks ?? p.staleAcks, o.notCheckedAcks ?? []);
  if (acked) lines.push(acked);
  return lines.join('\n');
}
