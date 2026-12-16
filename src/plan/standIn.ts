import type { Plan, PlanElement, PlanLink } from '../types';
import { localId, c4ElementId } from '../names';
import { containerOf, planById } from './layers';
import { isMapActor } from './kinds';
import { log } from '../log';

/** P14-T44c-a: a repo-relative path without a trailing '/' and without a leading './'. */
function normalisePath(p: string): string {
  return p.replace(/\/$/, '').replace(/^\.\//, '');
}

/** P14-T44c-a: the folder a plan link points at. A folder link (trailing '/') is the folder; a file link is its dirname. */
function linkFolder(link: PlanLink): string {
  const p = normalisePath(link.path);
  if (link.path.endsWith('/')) return p;
  const slash = p.lastIndexOf('/');
  return slash < 0 ? '.' : p.slice(0, slash);
}

/**
 * Phase 28 (LK-C): the fqn of the container a component belongs to, seeing through layers (Q-1). A null from
 * containerOf for an element with a parent means the chain through a layer broke: the direct parent is passed
 * explicitly and logged, never a default container. Shared by the snapshot builder and stand-in matching.
 */
export function containerFqnOf(plan: Plan, el: PlanElement): string | null {
  const container = containerOf(plan, el);
  if (container === null && el.parent !== null) log('layers', 'containerOf: broken layer chain, using the direct parent', { id: el.id, parent: el.parent });
  return container ?? el.parent;
}

/**
 * P14-T44c-a: the id of the scanned component that a plan component with no exact-fqn node already stands
 * for, or null. (a) Exact path: one of its links points at the scanned component's folder (not 'inside'; the repo-root
 * component, path '', is the folder '.', b1174).
 * (b) Only for a component with zero links whose container (layers skipped) is a scanned container: localId(fqn) equals
 * c4ElementId(folder id) of a scanned component under that container (`_root` -> root_files, b738 `model` -> model_). Each scanned
 * component stands for at most one plan component (standsFor).
 */
function scannedStandIn(
  el: PlanElement,
  scannedParentId: string | null,
  components: { id: string; path: string }[],
  taken: Set<string>,
  standsFor: Set<string>,
): string | null {
  const free = components.filter((c) => taken.has(c.id) && !standsFor.has(c.id));
  if (el.links.length > 0) {
    const folders = new Set(el.links.map(linkFolder));
    // b1174: the repo-root component (path '') is the folder '.' that a link to a root file names
    const hit = free.find((c) => folders.has(normalisePath(c.path) || '.'));
    return hit ? hit.id : null;
  }
  if (scannedParentId === null) return null;
  const prefix = scannedParentId + '/';
  const hit = free.find((c) => c.id.startsWith(prefix) && c4ElementId(c.id.slice(prefix.length)) === localId(el.id));
  return hit ? hit.id : null;
}

/**
 * Folder mode: which plan components stand for a scanned component and which match nothing. A component
 * whose fqn is already in `taken` has an exact node and is in neither list. `scannedParentId(fqn)` gives the
 * scanned container id that a plan container fqn stands for (or null). Shared by the view model (which draws
 * the unmatched ones as plan-only nodes) and the check (which warns about them), so the two never disagree.
 * Returns `standIns` (scanned component id -> plan component) and `unmatched` (plan order).
 */
export function matchPlanComponents(
  plan: Plan,
  components: { id: string; path: string }[],
  taken: Set<string>,
  scannedParentId: (containerFqn: string | null) => string | null,
): { standIns: Map<string, PlanElement>; unmatched: PlanElement[] } {
  const standIns = new Map<string, PlanElement>();
  const unmatched: PlanElement[] = [];
  const standsFor = new Set<string>();
  for (const el of plan.elements) {
    if (el.kind !== 'component' || taken.has(el.id)) continue;
    const stand = scannedStandIn(el, scannedParentId(containerFqnOf(plan, el)), components, taken, standsFor);
    if (stand) {
      standsFor.add(stand);
      standIns.set(stand, el);
    } else unmatched.push(el);
  }
  return { standIns, unmatched };
}

/**
 * b837: true when the plan element is outside our system at C1: an actor (person, external: isMapActor) or a plan system
 * that is not ours. `ownSystem` = the fqn of the plan system our snapshot maps to; null = not known (none maps, or no view),
 * then no system is outside (the behaviour before b837). The one rule for "outside" on the plan side: "not ours" for
 * endpoints and stand-ins (exact id, no stand-in for our code). p42 (b1230, K Q1): for the layout a plan system that is
 * not ours is an OWN system beside ours (arrangeOutside holderSystems), not an outside item; this rule is unchanged.
 */
export function isOutsideElement(el: PlanElement, ownSystem: string | null = null): boolean {
  return isMapActor(el.kind) || (ownSystem !== null && el.kind === 'system' && el.id !== ownSystem);
}

/**
 * b328 EXT-2a: the fqn of the actor (an `external`: KIND_TABLE container parents) that holds the plan container `fqn`,
 * else null. Such a container is someone else's: it never stands for a scanned container (no id or localId match) and
 * the map draws it inside its actor. Shared by the snapshot builder and the view model.
 * b837: with `ownSystem` (the view model), a plan system that is not ours holds its containers the same way
 * (isOutsideElement); null (the snapshot builder) keeps the actors only.
 */
export function actorHolding(plan: Plan, fqn: string | null, ownSystem: string | null = null): string | null {
  if (fqn === null) return null;
  const byId = planById(plan);
  const el = byId.get(fqn);
  const parent = el && el.kind === 'container' && el.parent !== null ? byId.get(el.parent) : undefined;
  return parent && isOutsideElement(parent, ownSystem) ? parent.id : null;
}

/** The name steps of scannedContainerFor: the same id, else the same localId, else the one id whose c4ElementId is the localId. */
function nameMatchedContainer(fqn: string, ids: string[], logAmbiguous: boolean): string | null {
  const lid = localId(fqn);
  const same = ids.find((id) => id === fqn) ?? ids.find((id) => id === lid);
  if (same !== undefined) return same;
  const generated = ids.filter((id) => c4ElementId(id) === lid);
  if (generated.length > 1 && logAmbiguous) log('standIn', 'container match ambiguous after c4Id; not matched', { fqn, ids: generated });
  return generated.length === 1 ? generated[0] : null;
}

/**
 * b1194: the link step of the one container rule, worked out once for the whole plan: plan container fqn -> the scanned
 * container id its folder link(s) point at, for a plan container whose name matches no scanned container ('tauri (core
 * crate)' links crates/tauri/, the scan calls it 'Tauri'). A folder link (trailing '/') equal to a scanned container's
 * root folder (trailing '/' and './' dropped; the repo root is '.') matches it; file links do not. A scanned container
 * that a plan container already matches by name is not offered. Ambiguous = no match (logged, as b1174): a link set that
 * hits two scanned containers, or two plan containers that hit the same one. A container an actor (or, with `ownSystem`,
 * another plan system) holds is never matched (actorHolding). Folder mode, check and the uid/subregion lookup pass the
 * result to scannedContainerFor and mapNodeToElement, so they cannot disagree. Claim mode passes none: there b933
 * (view/model.ts planContainerOfFound) already draws a scanned container once, inside the plan container that links its
 * folder, under the plan id (saved layouts and uids keyed by that id keep working).
 */
export function containerLinkMatches(
  plan: Plan,
  scanned: readonly { id: string; path: string }[],
  ownSystem: string | null = null,
): Map<string, string> {
  const ids = scanned.map((c) => c.id);
  const containers = plan.elements.filter((el) => el.kind === 'container' && actorHolding(plan, el.id, ownSystem) === null);
  const nameTaken = new Set<string>();
  const unnamed: PlanElement[] = [];
  for (const el of containers) {
    const hit = nameMatchedContainer(el.id, ids, false);
    if (hit !== null) nameTaken.add(hit);
    else unnamed.push(el);
  }
  const folderOf = (p: string): string => normalisePath(p) || '.';
  const byScanned = new Map<string, string[]>();   // scanned id -> plan fqns whose folder link hits it
  for (const el of unnamed) {
    const folders = new Set(el.links.filter((l) => l.path.endsWith('/') || l.path === '').map((l) => folderOf(l.path)));
    if (folders.size === 0) continue;
    const hits = scanned.filter((c) => !nameTaken.has(c.id) && folders.has(folderOf(c.path)));
    if (hits.length > 1) {
      log('standIn', 'container link match ambiguous: links hit several scanned containers; not matched', { fqn: el.id, ids: hits.map((c) => c.id) });
      continue;
    }
    if (hits.length === 1) byScanned.set(hits[0].id, [...(byScanned.get(hits[0].id) ?? []), el.id]);
  }
  const out = new Map<string, string>();
  for (const [id, fqns] of byScanned) {
    if (fqns.length > 1) log('standIn', 'container link match ambiguous: several plan containers link one folder; not matched', { id, fqns });
    else {
      out.set(fqns[0], id);
      log('standIn', 'container matched by link', { fqn: fqns[0], id });
    }
  }
  return out;
}

/**
 * b1206: scannedContainerFor over ids looked up instead of scanned: a count per id and the ids by c4ElementId (in the order they
 * were added; delete drops one, as Map.delete drops a key, so a list keeps the order of a Map's keys). find(fqn, byLink)
 * answers exactly what scannedContainerFor(fqn, ids, byLink) answers over the same ids (same order, same log), without
 * one scan and one c4Id per id per call. Claim mode (view/model.ts buildClaimModeContainers) keeps it in step with its
 * slots while it adds and removes them; a scan per plan container there was quadratic (44 s at a 130k-element plan).
 */
export class ScannedContainerIndex {
  private readonly count = new Map<string, number>();
  private readonly byC4 = new Map<string, string[]>();

  constructor(ids: Iterable<string> = []) {
    for (const id of ids) this.add(id);
  }

  add(id: string): void {
    this.count.set(id, (this.count.get(id) ?? 0) + 1);
    const key = c4ElementId(id);
    const list = this.byC4.get(key);
    if (list) list.push(id);
    else this.byC4.set(key, [id]);
  }

  delete(id: string): void {
    const n = this.count.get(id);
    if (n === undefined) return;
    if (n > 1) this.count.set(id, n - 1);
    else this.count.delete(id);
    const list = this.byC4.get(c4ElementId(id));
    if (list) list.splice(list.indexOf(id), 1);
  }

  has(id: string): boolean {
    return this.count.has(id);
  }

  /** nameMatchedContainer: the same id, else the same localId, else the one id whose c4ElementId is the localId. */
  named(fqn: string, logAmbiguous: boolean): string | null {
    const lid = localId(fqn);
    if (this.count.has(fqn)) return fqn;
    if (this.count.has(lid)) return lid;
    const generated = this.byC4.get(lid) ?? [];
    if (generated.length > 1 && logAmbiguous) log('standIn', 'container match ambiguous after c4Id; not matched', { fqn, ids: generated });
    return generated.length === 1 ? generated[0] : null;
  }

  /** scannedContainerFor(fqn, these ids, byLink). */
  find(fqn: string, byLink?: ReadonlyMap<string, string>): string | null {
    const named = this.named(fqn, true);
    if (named !== null) return named;
    const linked = byLink?.get(fqn);   // b1194: the folder link step (containerLinkMatches)
    return linked !== undefined && this.has(linked) ? linked : null;
  }
}

/**
 * The one rule for which scanned container a plan container fqn stands for (folder mode, claim mode, check, layout
 * mapping): the same id, else the same localId, else (b1174) the one scanned id whose c4ElementId is the localId, the id
 * `plan generate` writes for it ('helix-core' -> 'helix_core', '_root' -> 'root_files', b738 'views' -> 'views_'). Several such ids: none (logged).
 * Else (b1194) the scanned container its folder link points at: `byLink` from containerLinkMatches (omitted = no link step).
 */
export function scannedContainerFor(fqn: string, scannedIds: Iterable<string>, byLink?: ReadonlyMap<string, string>): string | null {
  const ids = [...scannedIds];
  const named = nameMatchedContainer(fqn, ids, true);
  if (named !== null) return named;
  const linked = byLink?.get(fqn);   // b1194: the folder link step (containerLinkMatches)
  return linked !== undefined && ids.includes(linked) ? linked : null;
}

/**
 * b1206: the name steps of scannedContainerFor read the other way, for mapNodeToElement: the plan containers `e` (plan
 * order) with scannedContainerFor(e.id, [scannedId]) !== null, i.e. e.id is the scanned id, or localId(e.id) is the id
 * or its c4ElementId. From lookups (`byId`: elements by fqn; `containersByLocalId`: containers by localId; lists in plan order)
 * instead of one call per container. `containers` (every plan container, plan order) only orders a result that comes
 * from more than one lookup.
 */
export function planContainersNamedBy(
  scannedId: string,
  byId: ReadonlyMap<string, readonly PlanElement[]>,
  containersByLocalId: ReadonlyMap<string, readonly PlanElement[]>,
  containers: readonly PlanElement[],
): PlanElement[] {
  const generated = c4ElementId(scannedId);
  const lists = [
    (byId.get(scannedId) ?? []).filter((e) => e.kind === 'container'),
    containersByLocalId.get(scannedId) ?? [],
    generated === scannedId ? [] : containersByLocalId.get(generated) ?? [],
  ].filter((l) => l.length > 0);
  if (lists.length === 0) return [];
  if (lists.length === 1) return [...lists[0]];
  const hit = new Set(lists.flat());
  return containers.filter((e) => hit.has(e));
}
