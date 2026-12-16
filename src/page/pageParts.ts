import type { ViewModel, ViewNode } from '../types';
import type { SimTargetHit } from '../sim/resolve';
import type { SimRefKeys } from '../view/simModel';
import { UID_KEY } from '../util/uid';
import { buildKindWords } from '../view/kindWords';
import { wireframeRules } from '../c4/wireframeHtml';
import { TOOL_VERSION } from '../constants';

// Web tier 1 (A1, b1262): the pure parts the two page builders share: html.ts (with the scan) and planPage.ts (plan texts
// only, runs in a browser). Nothing here may import the scan, the pipeline or html.ts.

/**
 * SV4 (b791): the one page data object, `window.C4PM_DATA` of the static page and `data` of `api/boot` (c4pm serve).
 * b142: the kind words ride along (C4PM_DATA.kindWords); W10 (b306): so does the wireframe rule table (C4PM_DATA.wireframeRules, C2);
 * P33: and the build that made the page (C4PM_DATA.toolVersion, e.g. c4pm@0.8.2; the settings popup shows it).
 */
export function pageData(model: ViewModel): object {
  return { ...model, kindWords: buildKindWords(), wireframeRules: wireframeRules(), toolVersion: TOOL_VERSION };
}

/**
 * P14-T5c: make the header sentence agree with the container chip. The snapshot counts SCANNED
 * containers; the chip counts rendered container nodes (plan-only containers add, merged ones don't).
 * Replaces the first "<n> container(s)" in model.summary with the rendered count; other numbers stay.
 */
export function withRenderedContainerCount(model: ViewModel): ViewModel {
  let n = 0;
  (function walk(node: ViewNode): void {
    if (node.kind === 'container') n++;
    for (const c of node.children ?? []) walk(c);
  })(model.root);
  const summary = model.summary.replace(/\b\d+ containers?\b/, `${n} ${n === 1 ? 'container' : 'containers'}`);
  return summary === model.summary ? model : { ...model, summary };
}

/**
 * UI2 (b752), B1 rule 1 (Document/Roadmap/Phase25/UI_TASKS.md): what the page looks up for a resolved s-item ref. A plan
 * hit: its uid, then its code key (`file#name`, the scanned node) and its fqn (a ghost node's id, or a node's planId); a
 * code hit: its `file#name` key only; missing: null.
 */
export function keysOfHit(hit: SimTargetHit): SimRefKeys | null {
  if (hit.kind === 'plan') {
    return { uid: hit.el.metadata[UID_KEY] ?? null, ids: [...(hit.code ? [hit.code] : []), hit.el.id] };
  }
  if (hit.kind === 'code') return { uid: null, ids: [hit.key] };
  return null;
}
