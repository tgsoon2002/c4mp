/**
 * b332 (SUG-2): the service behind `c4mp plan suggest`: load the plan once, resolve the element, one scan (the plan
 * state's session, with the disk parse cache), the SUG-1 scorer (src/c4/suggestLinks.ts), candidates below minScore
 * dropped, and the `plan apply` ops file of the best ones. Read-only. The CLI (src/cli/suggestCmd.ts) only prints.
 */
import type { C4pmConfig } from '../types';
import type { ScanSession } from '../scan/session';
import { loadPlanState, resolveTarget } from './planState';
import type { CmdError } from './planState';
import { suggestLinks, suggestionOps } from '../c4/suggestLinks';
import type { LinkOpsFile, LinkSuggestion } from '../c4/suggestLinks';

export type { LinkCandidate, LinkOpsFile, LinkSuggestion } from '../c4/suggestLinks';

/** Candidates per element when the caller gives no `top` (`plan suggest --top`, MCP `plan_suggest_links` `top`). */
export const DEFAULT_SUGGEST_TOP = 3;

/** What one suggest run found: the suggestions (candidates at or above minScore) and the ops file of their best ones. */
export interface SuggestResult { minScore: number; suggestions: LinkSuggestion[]; ops: LinkOpsFile }

/**
 * Link suggestions for the unlinked elements of the plan, or for `element` alone (any kind, linked or not), `top`
 * candidates each at or above `minScore`. Null = the repo has no plan; a CmdError = the element is unknown or ambiguous.
 * `session` (b1170): a scan session to take the code from instead of scanning (MCP `plan_suggest_links`: the server's
 * QueryContext session, see loadPlanState).
 */
export function planSuggestService(
  repoRoot: string,
  cli: Partial<C4pmConfig>,
  opts: { element?: string; top: number; minScore: number; session?: ScanSession },
): SuggestResult | null | CmdError {
  const state = loadPlanState(repoRoot, cli, opts.session ? { session: opts.session } : {});
  if (!state) return null;
  let targets: string[] | undefined;
  if (opts.element !== undefined) {
    const r = resolveTarget(state, opts.element, { codeToo: true });
    if (!r.ok) return r.error;
    targets = [r.el.id];
  }
  const core = state.session.core();
  const raw = suggestLinks(state.plan, { files: core.files, outlines: core.outlines, fileEdges: core.fileEdges },
    { limit: opts.top, ...(targets ? { targets } : {}) });
  const suggestions = raw.map((s) => ({ ...s, candidates: s.candidates.filter((c) => c.score >= opts.minScore) }));
  return { minScore: opts.minScore, suggestions, ops: suggestionOps(suggestions, { minScore: opts.minScore }) };
}
