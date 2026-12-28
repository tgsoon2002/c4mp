import { C4_EXTENSION, DATA_DIR, LEGACY_DATA_DIR } from '../constants';
import { log } from '../log';
import { RELEASE_MARKS_FILE } from '../release/marks';
import { isObj } from '../util/obj';

// Web tier 1 (A1, b1262): the folder rules of a project's data folder, on file texts instead of a disk. Pure: it runs in a
// browser, so no fs, no scan and no html.ts here.

/** The texts of one project, sorted by what they are. Every Map key is the repo-relative path as it was given. */
export interface PlanSource {
  /** The data folder the repo uses (`.c4mp`, else the old `.c4pm`); null when the texts hold neither. */
  dataDir: string | null;
  /** Every folder under `<dataDir>/projects/`, sorted. */
  projectIds: string[];
  /** The project the texts below come from; null when there is none, or several and none was asked for. */
  projectId: string | null;
  planTexts: Map<string, string>;
  boardText: string | null;
  simTexts: Map<string, string>;
  ioTexts: Map<string, string>;
  /** plan/release-marks.txt (b1373), or null without one. */
  releaseMarksText: string | null;
  /** What could not be read or chosen, one line each; never thrown. */
  problems: string[];
}

/** Folders and files of a project that hold no plan text on purpose, so leaving them out is no problem to report. */
const NOT_PLAN_TEXT = /^(?:data\/|history\/|acknowledged\.json$)/;
const HIDDEN = /(?:^|\/)\.[^/]*$/;   // .gitignore, .DS_Store

/**
 * Sort the texts of a repo's data folder (repo-relative path -> text; paths outside it are ignored). The rules are
 * dataDirAt's (src/paths.ts): `.c4mp` wins over `.c4pm`. One project: that one; several: `projectId` says which.
 */
export function readPlanSource(texts: ReadonlyMap<string, string>, projectId?: string): PlanSource {
  const out: PlanSource = {
    dataDir: null, projectIds: [], projectId: null, planTexts: new Map(), boardText: null, simTexts: new Map(), ioTexts: new Map(),
    releaseMarksText: null, problems: [],
  };
  const paths = [...texts.keys()].sort();
  const holds = (dir: string): boolean => paths.some((p) => p.startsWith(`${dir}/`));
  out.dataDir = [DATA_DIR, LEGACY_DATA_DIR].find(holds) ?? null;
  if (out.dataDir === null) {
    out.problems.push(`no ${DATA_DIR} folder: this repo has no plan to show`);
    return out;
  }
  if (out.dataDir === DATA_DIR && holds(LEGACY_DATA_DIR)) {
    out.problems.push(`the repo holds both ${DATA_DIR} and ${LEGACY_DATA_DIR}; using ${DATA_DIR} and ignoring ${LEGACY_DATA_DIR}`);
  }

  const projects = `${out.dataDir}/projects/`;
  out.projectIds = [...new Set(paths.filter((p) => p.startsWith(projects) && p.includes('/', projects.length))
    .map((p) => p.slice(projects.length, p.indexOf('/', projects.length))))].sort();
  out.projectId = chooseProject(out, projectId);
  if (out.projectId !== null) sortProjectTexts(out, texts, paths, `${projects}${out.projectId}/`);
  const elsewhere = planElsewhere(out, texts.get(`${out.dataDir}/config.json`));
  if (elsewhere !== null) out.problems.push(elsewhere);
  log('page', 'readPlanSource', { dataDir: out.dataDir, projects: out.projectIds, project: out.projectId, plan: out.planTexts.size, problems: out.problems.length });
  return out;
}

/** The asked project, else the only one; else null with the reason in `problems`. */
function chooseProject(out: PlanSource, asked: string | undefined): string | null {
  const list = out.projectIds.join(', ');
  if (out.projectIds.length === 0) out.problems.push(`${out.dataDir} holds no project`);
  else if (asked !== undefined && !out.projectIds.includes(asked)) out.problems.push(`no project '${asked}' in ${out.dataDir}; it holds: ${list}`);
  else if (asked !== undefined) return asked;
  else if (out.projectIds.length === 1) return out.projectIds[0];
  else out.problems.push(`${out.dataDir} holds several projects, choose one: ${list}`);
  return null;
}

/** Put every text under the project folder `root` in its place; a file no reader takes is a problem, not a silent skip. */
function sortProjectTexts(out: PlanSource, texts: ReadonlyMap<string, string>, paths: string[], root: string): void {
  for (const p of paths) {
    if (!p.startsWith(root)) continue;
    const rel = p.slice(root.length);
    const text = texts.get(p) as string;
    if (rel === 'board/board.json') out.boardText = text;
    else if (rel === `plan/${RELEASE_MARKS_FILE}`) out.releaseMarksText = text;
    else if (rel.startsWith('plan/') && rel.endsWith(C4_EXTENSION)) out.planTexts.set(p, text);
    else if (/^plan\/io\/[^/]+\.(?:html|css)$/.test(rel)) out.ioTexts.set(p, text);
    else if (/^sim\/[^/]+\.json$/.test(rel)) out.simTexts.set(p, text);
    else if (!NOT_PLAN_TEXT.test(rel) && !HIDDEN.test(rel)) out.problems.push(`${p}: not a plan, board, simulation or wireframe file (skipped)`);
  }
}

/** The config's `architectureDir` names another plan folder, which `c4mp view` reads first and this page does not. */
function planElsewhere(out: PlanSource, configText: string | undefined): string | null {
  if (configText === undefined) return null;
  let config: unknown;
  try {
    config = JSON.parse(configText);
  } catch (err) {
    return `${out.dataDir}/config.json is not valid JSON (${(err as Error).message})`;
  }
  const dir = isObj(config) ? config.architectureDir : null;
  return typeof dir === 'string' && dir !== '' ? `the config keeps the plan in '${dir}' (architectureDir); only ${out.dataDir} is read here` : null;
}
