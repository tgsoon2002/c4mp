import type { PlanElement } from '../types';
import type { RecordMatching } from './matchRecords';
import type { FieldDiff } from './fieldDiff';
import type { StoreHit } from '../schema/storeScan';
import type { SchemaModel } from '../schema/types';

// Web tier 1 (b1263, A2): the storage facts a view reads, without the schema readers. storageState.ts builds them
// (it loads every reader) and re-exports these names; the page code imports from here so the readers stay out of the bundle.
// Only type imports above: this file loads nothing.

/** One plan store and what its reader finds. */
export interface StoreState {
  element: PlanElement;
  /** Id of the reader used; null when none fits or none could be chosen. */
  reader: string | null;
  /** null when no reader fits, it found no files, or `error` is set. */
  model: SchemaModel | null;
  /** Why the store could not be read (unknown reader, ambiguous technology, live reader, a limit, a reader failure). Reported by the caller. */
  error?: string;
  /** STOR-3: why the store has no code files (no reader fits its technology, or the reader found none). Absent when read or `error`. */
  reason?: string;
  /** Reader ids involved in `error`: all that matched when the technology is ambiguous. Absent when no error. */
  candidates?: string[];
  /**
   * Repo-relative files that hold the store's records (including `alsoIn` locations) or their fields (fieldLocation: a
   * later SQL migration that only ALTERs a table counts, b614); sorted, unique. Empty without a model.
   */
  files: string[];
  /** The plan's records under the store against the model; null without a model. */
  matching: RecordMatching | null;
  /** Field differences of every matched record, in matching order. Empty without a model. */
  fieldDiffs: FieldDiff[];
}

/**
 * b611: the store was read without error and has no code (no reader fits, or the reader found no files). The one test for
 * "no code": checkStorage's missing-store and the storage view's planOnly store both use it. A store with `error` is not it.
 */
export const storeHasNoCode = (s: StoreState): boolean => s.error === undefined && s.model === null;

export interface StorageState {
  /** Plan stores, in plan order. */
  stores: StoreState[];
  /** What every static reader finds in the repo (for stores the plan lacks). [] when the scan failed (`hitsError`). */
  hits: StoreHit[];
  /** STOR-3 (S10): the message of a reader failure during the repo scan; reported as store-unreadable, never dropped. */
  hitsError?: string;
}
