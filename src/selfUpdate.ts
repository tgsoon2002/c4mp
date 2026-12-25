/**
 * b1320: `c4mp update` and the new-version line of `c4mp --version`. Logic only: every effect (network, clock, files,
 * terminal, child process) comes in through UpdateEnv, so tests fake it all. The real UpdateEnv: src/cli/updateCmd.ts.
 * Privacy: the only request is one anonymous GET (User-Agent c4mp/<version>); nothing about the user is sent.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import pkg from '../package.json';
import { readEnv } from './env';
import { isCompiledBinary } from './selfInstall';
import { readUserJson, writeUserJson } from './util/userFiles';

/** The public releases repo (scripts/names.sh C4MP_RELEASES_REPO is the same value; test/install-script.test.ts proves it). */
export const RELEASES_REPO = 'tgsoon2002/c4mp-releases';
export const UPDATE_CACHE_FILE = 'update-check.json';
const DEFAULT_API = `https://api.github.com/repos/${RELEASES_REPO}/releases/latest`;
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 2000;

export interface LatestRelease {
  version: string;
  notes: string;
}

export interface UpdateCache {
  /** ISO time of the last answer from GitHub. */
  checkedAt: string;
  latest: string;
}

export interface UpdateEnv {
  version: string;
  env: Record<string, string | undefined>;
  argv: string[];
  stdoutIsTTY: boolean;
  stdinIsTTY: boolean;
  execPath: string;
  scriptPath?: string;
  platform: NodeJS.Platform;
  arch: string;
  fetch: typeof fetch;
  now(): number;
  /** The update-check.json path; null when the personal folder is off (C4MP_USER_DIR=off). */
  cacheFile: string | null;
  settings: Record<string, unknown>;
  ask(q: string): Promise<boolean>;
  run(cmd: string, args: string[], timeoutMs?: number): { status: number | null; stdout: string };
  tmpDir(): string;
  out(l: string): void;
  err(l: string): void;
}

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** Compare two versions (leading v allowed): <0, 0, >0. A pre-release is below its release. Not a version: 0. */
export function compareVersions(a: string, b: string): number {
  const ma = VERSION_RE.exec(a.trim());
  const mb = VERSION_RE.exec(b.trim());
  if (!ma || !mb) return 0;
  for (let i = 1; i <= 3; i++) {
    const d = Number(ma[i]) - Number(mb[i]);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  const pa = ma[4];
  const pb = mb[4];
  if (pa === pb) return 0;
  if (pa === undefined) return 1;
  if (pb === undefined) return -1;
  return pa < pb ? -1 : 1;
}

/** The latest-release JSON from GitHub: tag_name "v0.14.0" -> version "0.14.0", body -> notes. Null when it has no usable tag. */
export function parseLatestRelease(json: unknown): LatestRelease | null {
  if (json === null || typeof json !== 'object') return null;
  const o = json as Record<string, unknown>;
  if (typeof o.tag_name !== 'string') return null;
  const version = o.tag_name.replace(/^v/, '');
  if (!VERSION_RE.test(version)) return null;
  return { version, notes: typeof o.body === 'string' ? o.body : '' };
}

/** One anonymous GET of the latest release (C4MP_UPDATE_API replaces the URL: test hook). Offline, timeout, non-200, bad JSON: null. */
export async function fetchLatestRelease(e: UpdateEnv, timeoutMs: number = CHECK_TIMEOUT_MS): Promise<LatestRelease | null> {
  const url = readEnv('UPDATE_API', e.env) ?? DEFAULT_API;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await e.fetch(url, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `c4mp/${e.version}` },
      signal: ctl.signal,
    });
    if (!res.ok) return null;
    return parseLatestRelease(await res.json());
  } catch {
    // offline, timeout, bad JSON: "no answer" is the documented result; the check never breaks a command
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The cache file: null when missing, unreadable or malformed (or file is null). */
export function readUpdateCache(file: string | null): UpdateCache | null {
  const o = readUserJson(file);
  if (typeof o.checkedAt !== 'string' || typeof o.latest !== 'string') return null;
  if (Number.isNaN(Date.parse(o.checkedAt))) return null;
  return { checkedAt: o.checkedAt, latest: o.latest };
}

/** Write the cache privately (0600, atomic). file null: nothing is written. */
export function writeUpdateCache(file: string | null, cache: UpdateCache): void {
  if (file === null) return;
  writeUserJson(file, { checkedAt: cache.checkedAt, latest: cache.latest });
}

/** Whether `--version` may look for a newer release at all (see the spec: never in scripts, CI, source runs or with the folder off). */
export function shouldCheckForUpdate(e: UpdateEnv): boolean {
  if (e.argv.includes('--json')) return false;
  const ci = e.env.CI;
  if (ci && ci !== '0' && ci !== 'false') return false;
  if (!e.stdoutIsTTY) return false;
  if (readEnv('NO_UPDATE_CHECK', e.env) === '1') return false;
  if (e.settings.updateCheck === 'off') return false;
  if (!isCompiledBinary(e.execPath, e.scriptPath)) return false;
  return e.cacheFile !== null;
}

/** The one-line hint when `latest` is newer than `current`, else null. */
export function newVersionLine(current: string, latest: string): string | null {
  return compareVersions(latest, current) > 0 ? `c4mp ${latest} is out (you have ${current}): run c4mp update` : null;
}

/** The latest version: from the cache when younger than 24 h (and not forced), else from GitHub (then cached). */
export async function checkForUpdate(e: UpdateEnv, opts: { force?: boolean } = {}): Promise<{ latest: string | null; newer: boolean; notes?: string }> {
  const cached = readUpdateCache(e.cacheFile);
  if (!opts.force && cached && e.now() - Date.parse(cached.checkedAt) < CACHE_MAX_AGE_MS) {
    return { latest: cached.latest, newer: compareVersions(cached.latest, e.version) > 0 };
  }
  const rel = await fetchLatestRelease(e);
  if (!rel) return { latest: null, newer: false };
  try {
    writeUpdateCache(e.cacheFile, { checkedAt: new Date(e.now()).toISOString(), latest: rel.version });
  } catch (err) {
    e.err(`c4mp: could not save the update check: ${(err as Error).message}`);
  }
  return { latest: rel.version, newer: compareVersions(rel.version, e.version) > 0, notes: rel.notes };
}

/** The extra line of `c4mp --version`, or null (not allowed, offline, nothing newer). */
export async function versionLine(e: UpdateEnv): Promise<string | null> {
  if (!shouldCheckForUpdate(e)) return null;
  const r = await checkForUpdate(e);
  return r.latest === null ? null : newVersionLine(e.version, r.latest);
}

/** The package manager that owns this copy (judged from its real path), or null for a plain binary. */
export function detectManager(realPath: string): 'brew' | 'scoop' | 'npm' | null {
  if (/[\\/](Cellar|Caskroom)[\\/]/.test(realPath)) return 'brew';
  if (/[\\/]scoop[\\/](apps|shims)[\\/]/i.test(realPath)) return 'scoop';
  if (/[\\/]node_modules[\\/]/.test(realPath)) return 'npm';
  return null;
}

/** The command that updates a copy owned by `m`. */
export function managerCommand(m: 'brew' | 'scoop' | 'npm'): string {
  if (m === 'brew') return 'brew upgrade c4mp';
  if (m === 'scoop') return 'scoop update c4mp';
  return `npm update -g ${pkg.name}`;
}

/** The release file name for a platform (darwin arm64/x64, linux x64, win32 x64), or null when there is none. */
export function releaseAssetName(version: string, platform: string, arch: string): string | null {
  const key = `${platform}-${arch}`;
  if (key === 'darwin-arm64' || key === 'darwin-x64' || key === 'linux-x64') return `c4mp-${version}-${key}`;
  if (key === 'win32-x64') return `c4mp-${version}-windows-x64.exe`;
  return null;
}

/** The SHA-256 (64 hex) that SHA256SUMS lists for `name` ("<hex>  <name>", two spaces), or null. */
export function parseSha256Sums(text: string, name: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (m && m[2] === name) return m[1];
  }
  return null;
}

/** SHA-256 of a file as 64 lower-case hex, read in 1 MB pieces. */
export function sha256File(file: string): string {
  const hash = crypto.createHash('sha256');
  const buf = Buffer.alloc(1 << 20);
  const fd = fs.openSync(file, 'r');
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/** One anonymous GET of `url` saved to `dest`. A non-200 answer or a network error is thrown. */
export async function downloadAsset(e: UpdateEnv, url: string, dest: string): Promise<void> {
  const res = await e.fetch(url, { headers: { 'User-Agent': `c4mp/${e.version}` } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

/** Where the real file of this binary lives (a link is followed); the path itself when it cannot be resolved. */
function realExecPath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** `c4mp update`: exit code. See the spec flow (b1320): refuse early, check, show, ask, download, verify, hand over to the new binary's install. */
export async function runUpdate(e: UpdateEnv, opts: { yes?: boolean; check?: boolean }): Promise<number> {
  if (!isCompiledBinary(e.execPath, e.scriptPath)) {
    e.err('c4mp: update works on the single-file binary; from source use git pull / npm update');
    return 1;
  }
  const real = realExecPath(e.execPath);
  const manager = detectManager(real);
  if (manager) {
    e.out(`c4mp was installed with ${manager}: run ${managerCommand(manager)}`);
    return 0;
  }
  const { latest, newer, notes } = await checkForUpdate(e, { force: true });
  if (latest === null) {
    e.out('c4mp: could not reach GitHub to look for a newer version');
    return 0;
  }
  if (!newer) {
    e.out(`c4mp ${e.version} is up to date`);
    return 0;
  }
  e.out(`c4mp ${e.version} -> ${latest}`);
  if (opts.check) return 0;
  for (const l of (notes ?? '').split(/\r?\n/).filter(s => s.trim() !== '').slice(0, 5)) e.out(`  ${l}`);
  if (e.platform === 'win32') {
    e.out(`download the new ${releaseAssetName(latest, 'win32', 'x64')} and run it with install, or: scoop update c4mp`);
    return 0;
  }
  if (!opts.yes) {
    if (!e.stdinIsTTY) {
      e.out('run: c4mp update --yes');
      return 0;
    }
    if (!(await e.ask('Update now? [y/N] '))) {
      e.out('not updated');
      return 0;
    }
  }
  const name = releaseAssetName(latest, e.platform, e.arch);
  if (name === null) {
    e.err(`c4mp: no binary for ${e.platform}-${e.arch}`);
    return 1;
  }
  const base = readEnv('UPDATE_BASE', e.env) ?? `https://github.com/${RELEASES_REPO}/releases/download`;
  const tmp = e.tmpDir();
  try {
    const sumsFile = path.join(tmp, 'SHA256SUMS');
    const file = path.join(tmp, name);
    try {
      await downloadAsset(e, `${base}/v${latest}/SHA256SUMS`, sumsFile);
      await downloadAsset(e, `${base}/v${latest}/${name}`, file);
    } catch (err) {
      e.err(`c4mp: download failed: ${(err as Error).message}`);
      return 1;
    }
    const wanted = parseSha256Sums(fs.readFileSync(sumsFile, 'utf8'), name);
    if (wanted === null) {
      e.err(`c4mp: SHA256SUMS has no ${name}`);
      return 1;
    }
    if (sha256File(file) !== wanted) {
      fs.rmSync(file, { force: true });
      e.err(`c4mp: checksum mismatch for ${name}: nothing installed`);
      return 1;
    }
    fs.chmodSync(file, 0o755);
    const r = e.run(file, ['install', '--yes', '--old', 'backup', '--dir', path.dirname(real)], 120_000);
    if (r.stdout.trim() !== '') e.out(r.stdout.trimEnd());
    return r.status ?? 1;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
