import * as crypto from 'crypto';
import * as path from 'path';
import { DEFAULT_CONFIG } from '../config';
import { CollectCalls, ScanCore, scanCore, snapshotFromCore } from '../pipeline';
import { C4pmConfig, Plan, Snapshot } from '../types';

export interface ScanSessionOptions {
  collectCalls?: CollectCalls;   // true = every file, 'tests' = role-test files only (Phase 26)
  parseCacheDir?: string | null; // SCAN-3: disk parse cache folder (repoCacheDir); null or absent = memory only
}

/**
 * One scan of a repo, shared by everything a command does. The plan independent work (core) runs once;
 * snapshots per plan are memoised. The session is an explicit object, not global state. It never
 * invalidates itself: open a new one when files may have changed (scan/historyRun.ts must not reuse one).
 * SCAN-4: the MCP server keeps one in its QueryContext and drops it when the code fingerprint (fingerprint.ts
 * computeFingerprints) changes; a .c4-only change keeps it (the snapshot is per plan text hash).
 */
export interface ScanSession {
  /** The calls the core keeps (openScanSession's collectCalls; false = none). */
  readonly collectCalls: CollectCalls;
  core(): ScanCore;
  /**
   * The snapshot of `plan` (memo per plan text hash and calls). SCAN-4: `calls` asks for fewer calls than the session
   * keeps (a command that scans with 'tests' or none, such as check), so the snapshot equals that command's own scan;
   * default = the session's. More calls than the session keeps throws.
   */
  snapshotFor(plan?: Plan, opts?: { calls?: CollectCalls }): Snapshot;
  // TODO(STOR-2): storage(plan: Plan): StorageState
}

/** SCAN-4: the most snapshots one session keeps (oldest dropped first); a long MCP session sees many plan versions. */
const MAX_SNAPSHOTS = 8;

/** Memo key: hash of the plan's content; no plan is its own key. */
export function planKey(plan?: Plan): string {
  return plan ? crypto.createHash('sha1').update(JSON.stringify(plan)).digest('hex') : 'none';
}

export function openScanSession(repoRoot: string, config: Partial<C4pmConfig> = {}, opts: ScanSessionOptions = {}): ScanSession {
  const root = path.resolve(repoRoot);
  const full: C4pmConfig = { ...DEFAULT_CONFIG, ...config };
  const level: CollectCalls = opts.collectCalls ?? false;
  let cached: ScanCore | undefined;
  const snapshots = new Map<string, Snapshot>();

  const core = (): ScanCore => (cached ??= scanCore(root, full, {
    collectCalls: opts.collectCalls,
    ...(opts.parseCacheDir ? { parseCacheDir: opts.parseCacheDir } : {}),
  }));

  return {
    collectCalls: level,
    core,
    snapshotFor(plan?: Plan, o: { calls?: CollectCalls } = {}): Snapshot {
      const calls = o.calls ?? level;
      const key = `${planKey(plan)}\0${String(calls)}`;
      let snap = snapshots.get(key);
      if (!snap) {
        snap = snapshotFromCore(coreWithCalls(core(), level, calls), plan);
        snapshots.set(key, snap);
        // SCAN-4: a long-lived session (MCP) sees many plan versions; keep the newest few
        if (snapshots.size > MAX_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value as string);
      }
      return snap;
    },
  };
}

const CALL_RANK: Record<string, number> = { false: 0, tests: 1, true: 2 };

/**
 * SCAN-4: `core` (scanned with calls `has`) as a scan with calls `wanted` returns it: 'tests' keeps the calls of the
 * role-test files, false drops calls and scopes (scanCore keeps scopes only with calls). Exact, because a file's calls
 * and scope never depend on the other files' calls. Throws when `wanted` asks for more than `has`.
 */
export function coreWithCalls(core: ScanCore, has: CollectCalls, wanted: CollectCalls): ScanCore {
  if (wanted === has) return core;
  if (CALL_RANK[String(wanted)] > CALL_RANK[String(has)]) {
    throw new Error(`scan session keeps calls ${String(has)}, asked for ${String(wanted)}`);
  }
  if (wanted === false) return { ...core, calls: undefined, scopes: undefined };
  const tests = new Set(core.testFiles);
  return { ...core, calls: (core.calls ?? []).filter((c) => tests.has(c.file)) };
}
