// b333 (DRIFT-1, K7): link drift from git, the opt-in rule behind `c4mp check --link-drift`. No plan format change: the
// time a link was set is the commit git blame gives for its `link` line (or the element's `description` line, whichever
// is newer: re-wording the description after a review counts as "still right"), and the drift is what git log counts
// on the linked file, or on the linked function's lines, since that commit. Slower than the other rules (one git blame
// per .c4 file, one git log per linked file, one git log -L per drifted function), so it runs only when asked.
import * as fs from 'fs';
import * as path from 'path';
import type { Plan, PlanElement, PlanFinding, PlanLink, Snapshot, SnapshotFile } from '../types';
import { blameFile, commitParents, commitsSince, fileChanges, gitHistoryState, lineChangesSince } from '../history/git';
import type { BlameLine, ChangeCount } from '../history/git';
import { elementsNamed } from '../languages/treesitter';
import { URL_LINK } from '../plan/resolve';
import { log, timeStart } from '../log';

const TAG = 'linkDrift';

/** The rule name (PS-6 note in PLAN-STANDARD; full text in DOC-1). Severity info: a hint that a link may be stale, not a broken plan. */
export const LINK_DRIFT_RULE = 'link-drift';

/** Default threshold: lines added + deleted in the linked code since the link was set. Config `"linkDrift": {"lines": n}`. */
export const LINK_DRIFT_LINES = 100;

/**
 * b1170: blame the plan files with `-w -M -C` (followMoves), so a link line moved or re-indented into another component
 * or .c4 file keeps the commit that set it. Off by default: on C4MP's own repo it made the rule 1.7-2x slower (3.1 s ->
 * 5.3-7.4 s, 667 links) and changed no finding at the default 100 lines (4 more at 30). Config
 * `"linkDrift": {"followMoves": true}` turns it on.
 */
export const LINK_DRIFT_FOLLOW_MOVES = false;

export interface LinkDriftResult {
  /** one `link-drift` info finding per drifted link; id = the element fqn (like dead-link) */
  findings: PlanFinding[];
  /** links measured (file or path#name links of a committed plan line, the path a file) */
  checked: number;
  /** one sentence when the rule could not run (git missing, not a work tree, shallow clone); null when it ran */
  note: string | null;
  /** wall time of the rule in ms */
  ms: number;
}

/** Lines `from..to` (1-based, inclusive) of a .c4 block minus the blocks of its children. */
interface Block {
  from: number;
  to: number;
  skip: { from: number; to: number }[];
}

/** The 1-based line of the element's `link <raw>` line and of its own `description` line (null when not found). */
function anchorLines(text: string[], block: Block, raw: string): { link: number | null; description: number | null } {
  let link: number | null = null;
  let description: number | null = null;
  for (let n = block.from; n <= block.to && n <= text.length; n++) {
    if (block.skip.some((s) => n >= s.from && n <= s.to)) continue;
    const t = text[n - 1].trim();
    if (link === null && /^link\s/.test(t) && t.slice(4).trim().split(/\s+/)[0] === raw) link = n;
    if (description === null && /^description\s/.test(t)) description = n;
  }
  return { link, description };
}

/** The HEAD lines a link points at: its #Lx-Ly, the scanned function of its #name, the whole file (null), or undefined when the name is not found. */
function targetLines(link: PlanLink, file: SnapshotFile | undefined): { start: number; end: number } | null | undefined {
  if (link.lines) return link.lines;
  if (!link.name) return null;
  const hit = file ? elementsNamed(file, link.name)[0] : undefined;
  return hit ? { start: hit.startLine, end: hit.endLine } : undefined;
}

const total = (c: ChangeCount): number => c.added + c.deleted;

/**
 * The `link-drift` findings of a plan: for each file or `path#name` link of an element that is not `planned` or
 * `abandoned` (a planned element may link the file it will become; abandoned code is meant to go), whose `link` line is
 * committed and whose path is a file: the lines added + deleted in that file (or in the function's lines, traced back
 * with git log -L) since the newer of the commits that last changed the link line and the element's description line
 * (b1170: with `followMoves`, default LINK_DRIFT_FOLLOW_MOVES, blame -w -M -C: moving a line is not changing it).
 * At or above `opts.lines` (default LINK_DRIFT_LINES) -> one info finding. Folder and URL links are skipped (a folder
 * grows by design; dead-link covers a missing path, broken-function a missing name). When git cannot read the history
 * (gitHistoryState) no finding and one `note`. A .c4 file git cannot blame (not committed) is skipped.
 */
export function checkLinkDrift(
  plan: Plan, snapshot: Snapshot, repoRoot: string, opts: { lines?: number; followMoves?: boolean } = {},
): LinkDriftResult {
  const started = Date.now();
  const stop = timeStart('link drift (git)');
  const threshold = opts.lines ?? LINK_DRIFT_LINES;
  const state = gitHistoryState(repoRoot);
  if (!state.ok) {
    log(TAG, 'not run', { reason: state.reason });
    stop('not run');
    return { findings: [], checked: 0, note: `link drift not checked: ${state.reason}`, ms: Date.now() - started };
  }

  const files = new Map(snapshot.files.map((f) => [f.file, f]));
  const children = new Map<string, PlanElement[]>();
  for (const e of plan.elements) if (e.parent) children.set(e.parent, [...(children.get(e.parent) ?? []), e]);

  const texts = new Map<string, string[] | null>();
  const blames = new Map<string, (BlameLine | null)[] | null>();
  const planFile = (file: string): { text: string[]; blame: (BlameLine | null)[] } | null => {
    if (!blames.has(file)) {
      try {
        texts.set(file, fs.readFileSync(path.join(repoRoot, file), 'utf8').split('\n'));
        blames.set(file, blameFile(repoRoot, file, { followMoves: opts.followMoves ?? LINK_DRIFT_FOLLOW_MOVES }));
      } catch (err) {
        log(TAG, 'plan file not blamed, its links skipped', { file, error: String(err).split('\n')[0] });
        blames.set(file, null);
      }
    }
    const blame = blames.get(file);
    const text = texts.get(file);
    return blame && text ? { text, blame } : null;
  };

  // Pass 1: every measurable link with its candidate anchors (the commits of its link line and its description line).
  interface Job { element: PlanElement; link: PlanLink; anchors: BlameLine[]; lines: { start: number; end: number } | null }
  const jobs: Job[] = [];
  for (const element of plan.elements) {
    const status = element.metadata.status;
    if (status === 'planned' || status === 'abandoned' || element.links.length === 0) continue;
    const pf = planFile(element.source.file);
    if (!pf) continue;
    const block: Block = {
      from: element.source.line,
      to: element.source.endLine ?? element.source.line,
      skip: (children.get(element.id) ?? [])
        .filter((c) => c.source.file === element.source.file)
        .map((c) => ({ from: c.source.line, to: c.source.endLine ?? c.source.line })),
    };
    for (const link of element.links) {
      if (URL_LINK.test(link.raw) || link.path.endsWith('/')) continue;
      let isFile = false;
      try { isFile = fs.statSync(path.join(repoRoot, link.path)).isFile(); } catch { isFile = false; }
      if (!isFile) continue;
      const at = anchorLines(pf.text, block, link.raw);
      if (at.link === null) continue;
      const anchors = [at.link, ...(at.description !== null ? [at.description] : [])].map((n) => pf.blame[n - 1]);
      if (anchors.some((a) => !a)) continue;   // a line not committed yet: just set or just reviewed
      const lines = targetLines(link, files.get(link.path));
      if (lines === undefined) continue;
      jobs.push({ element, link, anchors: anchors as BlameLine[], lines });
    }
  }

  // Pass 2: two history reads for every whole-file count: the commit graph and the numstat log of all linked files;
  // `anchor..HEAD` is then a walk of the graph per anchor commit (memo), not one git call per anchor.
  const parents = jobs.length > 0 ? commitParents(repoRoot) : new Map<string, string[]>();
  const changeLog = fileChanges(repoRoot, [...new Set(jobs.map((j) => j.link.path))].sort());
  const sinceMemo = new Map<string, Set<string>>();
  const sinceOf = (anchor: string): Set<string> => {
    let since = sinceMemo.get(anchor);
    if (!since) { since = commitsSince(parents, anchor); sinceMemo.set(anchor, since); }
    return since;
  };
  const fileCountSince = (anchor: string, file: string): ChangeCount => {
    const since = sinceOf(anchor);
    const c: ChangeCount = { commits: 0, added: 0, deleted: 0 };
    for (const ch of changeLog) {
      if (ch.file !== file || !since.has(ch.commit)) continue;
      c.commits++;
      c.added += ch.added;
      c.deleted += ch.deleted;
    }
    return c;
  };
  let lineLogs = 0;

  const findings: PlanFinding[] = [];
  for (const { element, link, anchors, lines } of jobs) {
    // the newer anchor is the one with fewer commits after it (by the graph: commit times tie within a second)
    const anchor = anchors.reduce((a, b) => (sinceOf(b.commit).size < sinceOf(a.commit).size ? b : a));
    const fileCount = fileCountSince(anchor.commit, link.path);
    // a function's lines change at most as much as its file: the slower `log -L` runs only for a file past the threshold
    if (total(fileCount) < threshold) continue;
    let count = fileCount;
    if (lines) {
      lineLogs++;
      count = lineChangesSince(repoRoot, anchor.commit, link.path, lines);
      if (total(count) < threshold) continue;
    }
    const target = `${link.path}${link.name ? `#${link.name}` : link.lines ? `#L${link.lines.start}-L${link.lines.end}` : ''}`;
    const date = new Date(anchor.time * 1000).toISOString().slice(0, 10);
    findings.push({
      severity: 'info',
      rule: LINK_DRIFT_RULE,
      id: element.id,
      message: `${element.title} links ${target}: ${total(count)} lines changed (+${count.added} -${count.deleted}) in ${count.commits} ` +
        `${count.commits === 1 ? 'commit' : 'commits'} since the link was set (${anchor.commit.slice(0, 7)}, ${date}); ` +
        `check that the link and the description still fit (a description edit marks it reviewed)`,
    });
  }
  const ms = Date.now() - started;
  const logs = (jobs.length > 0 ? 2 : 0) + lineLogs;
  stop(`${jobs.length} links, ${blames.size} plan files blamed, ${logs} history reads, ${findings.length} drifted`);
  log(TAG, 'done', { checked: jobs.length, findings: findings.length, threshold, ms, logs, blames: blames.size });
  return { findings, checked: jobs.length, note: null, ms };
}
