import * as fs from 'fs';
import * as path from 'path';
import { buildViewModel } from '../view/model';
import type { ViewModel } from '../types';
import type { QueryContext } from './context';
import { closestItems, lookupElement } from '../util/lookup';
import type { LookupItem, LookupTier } from '../util/lookup';
import { collectItems } from './showElement';

/** One element a query can name: id/uid/title/level of a system, container or component node. */
export interface ElementMatch {
  id: string;
  uid?: string;
  title: string;
  level: string;
}

export interface ElementResolution {
  matches: ElementMatch[];
  tier: LookupTier | null;
}

const models = new WeakMap<QueryContext, ViewModel>();
/** planIdOf's lookup per context: scanned component id -> plan fqn. */
const planIds = new WeakMap<QueryContext, ReadonlyMap<string, string>>();

/**
 * The view model of ctx (pure: no layout, no render, no disk write), built once per context.
 * The summary line is '' because only `ViewModel.summary` uses it (proved in test/query-elements.test.ts).
 */
export function getModel(ctx: QueryContext): ViewModel {
  let model = models.get(ctx);
  if (!model) {
    model = buildViewModel(ctx.snapshot, '', ctx.plan ?? undefined);
    models.set(ctx, model);
  }
  return model;
}

/**
 * b1281: the fqn of the plan component that the scanned component `componentId` stands for in folder mode (ViewNode.planId,
 * the map's own match), so an owner id names a plan element. No plan component behind it, or claim mode: the id unchanged.
 */
export function planIdOf(ctx: QueryContext, componentId: string): string {
  if (ctx.claimMode || !ctx.plan) return componentId;
  let ids = planIds.get(ctx);
  if (!ids) {
    ids = new Map(collectItems(getModel(ctx).root).flatMap(({ node }) => (node.planId !== undefined ? [[node.id, node.planId] as const] : [])));
    planIds.set(ctx, ids);
  }
  return ids.get(componentId) ?? componentId;
}

function lookupItems(ctx: QueryContext): LookupItem[] {
  return collectItems(getModel(ctx).root).map((c) => c.item);
}

function toMatch(item: LookupItem): ElementMatch {
  return { id: item.id, ...(item.uid !== undefined ? { uid: item.uid } : {}), title: item.title, level: item.level };
}

/** Find elements by uid, id, fqn, local id or title (precedence is `lookupElement`'s). */
export function resolveElementId(ctx: QueryContext, input: string): ElementResolution {
  const result = lookupElement(input, lookupItems(ctx));
  return { matches: result.matches.map(toMatch), tier: result.tier };
}

/** b902b: the elements that own the folder `input` (repo-relative, an existing directory): the claim of exactly that folder, else the most specific claim of a parent folder. */
export function resolveFolderOwners(ctx: QueryContext, input: string): ElementMatch[] {
  const rel = input.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (rel === '' || !ctx.claimMode) return [];
  const abs = path.resolve(ctx.repoRoot, rel);
  if (path.relative(ctx.repoRoot, abs).startsWith('..')) return [];
  if (!fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory()) return [];
  const dir = `${rel}/`;
  const folders = ctx.claims.filter((c) => c.kind === 'folder' && dir.startsWith(c.path));
  const longest = Math.max(0, ...folders.map((c) => c.path.length));
  const ids = new Set(folders.filter((c) => c.path.length === longest).map((c) => c.elementId));
  const matches = new Map<string, ElementMatch>();
  for (const { item } of collectItems(getModel(ctx).root)) {
    const owner = ids.has(item.id) ? item.id : item.fqn !== undefined && ids.has(item.fqn) ? item.fqn : null;
    if (owner !== null && !matches.has(item.id)) matches.set(item.id, toMatch(item));
  }
  return [...matches.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** Suggestions for an input that matched nothing (`closestItems`). */
export function closestIds(ctx: QueryContext, input: string, n = 5): ElementMatch[] {
  return closestItems(input, lookupItems(ctx), n).map(toMatch);
}
