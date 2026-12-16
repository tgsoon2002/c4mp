import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import { readEnv } from '../env';
import { gitBin } from './gitBin';
import { ME_FILE, readUserJson, userFile, writeUserJson } from './userFiles';

/**
 * Phase 17 N2: the `me` setting, who "you" is for the board filter and the side bar. Personal (~/.c4mp/me.json), never in
 * the repo. Order: env C4MP_ME, the file, `git config user.name`, none.
 */

export type MeSource = 'env' | 'file' | 'git' | 'none';
export type MeResult = { me: string | null; source: MeSource };

const MAX_ME = 64;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** The git user name for a folder, or null when git is missing or has no user.name. */
export function gitUserName(cwd?: string): string | null {
  try {
    const res = spawnSync(gitBin(), ['config', 'user.name'], { cwd, encoding: 'utf8', timeout: 10_000 });
    if (res.error || res.status !== 0) return null;
    const name = String(res.stdout).trim();
    return name === '' ? null : name;
  } catch {
    return null;
  }
}

/** Who is "me": env C4MP_ME, then me.json, then the git name, else none. Pure: pass env/home/gitName in tests. */
export function resolveMe(opts: { env?: NodeJS.ProcessEnv; home?: string; gitName?: () => string | null } = {}): MeResult {
  const env = opts.env ?? process.env;
  const fromEnv = readEnv('ME', env)?.trim();
  if (fromEnv) return { me: fromEnv, source: 'env' };
  const stored = readUserJson(userFile(ME_FILE, env, opts.home ?? os.homedir())).me;
  if (typeof stored === 'string' && stored.trim() !== '') return { me: stored, source: 'file' };
  const git = (opts.gitName ?? (() => gitUserName()))();
  if (git) return { me: git, source: 'git' };
  return { me: null, source: 'none' };
}

/** Save the name to ~/.c4mp/me.json (0600). Throws a plain message when the name is bad or personal files are off. */
export function saveMe(name: string, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): void {
  if (name.length < 1 || name.length > MAX_ME || CONTROL.test(name)) {
    throw new Error(`me must be 1 to ${MAX_ME} characters, no control characters`);
  }
  const file = userFile(ME_FILE, env, home);
  if (file === null) throw new Error('personal files are turned off (C4MP_USER_DIR=off); me cannot be saved');
  writeUserJson(file, { me: name });
}

/** Remove the saved name (nothing to do when there is none). */
export function clearMe(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): void {
  const file = userFile(ME_FILE, env, home);
  if (file === null) throw new Error('personal files are turned off (C4MP_USER_DIR=off); me cannot be changed');
  fs.rmSync(file, { force: true });
}
