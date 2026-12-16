import * as fs from 'fs';
import * as path from 'path';
import { writeAtomic } from '../../util/fsAtomic';

// Phase 39 LP-4a (b1056): the pack lock, `.c4mp/languages.lock.json` (committed with the project, PHASE_39_PLAN
// section 5). It pins, per language id, which pack gives that language and the exact bytes of its grammars, so every
// machine and CI loads the same pack. LP-4a reads it (the trust policy, trust.ts, checks loaded packs against it);
// `c4mp languages add` (LP-5) writes it through writePackLock. A path pack is locked by its path; an npm pack (LP-4b)
// adds the tarball integrity.
//
// File format (lockVersion 1), keys sorted by language id, grammar names sorted:
//   {
//     "lockVersion": 1,
//     "languages": {
//       "toy": {
//         "pack": "@c4mp/lang-toy",
//         "version": "0.1.0",
//         "source": "path:Project/test/fixtures/packs/toy",     // path:<folder relative to the anchor> | npm
//         "integrity": "sha512-...",                             // npm only (LP-4b): the tarball's SRI
//         "grammars": { "python": "<sha256 of grammars/python.wasm>" }
//       }
//     }
//   }

/** The lock file's name inside the project's internal folder (`.c4mp`). */
export const PACK_LOCK_FILE = 'languages.lock.json';

/** The lock format this c4mp reads and writes. */
export const PACK_LOCK_VERSION = 1;

/** One locked language: the pack that gives it, where from, and the sha256 of each grammar wasm. */
export interface LockedLanguage {
  /** The pack's name (its c4mp-pack.json `name`). */
  pack: string;
  /** The pack's exact version. */
  version: string;
  /** `path:<folder>` (relative to the anchor, `/` as separator) or `npm`. */
  source: string;
  /** npm only: the tarball's sha512 SRI (LP-4b). */
  integrity?: string;
  /** Grammar name -> sha256 (64 lowercase hex) of its wasm. */
  grammars: Record<string, string>;
}

export interface PackLock {
  lockVersion: number;
  /** Language id -> its locked pack. */
  languages: Record<string, LockedLanguage>;
}

/** The lock file of a project: `<internalDir>/languages.lock.json` (internalDir = the anchor's `.c4mp`). */
export function packLockFile(internalDir: string): string {
  return path.join(internalDir, PACK_LOCK_FILE);
}

const SHA256 = /^[0-9a-f]{64}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const show = (v: unknown): string => JSON.stringify(v) ?? String(v);

/** Every problem of a parsed lock file, each as `<file>: <key> ...`; empty when it is a valid lockVersion-1 lock. */
export function validatePackLock(raw: unknown, file: string): string[] {
  if (!isObject(raw)) return [`${file}: must be a JSON object, got ${show(raw)}`];
  const problems: string[] = [];
  const bad = (key: string, text: string): void => { problems.push(`${file}: ${key} ${text}`); };
  if (raw.lockVersion !== PACK_LOCK_VERSION) {
    bad('lockVersion', `must be ${PACK_LOCK_VERSION}, got ${show(raw.lockVersion)}${typeof raw.lockVersion === 'number' && raw.lockVersion > PACK_LOCK_VERSION ? ' (update c4mp)' : ''}`);
  }
  if (!isObject(raw.languages)) {
    bad('languages', `must be an object of language id -> locked pack, got ${show(raw.languages)}`);
    return problems;
  }
  for (const [id, entry] of Object.entries(raw.languages)) {
    const at = `languages.${id}`;
    if (!isObject(entry)) { bad(at, `must be an object { pack, version, source, grammars }, got ${show(entry)}`); continue; }
    for (const key of ['pack', 'version', 'source']) {
      if (typeof entry[key] !== 'string' || (entry[key] as string).trim() === '') bad(`${at}.${key}`, `must be a non-empty string, got ${show(entry[key])}`);
    }
    if (typeof entry.source === 'string' && entry.source !== 'npm' && !entry.source.startsWith('path:')) {
      bad(`${at}.source`, `must be "npm" or "path:<folder>", got ${show(entry.source)}`);
    }
    if (entry.integrity !== undefined && typeof entry.integrity !== 'string') bad(`${at}.integrity`, `must be a string, got ${show(entry.integrity)}`);
    if (!isObject(entry.grammars)) {
      bad(`${at}.grammars`, `must be an object of grammar name -> sha256, got ${show(entry.grammars)}`);
    } else {
      for (const [name, sha] of Object.entries(entry.grammars)) {
        if (typeof sha !== 'string' || !SHA256.test(sha)) bad(`${at}.grammars.${name}`, `must be 64 lowercase hex characters, got ${show(sha)}`);
      }
    }
  }
  return problems;
}

/**
 * The lock at `file`, or null when the file does not exist. A lock that cannot be read, is not JSON or is not a valid
 * lock throws, naming the file and every problem: a broken lock is never read as "no lock".
 */
export function readPackLock(file: string): PackLock | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`cannot read ${file}: ${(err as Error).message}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${file}: not valid JSON: ${(err as Error).message}`);
  }
  const problems = validatePackLock(raw, file);
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return raw as PackLock;
}

/** `value` with its keys sorted (one level). */
function sortedKeys<T>(value: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]]));
}

/** The lock as written: keys in a fixed order, languages sorted by id, grammars by name, one trailing newline. */
export function formatPackLock(lock: PackLock): string {
  const languages: Record<string, LockedLanguage> = {};
  for (const id of Object.keys(lock.languages).sort()) {
    const l = lock.languages[id];
    languages[id] = {
      pack: l.pack, version: l.version, source: l.source,
      ...(l.integrity !== undefined && { integrity: l.integrity }),
      grammars: sortedKeys(l.grammars),
    };
  }
  return JSON.stringify({ lockVersion: PACK_LOCK_VERSION, languages }, null, 2) + '\n';
}

/**
 * Writes the lock atomically (util/fsAtomic.ts writeAtomic: temp file + rename), sorted (formatPackLock). Refuses an
 * invalid lock (the problems as one error) before anything is written. The folder must exist (the project's `.c4mp`).
 */
export function writePackLock(file: string, lock: PackLock): void {
  const problems = validatePackLock(lock, file);
  if (problems.length > 0) throw new Error(problems.join('\n'));
  writeAtomic(file, formatPackLock(lock));
}
