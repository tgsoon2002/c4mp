import type { C4pmConfig, Plan, PlanElement } from '../types';
import { READERS, readResolved, resolveStoreReader } from '../schema/readers';
import type { ReaderRegistry } from '../schema/readers';
import { storeDescriptionOf } from '../schema/planStore';
import { matchRecords, recordsOfStore } from './matchRecords';
import type { RecordMatching } from './matchRecords';
import { fieldDiff } from './fieldDiff';
import type { FieldDiff } from './fieldDiff';
import { listStoreFiles, scanStoreHits } from '../schema/storeScan';
import type { StoreHit } from '../schema/storeScan';
import { fieldLocation } from '../schema/types';
import type { SchemaModel } from '../schema/types';
import { errorText } from '../util/text';
import type { StorageState, StoreState } from './storeFacts';

// STOR-2 (b334), S3 of the phase 23/24 plan: one walk over the plan's stores, the reader of each detected once, and the
// result the storage rules and the view share. A store that cannot be read is an entry with `error`, never a throw.

export type { FieldDiff, FieldDiffKind } from './fieldDiff';

// Web tier 1 (b1263): StoreState, StorageState and storeHasNoCode live in storeFacts.ts (no reader import) and are
// re-exported here, so the old import path keeps working.
export { storeHasNoCode } from './storeFacts';
export type { StoreState, StorageState } from './storeFacts';

export interface StorageStateInput {
  repoRoot: string;
  /** Repo files, as listStoreFiles gives them. */
  files: string[];
  registry?: ReaderRegistry;
}

const filesOf = (model: SchemaModel): string[] =>
  [...new Set(model.records.flatMap((r) => [
    r.file,
    ...(r.alsoIn ?? []).map((l) => l.file),
    ...r.fields.map((f) => fieldLocation(r, f).file),
  ]))].sort();

/**
 * Walk the plan's stores once: pick each store's reader (resolveStoreReader, once), read it, match its records, diff their
 * fields. An unresolvable store (unknown reader id, ambiguous technology with no `reader` key, live reader) becomes an
 * entry with `error` at the place it is detected. A failure while reading (a limit exceeded, an unreadable file) is also
 * the store's `error`, with the reader's own message. A reader error on the repo scan is kept as `hitsError` (hits then []).
 */
export function buildStorageState(plan: Plan, input: StorageStateInput): StorageState {
  const { repoRoot, files, registry = READERS } = input;
  const stores = plan.elements.filter((e) => e.kind === 'store').map((element): StoreState => {
    const empty = { element, model: null, files: [], matching: null, fieldDiffs: [] };
    const desc = storeDescriptionOf(element);
    const resolved = resolveStoreReader(repoRoot, files, desc, registry);
    if (resolved.kind === 'none') return { ...empty, reader: null, reason: resolved.reason };
    if (resolved.kind === 'error') return { ...empty, reader: null, error: resolved.reason, candidates: resolved.readers };
    let read;
    try {
      read = readResolved(repoRoot, files, desc, resolved);
    } catch (err) {
      return { ...empty, reader: resolved.reader.id, error: errorText(err), candidates: [resolved.reader.id] };
    }
    if (!read.model) return { ...empty, reader: read.reader, ...(read.reason !== undefined ? { reason: read.reason } : {}) };
    const model = read.model;
    const matching = matchRecords(recordsOfStore(plan, element), model);
    const fieldDiffs = matching.matched.flatMap((m) =>
      fieldDiff(m.code.name, plan.elements.filter((e) => e.kind === 'field' && e.parent === m.element.id), m.code.fields));
    return { element, reader: read.reader, model, files: filesOf(model), matching, fieldDiffs };
  });
  try {
    return { stores, hits: scanStoreHits(repoRoot, files, registry) };
  } catch (err) {
    return { stores, hits: [], hitsError: errorText(err) };
  }
}

/**
 * STOR-3 (S4): the one storage read. The store files of the config (listStoreFiles: its ignore, languages and tests),
 * then buildStorageState. collectFindings (the rules, the page) and `plan unplanned --view storage` read through it.
 */
export function readStorage(
  plan: Plan,
  repoRoot: string,
  config: Pick<C4pmConfig, 'ignore' | 'languages' | 'tests'>,
  registry?: ReaderRegistry,
): StorageState {
  return buildStorageState(plan, { repoRoot, files: listStoreFiles(repoRoot, config), registry });
}
