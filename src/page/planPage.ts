import type { BuildInput, ParseIssue, Plan, PlanFinding, SimItem, ViewModel } from '../types';
import { TOOL_VERSION } from '../constants';
import { parseBoard } from '../board/parse';
import { attachBoard } from '../board/view';
import { parsePlanTexts } from '../plan/parser';
import { checkSims } from '../sim/check';
import { parseSimFiles } from '../sim/load';
import { resolveSimTarget } from '../sim/resolve';
import { buildSnapshot } from '../snapshot/build';
import { layoutView } from '../view/layout';
import { buildViewModel } from '../view/model';
import { buildNavView } from '../view/navLayout';
import { buildViewSims } from '../view/simModel';
import { buildStorageView } from '../view/storageModel';
import { forEachNode } from '../view/tree';
import { log } from '../log';
import { loadWireframesFrom, textWireframeSource, type WireframeFile } from '../c4/wireframeFiles';
import { keysOfHit, pageData, withRenderedContainerCount } from './pageParts';
import type { PlanSource } from './planSource';

// Web tier 1 (A1, b1262): the page data from a project's texts, the same model steps as buildPageModel (html.ts) without
// the scan. It runs in a browser: no fs, no scan, no pipeline and no html.ts here.

/**
 * Stands for the repo folder where a reused function wants an absolute one. No such folder exists, so the view model's
 * history reader finds nothing even when this runs in Node; the page itself gets repoPath ''.
 */
const NO_REPO = '/c4mp-no-code-read';

/**
 * The page data (`window.C4PM_DATA`) of one project's plan, board and simulations, no code read: `noCode` is set, and
 * every text or link that could not be used is a line in `warnings` (also on the page: `notices`). Not run: the check
 * rules (they read code and disk), tests, drift. `meta.commit` null: the header says "no git"; `meta.date` is ISO 8601.
 */
export function buildPlanPage(
  source: PlanSource,
  meta: { repoName: string; commit: string | null; date: string },
): { data: object; warnings: string[] } {
  const warnings = [...source.problems];
  const plan = source.planTexts.size > 0 ? parsePlanTexts(NO_REPO, source.planTexts) : null;
  if (plan) warnings.push(...planWarnings(plan));
  else if (source.projectId !== null) warnings.push(`project '${source.projectId}' has no plan files (.c4)`);
  const wireframes = plan ? loadWireframeTexts(source, plan, warnings) : undefined;

  // A scan names our system after the project, whose folder is `projects/<id>`: that id maps it to the plan's system (its
  // title and uid, and which other systems are outside). The GitHub or folder name may be anything.
  const input: BuildInput = {
    meta: {
      tool: TOOL_VERSION, repoPath: NO_REPO, repoName: source.projectId ?? meta.repoName, createdAt: meta.date,
      git: meta.commit === null ? null : { commit: meta.commit, branch: '', date: meta.date, depth: 0 },
    },
    containers: [], components: [], outlines: [], imports: [], componentEdges: [], fileEdges: [],
  };
  const components = plan?.elements.filter((e) => e.kind === 'component').length ?? 0;
  const summary = `${meta.repoName} — 0 containers, ${components} component${components === 1 ? '' : 's'} in the plan; the code was not read`;
  let model = withRenderedContainerCount(
    buildViewModel(buildSnapshot(input, plan ?? undefined), summary, plan ?? undefined, plan ? source.planTexts : undefined, { planTitle: true, wireframes }),
  );
  model.repoPath = '';
  model.noCode = true;
  drawByPlanStatus(model);

  // The order of buildPageModel: the IO and storage trees first, so simulations and board links can name their nodes.
  if (model.nav) model.navView = buildNavView(model.nav);
  if (plan) {
    const stores = plan.elements.filter((e) => e.kind === 'store')
      .map((element) => ({ element, reader: null, model: null, files: [], matching: null, fieldDiffs: [] }));
    const storage = stores.length > 0 ? buildStorageView(plan, { stores, hits: [] }) : null;
    if (storage) model.storageView = storage;
  }
  attachSims(model, source, plan, warnings);
  if (source.boardText !== null) model = attachBoardText(model, source.boardText, warnings);

  if (warnings.length > 0) model.notices = warnings;
  model = layoutView(model);
  log('page', 'buildPlanPage', { elements: plan?.elements.length ?? 0, warnings: warnings.length });
  return { data: pageData(model), warnings };
}

/**
 * The wireframes of the plan's screens from the io/ texts (loadWireframesFrom on a text source). One warning line for each
 * wireframe that cannot be used, each stylesheet link left out, and each file that names no screen. Undefined without files.
 */
function loadWireframeTexts(source: PlanSource, plan: Plan, warnings: string[]): Map<string, WireframeFile> | undefined {
  if (source.ioTexts.size === 0 || source.dataDir === null || source.projectId === null) return undefined;
  const io = `${source.dataDir}/projects/${source.projectId}/plan/io`;
  const screens = plan.elements.filter((e) => e.kind === 'screen').map((e) => e.id);
  const load = loadWireframesFrom(textWireframeSource(source.ioTexts, io), io, screens);
  if (load.status !== 'ok') return undefined;
  for (const w of load.files.values()) {
    if (w.error !== undefined) warnings.push(`wireframe ${w.file}: ${w.error}`);
    for (const b of w.badLinks) warnings.push(`wireframe ${w.file}: stylesheet link ${b.href === null ? '(no href)' : b.href} left out: ${b.reason}`);
  }
  for (const o of load.orphans) warnings.push(`wireframe ${o}: names no screen of the plan, not drawn`);
  return load.files;
}

const issueLine = (i: ParseIssue): string => `${i.file}:${i.line}: ${i.message}`;

/** The plan's parse issues, then each relation or extend block that names an element the plan does not have (the map leaves it out). */
function planWarnings(plan: Plan): string[] {
  const ids = new Set(plan.elements.map((e) => e.id));
  const out = plan.issues.map(issueLine);
  for (const r of plan.relations) {
    for (const end of [r.from, r.to]) {
      if (!ids.has(end)) out.push(`${r.source.file}:${r.source.line}: relation ${r.from} -> ${r.to}: no plan element '${end}'`);
    }
  }
  for (const x of plan.extends ?? []) {
    if (!ids.has(x.fqn)) out.push(`${x.source.file}:${x.source.line}: extend ${x.fqn}: no plan element '${x.fqn}'`);
  }
  return out;
}

/** model.sims from the simulation texts. The refs are checked against the plan alone (checkSims with no code). */
function attachSims(model: ViewModel, source: PlanSource, plan: Plan | null, warnings: string[]): void {
  const fileOf = new Map([...source.simTexts.keys()].map((p) => [p.slice(p.lastIndexOf('/') + 1), p]));
  const loaded = parseSimFiles(new Map([...fileOf].map(([name, p]) => [name, source.simTexts.get(p) as string])));
  for (const i of [...loaded.issues, ...loaded.notes]) warnings.push(`${fileOf.get(i.file) ?? i.file}: ${i.message}`);
  if (loaded.items.length === 0) return;
  const findings: PlanFinding[] = checkSims(loaded.items, { plan, code: null, callFiles: null });
  for (const f of findings) if (f.severity !== 'info') warnings.push(`simulation ${f.message}`);
  const pathOf = (id: SimItem['id']): string => fileOf.get(`${id}.json`) as string;
  model.sims = buildViewSims(model, {
    items: loaded.items, findings, fileOf: pathOf, keysOf: (ref) => keysOfHit(resolveSimTarget(ref, plan, null)),
  });
}

/** model.board from the board text; a board that does not parse leaves the page without one. Links to nothing are warnings. */
function attachBoardText(model: ViewModel, text: string, warnings: string[]): ViewModel {
  const parsed = parseBoard(text);
  for (const i of [...parsed.issues, ...parsed.notes]) warnings.push(`board: ${i.message}`);
  if (!parsed.data) return model;
  const out = attachBoard(model, parsed.data, []);
  for (const board of out.board?.boards ?? []) {
    for (const item of board.items) {
      for (const uid of item.deadLinks) warnings.push(`board: ${item.id} links '${uid}', which names nothing on this page`);
    }
  }
  return out;
}

/**
 * Without code every plan function is a ghost, which the map draws dashed as "planned". The plan's own status decides
 * here instead: `planned` stays, `done` is drawn as built, and any other state, or none, carries no mark (b1265).
 */
function drawByPlanStatus(model: ViewModel): void {
  forEachNode(model.root, (n) => {
    if (n.builtState !== 'planned' || n.planned?.status === 'planned') return;
    if (n.planned?.status === 'done') n.builtState = 'built';
    else delete n.builtState;
    n.detail = n.detail.replace(/^planned · /, '');   // the prefix view/model.ts ghostNode puts before the signature
  });
}
