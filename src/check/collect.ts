import { checkPlan, compareFindings } from '../c4/check';
import { loadWireframes, type WireframeLoad } from '../c4/wireframeFiles';
import { checkWireframes } from '../c4/wireframeCheck';
import { checkLayerDirection } from '../c4/layerCheck';
import { checkFoundation } from '../c4/foundationCheck';
import { checkLinkDrift } from '../c4/linkDrift';
import type { LinkDriftResult } from '../c4/linkDrift';
import { boardForView } from '../board/run';
import { simsForCheck } from '../sim/run';
import { readStorage, type StorageState } from '../storage/storageState';
import { checkStorage } from '../storage/checkStorage';
import { CMD_NAME, MIN_SEVERITIES, SEVERITY_ORDER } from '../constants';
import { applyAcks, splitNotChecked } from '../findings/ack';
import { ACK_FILE_NAME, ackTarget, loadAcks } from '../findings/ackFile';
import type { AckEntry } from '../findings/types';
import type { BoardFile, C4pmConfig, Plan, PlanFinding, ProjectPaths, Severity, SimItem, Snapshot, TestsConfig } from '../types';

/** FIND-3 (b326): the project's ack file as the check read it. Acks are presentation only (the plan write gate ignores them). */
export interface AckState {
  /** absolute path of `acknowledged.json`; null without a project */
  file: string | null;
  /** the entries of the file (none when it is missing or invalid) */
  entries: AckEntry[];
  /** the findings of `all` that an entry covers (same objects): listed by JSON/MCP, hidden by the text check, not counted for --fail-on */
  acknowledged: PlanFinding[];
  /** entries that match no raw finding of any source (before the --min-severity cut); never an entry of `notChecked` */
  stale: AckEntry[];
  /**
   * b1171: entries of an opt-in rule (findings/ack.ts OPT_IN_RULES, e.g. link-drift without --link-drift) that did not run
   * in this pass: neither stale nor covering anything, "not checked in this run".
   */
  notChecked: AckEntry[];
  /** b1171: the opt-in rules (OPT_IN_RULES keys) that ran in this pass */
  optInRan: string[];
  /** the findings about the file itself (in `all` too): `stale-ack` info per stale entry, `ack-file-invalid` warning for a bad file */
  findings: PlanFinding[];
}

/** FIND-3: the findings about the ack file: one `ack-file-invalid` warning for a bad file, one `stale-ack` info per stale entry. */
export function ackFileFindings(error: string | null, stale: AckEntry[]): PlanFinding[] {
  const out: PlanFinding[] = [];
  if (error !== null) out.push({ severity: 'warning', rule: 'ack-file-invalid', id: ACK_FILE_NAME, message: error.split('\n').join('; ') });
  for (const a of stale) {
    out.push({
      severity: 'info', rule: 'stale-ack', id: `${ACK_FILE_NAME}#${a.rule}:${a.id ?? a.glob}`,
      message: `ack of ${a.rule} ${ackTarget(a)} matches no finding (fixed, renamed or removed): ${CMD_NAME} ack remove ${a.rule} ${a.id !== undefined ? `--id '${a.id}'` : `--glob '${a.glob}'`} --yes`,
    });
  }
  return out;
}

/** What `collectFindings` returns: the raw parts and their merge. */
export interface CollectedFindings {
  /**
   * `checkPlan` output, then the storage rules (storage/checkStorage.ts), the wireframe rules (c4/wireframeCheck.ts) and
   * the layer direction rules (c4/layerCheck.ts, b466) and the foundation suggestion (c4/foundationCheck.ts, b908), at or above `minSeverity`, sorted by severity, rule, id
   * (compareFindings, b615). Empty when there is no plan.
   */
  plan: PlanFinding[];
  /** The loaded board (null when the repo has no board file), for callers that also draw it. */
  boardData: BoardFile | null;
  /** W7 (b303): the one load of the screens' wireframe files the rules read; the page draws the same (null without a plan). */
  wireframes: WireframeLoad | null;
  /** STOR-3 (S2): the one storage read (readStorage) the storage rules used; the page reuses it. null without a store (Q4) or plan. */
  storage: StorageState | null;
  /** Board findings at or above `minSeverity`, sorted by severity, rule, id. */
  board: PlanFinding[];
  /** Phase 25 (T7): s-item findings (sim/run.ts simsForCheck) at or above `minSeverity`, sorted by severity, rule, id. */
  sims: PlanFinding[];
  /** The s-items that parsed (null when the project has no sim folder), for the page (S4) to draw. */
  simData: SimItem[] | null;
  /** FIND-3 (b326): the ack file, what it covers and its own findings. */
  acks: AckState;
  /**
   * b333 (DRIFT-1): what the opt-in git rule link-drift did (links checked, time, the note when git could not read the
   * history); its findings are in `plan`. Absent unless the caller asked (`linkDrift: true`) and there is a plan.
   */
  linkDrift?: Omit<LinkDriftResult, 'findings'> & { findings: number };
  /** `plan` + `board` + `sims` + `acks.findings`: stable merge by severity, plan findings first inside a severity, then board, then sims. */
  all: PlanFinding[];
}

/**
 * b1171: the opt-in rules (findings/ack.ts OPT_IN_RULES) that ran in this pass: link-drift when it was asked and git could
 * read the history (`driftRead`), layer-skip with config layers.skip, no-tests with config tests.noTests. None without a plan.
 */
function optInRulesRan(hasPlan: boolean, driftRead: boolean, opts: { tests?: TestsConfig; config: C4pmConfig }): string[] {
  if (!hasPlan) return [];
  return [
    ...(driftRead ? ['link-drift'] : []),
    ...(opts.config.layers?.skip === true ? ['layer-skip'] : []),
    ...(opts.tests?.noTests === true ? ['no-tests'] : []),
  ];
}
/**
 * The ONE place that gathers findings (PHASE_23_24 rule 3, S4). CLI `check`, MCP `check`, `status` and the view all call it;
 * a new finding source is added here and every consumer sees it. Raw: no grouping, hiding or acks (that is the presentation layer).
 * `project`: the caller's opened project (openProject; null without an anchor), whose board the board rules read.
 * `plan` null (no .c4 files) skips the rule engine; the board rules still run. `minSeverity` (default info) cuts both sources.
 * planDir and config are for the rule sets that read files (wireframes W7, storage STOR-3); config.layers.skip turns on layer-skip.
 * `linkDrift` (b333, K7) adds the git rule link-drift (threshold config.linkDrift.lines, b1170 config.linkDrift.followMoves);
 * off by default, it reads git.
 */
export function collectFindings(
  repoRoot: string,
  project: ProjectPaths | null,
  plan: Plan | null,
  snapshot: Snapshot,
  opts: { sprint?: string; minSeverity?: Severity; today: string; tests?: TestsConfig; planDir: string | null; config: C4pmConfig; linkDrift?: boolean },
): CollectedFindings {
  const limit = SEVERITY_ORDER.indexOf(opts.minSeverity ?? 'info');
  // b707: an unknown level (a typo) used to keep nothing, so a CI gate passed with a critical finding.
  if (limit < 0) throw new Error(`unknown minimum severity '${String(opts.minSeverity)}'; use ${MIN_SEVERITIES.join(', ')}`);
  const keep = (f: PlanFinding): boolean => SEVERITY_ORDER.indexOf(f.severity) <= limit;

  let wireframes: WireframeLoad | null = null;
  let storage: StorageState | null = null;
  let rawPlan: PlanFinding[] = [];
  let drift: LinkDriftResult | null = null;
  if (plan) {
    wireframes = loadWireframes(repoRoot, opts.planDir, plan.elements.filter((e) => e.kind === 'screen').map((e) => e.id));
    // Q4: no store in the plan = no storage read and no storage finding (keeps check fast on repos without a storage plan).
    if (plan.elements.some((e) => e.kind === 'store')) storage = readStorage(plan, repoRoot, opts.config);
    rawPlan = [
      ...checkPlan(plan, snapshot, repoRoot, { sprint: opts.sprint, ...(opts.tests ? { tests: opts.tests } : {}) }),
      ...(storage ? checkStorage(plan, storage) : []),
      ...checkWireframes(plan, wireframes),
      // b466: code arrows against the plan's subregion order; not in checkPlan (planTx gates every plan edit with checkPlan).
      ...checkLayerDirection(plan, snapshot, { skip: opts.config.layers?.skip === true }),
      // b908: fan-in suggestion; not in checkPlan for the same reason as the layer rules
      ...checkFoundation(plan, snapshot),
    ];
    // b333 (K7): opt-in and slower (git blame + git log); in rawPlan so acks and the severity cut treat it like any plan rule
    if (opts.linkDrift === true) {
      const ld = opts.config.linkDrift;
      drift = checkLinkDrift(plan, snapshot, repoRoot, {
        ...(ld?.lines !== undefined ? { lines: ld.lines } : {}),
        ...(ld?.followMoves !== undefined ? { followMoves: ld.followMoves } : {}),
      });
      rawPlan.push(...drift.findings);
    }
  }
  // b615: one sort over every source, so storage and wireframe findings take their severity place too.
  const planFindings = rawPlan.filter(keep).sort(compareFindings);
  const bf = boardForView(repoRoot, project, plan, opts.today);
  const board = bf.findings.filter(keep);
  // Phase 25 T7: the s-item rules (the project's sim/ folder); no folder = no load, no finding.
  const sf = simsForCheck(project, plan, snapshot);
  const sims = sf.findings.filter(keep);

  // FIND-3 (b326): the ack file. Stale acks are computed on the RAW findings of every source (S2 order), so a
  // --min-severity cut never makes an ack look stale; the stale entries and a bad file become findings of their own.
  const loaded = loadAcks(project);
  const split = applyAcks([...rawPlan, ...bf.findings, ...sf.findings], loaded.entries);
  const ackedSet = new Set(split.acknowledged);
  // b1171: an ack of an opt-in rule that did not run (link-drift without --link-drift) is "not checked", never stale
  const optInRan = optInRulesRan(plan !== null, drift !== null && drift.note === null, opts);
  const { stale, notChecked } = splitNotChecked(split.stale, new Set(optInRan));
  const ackFindings = ackFileFindings(loaded.error, stale).filter(keep);

  const extra = [...board, ...sims, ...ackFindings];
  const all = extra.length === 0
    ? planFindings
    : [...planFindings, ...extra]
        .map((f, i) => ({ f, i }))
        .sort((a, b) => SEVERITY_ORDER.indexOf(a.f.severity) - SEVERITY_ORDER.indexOf(b.f.severity) || a.i - b.i)
        .map((x) => x.f);
  const acks: AckState = {
    file: loaded.file,
    entries: loaded.entries,
    acknowledged: all.filter((f) => ackedSet.has(f)),
    stale,
    notChecked,
    optInRan,
    findings: ackFindings,
  };
  return {
    plan: planFindings, boardData: bf.data, wireframes, storage, board, sims, simData: sf.data, acks,
    ...(drift ? { linkDrift: { checked: drift.checked, note: drift.note, ms: drift.ms, findings: drift.findings.length } } : {}),
    all,
  };
}
