import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { findPlanFiles } from '../plan/files';
import type { C4pmConfig } from '../types';
import { inputFilter, inputRootFiles } from '../watch';
import { projectInputRoots } from './inputs';
import { sourceFiles } from './sourceFiles';

/**
 * Staleness fingerprint of everything a scan result (the Query layer's QueryContext) or a page build is built from:
 * scanned source files, plan (.c4) files, and the other input folders of projectInputRoots (b679: plan folder with its
 * wireframes and site.css, board.json, s-items, config files). Only stat data (mtimeMs, size) is read, never file contents.
 * Cost note: the directory walk dominates on a cold tree (UNVERIFIED size).
 */

/** What isStale and withFingerprint read: the repo and config the result was built from, and its fingerprint. */
export interface Fingerprinted {
  repoRoot: string;
  config: C4pmConfig;
  fingerprint: string;
  /** SCAN-4: the fingerprint without the .c4 plan files (Fingerprints.code); absent or '' = unknown, staleness says 'code'. */
  codeFingerprint?: string;
  /** STOR-4 (b336, A17): more file extensions the result reads (the storage readers' '.sql', ...), given by the caller. */
  extraExtensions?: string[];
}

function statLine(repoRoot: string, rel: string): string {
  try {
    const st = fs.statSync(path.resolve(repoRoot, rel));
    return `${rel}\t${st.mtimeMs}\t${st.size}`;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return `${rel}\tmissing`;
    throw err;
  }
}

/**
 * sha1 hex of `path\tmtimeMs\tsize` lines (a vanished file gives `path\tmissing`). `extraExtensions` (STOR-4, A17): files of
 * these extensions join the walk too (the caller names them; this component does not know the storage readers).
 */
export function computeFingerprint(repoRoot: string, config: C4pmConfig, extraExtensions: string[] = []): string {
  return computeFingerprints(repoRoot, config, extraExtensions).full;
}

/** SCAN-4: the fingerprint (`full`, computeFingerprint's) and `code`, the same walk without the plan (.c4) files. */
export interface Fingerprints {
  full: string;
  code: string;
}

/**
 * SCAN-4: computeFingerprint's walk once, two hashes: `full` (every input) and `code` (every input but the `.c4` plan
 * files). Equal `code` with a different `full` = only the plan changed, so a scan core (ScanSession) stays valid.
 */
export function computeFingerprints(repoRoot: string, config: C4pmConfig, extraExtensions: string[] = []): Fingerprints {
  const root = path.resolve(repoRoot);
  // b679 (SV3): the one list of input folders; the first is the repo (sources and .c4, as before)
  const [repo, ...others] = projectInputRoots(root, config, extraExtensions);
  const sources = sourceFiles(root, config, repo.extensions.filter(e => e !== '.c4'));
  const plans = findPlanFiles(root, config).files;
  // plan folder (.c4, wireframes, site.css), board, s-items and the two config files
  const filter = inputFilter(root, config);
  const inputs = others.flatMap(r => inputRootFiles(r, filter)).map(f => path.relative(root, f).split(path.sep).join('/'));

  const rels = [...new Set([...sources, ...plans, ...inputs])];
  const lines = rels.map(rel => statLine(root, rel));
  const code = lines.filter((_, i) => path.extname(rels[i]) !== '.c4');
  return { full: sha1(lines), code: sha1(code) };
}

function sha1(lines: string[]): string {
  return crypto.createHash('sha1').update(lines.join('\n')).digest('hex');
}

/**
 * SCAN-4: what changed since ctx was built: 'fresh' (nothing), 'plan' (only .c4 files; needs ctx.codeFingerprint) or
 * 'code' (anything else). `now` = the fingerprints just computed, so the caller can store them with the next context.
 */
export function staleness(ctx: Fingerprinted): { state: 'fresh' | 'plan' | 'code'; now: Fingerprints } {
  const now = computeFingerprints(ctx.repoRoot, ctx.config, ctx.extraExtensions);
  if (now.full === ctx.fingerprint) return { state: 'fresh', now };
  return { state: ctx.codeFingerprint && now.code === ctx.codeFingerprint ? 'plan' : 'code', now };
}

/** True when the tree changed since ctx was built. */
export function isStale(ctx: Fingerprinted): boolean {
  return computeFingerprint(ctx.repoRoot, ctx.config, ctx.extraExtensions) !== ctx.fingerprint;
}

/** ctx with its `fingerprint` and `codeFingerprint` filled (loadQueryContext leaves them ''); `now` = already computed. */
export function withFingerprint<T extends Fingerprinted>(ctx: T, now?: Fingerprints): T {
  const f = now ?? computeFingerprints(ctx.repoRoot, ctx.config, ctx.extraExtensions);
  return { ...ctx, fingerprint: f.full, codeFingerprint: f.code };
}
