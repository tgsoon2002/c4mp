import * as fs from 'fs';
import * as ownership from '../c4/check';
import { collectFindings } from '../check/collect';
import type { AckState, CollectedFindings } from '../check/collect';
import { isAcknowledged } from '../findings/ackFile';

// FIND-3 (b326): entry points (bin/cli.ts, src/lsp) reach the ack mark through this L3 service (LAY-11).
export { isAcknowledged };
import { todayIso } from '../util/dates';
import { openProject } from '../scan/project';
import { findPlan, scanWithPlan } from '../scan/planScan';
import type { ScanSession } from '../scan/session';
import { needsCallIndex } from '../sim/run';
import { simDirFor } from '../sim/load';
import { boardFileFor } from '../board/load';
import { locateFinding } from '../findings/locate';
import type { FindingLocation, LocateContext } from '../findings/locate';
import { present } from '../findings/present';
import type { AckEntry, FindingRow, HiddenGroup } from '../findings/types';
import type { C4pmConfig, Plan, PlanFinding, ProjectPaths, Severity, Snapshot } from '../types';

/** P15-T7b1: what `c4mp check` computes, before any printing. */
export interface CheckResult {
  config: C4pmConfig;
  plan: Plan;
  snapshot: Snapshot;
  /**
   * Plan + board findings at or above `minSeverity` (collectFindings). FIND-3 (b326): a finding an ack entry covers is a
   * copy with `acknowledged: true` (isAcknowledged); without an ack file the array is exactly collectFindings' `all`.
   */
  findings: PlanFinding[];
  /** FIND-3 (b326): the ack file as the check read it (entries, stale entries, the findings it adds). */
  acks?: AckState;
  /** b333: what the opt-in link-drift rule did (collectFindings' linkDrift); absent unless asked. */
  linkDrift?: CollectedFindings['linkDrift'];
  /** The repo's name as the scan read it (package.json name, else the folder name); the text header shows it. */
  repoName: string;
  /** E3 (b813): the project folders (board, sim), null without a `.c4mp` anchor; locateFindings reads it. */
  project: ProjectPaths | null;
}

/**
 * Check the plan against the code: parse the plan first, build the snapshot with it (as `view` does),
 * gather the findings (plan rules + board rules, collectFindings) at or above `minSeverity` (default info). Writes nothing.
 * Returns null when the repo has no .c4 files. `parseCacheDir` (E3, b813): the disk parse cache folder (repoCacheDir), as
 * the query commands pass it; without it only the per-process cache is used (c4mp check, MCP).
 * `session` (SCAN-4): a scan session of the same repo and config to take the snapshot from instead of scanning (the MCP
 * server's QueryContext session); the snapshot keeps the calls this check asks for, so the findings are the same.
 * `linkDrift` (b333, K7): also run the opt-in git rule link-drift (check --link-drift); result.linkDrift says what it did.
 */
export function runCheck(
  repoRoot: string,
  cli: Partial<C4pmConfig>,
  opts: { sprint?: string; minSeverity?: Severity; parseCacheDir?: string | null; session?: ScanSession; linkDrift?: boolean },
): CheckResult | null {
  const { config, project } = openProject(repoRoot, cli);
  const found = findPlan(repoRoot, config);
  const plan = found.plan;
  if (!plan) return null;

  // Phase 26 (T26-13): the opt-in rule no-tests attaches the tests, which needs the calls of the test files. T8 (Q6): an
  // s-item with a function -> function step pair needs every call (true covers 'tests'); else no s-item costs anything.
  const collectCalls = needsCallIndex(project, plan) ? true : config.tests?.noTests === true ? 'tests' : undefined;
  const snapshot = opts.session
    ? opts.session.snapshotFor(plan, { calls: collectCalls ?? false })
    : scanWithPlan(repoRoot, config, plan, {
      ...(collectCalls ? { collectCalls } : {}),
      ...(opts.parseCacheDir ? { parseCacheDir: opts.parseCacheDir } : {}),
    });

  const collected = collectFindings(repoRoot, project, plan, snapshot, {
    sprint: cli.sprint ?? opts.sprint,
    minSeverity: opts.minSeverity,
    today: todayIso(),
    ...(config.tests ? { tests: config.tests } : {}),
    planDir: found.dir,
    config,
    ...(opts.linkDrift === true ? { linkDrift: true } : {}),
  });
  // FIND-3: acked findings stay in the list (JSON and MCP stay raw, K2(e)), marked so text, GitHub and --fail-on skip them.
  const acked = new Set(collected.acks.acknowledged);
  const findings = acked.size === 0 ? collected.all : collected.all.map((f) => (acked.has(f) ? { ...f, acknowledged: true as const } : f));
  return {
    config, plan, snapshot, findings, acks: collected.acks, repoName: snapshot.meta.repoName, project,
    ...(collected.linkDrift ? { linkDrift: collected.linkDrift } : {}),
  };
}

/** E3 (b813): a check finding with the place an editor shows it (null only when the plan has no file to fall back on). */
export type LocatedFinding = PlanFinding & { location: FindingLocation | null };

/**
 * E3 (b813): every finding of a check (default `result.findings`) with its file and line (locateFinding). Reads the
 * board file once. A finding locateFinding cannot place goes to line 1 of the first plan file, its message prefixed
 * with `[<id>]`, so no finding is lost. The given findings are not mutated.
 */
export function locateFindings(result: CheckResult, findings: PlanFinding[] = result.findings): LocatedFinding[] {
  const boardFile = result.project ? boardFileFor(result.project) : null;
  let boardText: string | null = null;
  if (boardFile !== null) {
    try { boardText = fs.readFileSync(boardFile, 'utf8'); } catch { boardText = null; }   // no board: b-items go to line 1
  }
  const ctx: LocateContext = {
    plan: result.plan,
    snapshot: result.snapshot,
    boardFile,
    boardText,
    simDir: result.project ? simDirFor(result.project) : null,
  };
  const fallback = result.plan.files.length > 0 ? { file: result.plan.files[0], line: 1, endLine: null } : null;
  return findings.map((f) => {
    const location = locateFinding(f, ctx);
    if (location !== null || fallback === null) return { ...f, location };
    return { ...f, message: `[${f.id}] ${f.message}`, location: { ...fallback } };
  });
}

/** FIND-4 (b327, K2(e)): how MCP `check` shapes the findings. Every default keeps the raw array of `c4mp check --format json`. */
export interface CheckViewOptions {
  /** true: rows grouped by file (present(), as the text check groups them) in an object; default false: the raw array */
  group?: boolean;
  /** false drops the findings an ack covers (`acknowledged: true`); default true: listed with the mark */
  includeAcknowledged?: boolean;
  /** false drops the info findings (the text check's default); default true: listed, as in `--format json` */
  all?: boolean;
}

/** FIND-4: MCP `check` with `group: true`: rows as `present` builds them, the info left out, the acked findings left out, stale acks. */
export interface GroupedCheck {
  rows: FindingRow[];
  /** info findings left out by `all: false`, per rule ({severity, rule, count, files}) */
  hidden: HiddenGroup[];
  /** acknowledged findings left out by `includeAcknowledged: false` */
  acknowledged: number;
  /** ack entries that match no finding (see `c4mp ack list`) */
  staleAcks: AckEntry[];
  /** b1170: what the opt-in link-drift rule did (MCP `link_drift: true`); absent when it was not asked */
  linkDrift?: CollectedFindings['linkDrift'];
}

/**
 * FIND-4 (b327): the findings of a check as MCP `check` returns them. With every option at its default this is
 * `result.findings` itself (byte-identical to `--format json`); `includeAcknowledged: false` and `all: false` filter the
 * array; `group: true` returns a GroupedCheck instead (b1170: with `linkDrift` when the check ran link drift). Pure.
 */
export function checkView(result: CheckResult, o: CheckViewOptions = {}): PlanFinding[] | GroupedCheck {
  const all = o.all !== false;
  const findings = o.includeAcknowledged === false ? result.findings.filter((f) => !isAcknowledged(f)) : result.findings;
  const acknowledged = result.findings.length - findings.length;
  if (o.group !== true) return all ? findings : findings.filter((f) => f.severity !== 'info');
  const p = present(findings, { showInfo: all, group: true });
  return {
    rows: p.shown, hidden: p.hidden, acknowledged, staleAcks: result.acks?.stale ?? [],
    ...(result.linkDrift ? { linkDrift: result.linkDrift } : {}),
  };
}

/** @deprecated b475 (ARR-CL-A1): the old library name (src/index.ts). Use runCheck: it reads the config and the plan,
 *  builds the scan with the plan and returns the plan and board findings. */
export const checkPlan: typeof ownership.checkPlan = ownership.checkPlan;
