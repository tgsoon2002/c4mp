import * as os from 'os';
import * as path from 'path';
import { readEnv } from '../../env';
import { userDir } from '../../util/userFiles';

// Phase 39 LP-4a (b1056): the pack cache, one folder per machine shared by every repo (PHASE_39_PLAN section 5):
// <cache>/<pack name>/<version>/ holds one unpacked pack, read-only after it is unpacked (LP-4b unpacks into a temp
// folder and renames). LP-4a only computes where it is: nothing in LP-4a downloads or unpacks a pack.

/** The cache folder's name inside the personal folder (src/util/userFiles.ts userDir, `~/.c4mp`). */
export const PACK_CACHE_DIR = 'packs';

/** The exact error when there is no cache folder: the personal folder is off and C4MP_PACK_CACHE is not set. */
export const PACK_CACHE_OFF =
  'no pack cache folder: C4MP_USER_DIR is off; set C4MP_PACK_CACHE=<folder> to keep language packs somewhere else';

/**
 * The pack cache folder: C4MP_PACK_CACHE=<folder> wins (resolved from the working folder), else
 * `<userDir>/packs` (`~/.c4mp/packs`, moved by C4MP_USER_DIR). Throws PACK_CACHE_OFF when C4MP_USER_DIR=off and
 * C4MP_PACK_CACHE is not set. Pure apart from userDir's look for a legacy folder: pass env/home in tests.
 */
export function packCacheDir(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const override = readEnv('PACK_CACHE', env);
  if (override) return path.resolve(override);
  const dir = userDir(env, home);
  if (dir === null) throw new Error(PACK_CACHE_OFF);
  return path.join(dir, PACK_CACHE_DIR);
}

/** The folder of one pack version in the cache: `<cache>/<name>/<version>` (a scoped name keeps its `@scope/`). */
export function packCachePath(cacheDir: string, name: string, version: string): string {
  return path.join(cacheDir, ...name.split('/'), version);
}
