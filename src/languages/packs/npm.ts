import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { PRODUCT_VERSION } from '../../constants';
import { readEnv } from '../../env';
import { isAlive } from '../../util/fileLock';
import {
  compareSemver, isSemverRange, parseSemver, PACK_MANIFEST_FILE, satisfiesRange, validatePackManifest, type PackManifest,
} from '../packApi';
import { packCacheDir, packCachePath } from './cache';
import type { LockedLanguage } from './lock';
import { CACHE_MARKER_FILE, extractTarball, TarballError, type TarLimits } from './tarball';

// Phase 39 LP-4b (b1057): the npm source of language packs. The loader (loader.ts) and `c4mp languages add|check`
// (LP-5) use these functions; nothing here runs pack code. See PHASE_39_PLAN section 5 ("npm source").
//
//   resolvePackSpec    spec -> exact name, version, integrity (registry packument, or the cache when offline)
//   fetchPackToCache   exact version -> verified, unpacked folder in the cache (download only when it is not there)
//   verifyCachedPack   cache folder -> its manifest, grammar hashes and file hashes re-checked
//   lockEntryFor       the lock entry (languages.lock.json) of a fetched pack
//
// Safety order for a download: HTTPS (or the registry's own scheme) -> size cap and timeout while reading -> sha512 of
// the bytes equals the registry's dist.integrity (and the lock's, when pinned) -> unpack into a fresh temp folder next
// to the target (tarball.ts: no traversal, no links, caps) -> manifest and grammar hashes validated -> marker file with
// the integrity and a sha256 per file -> atomic rename into <cache>/<name>/<version>. No install script and no pack code
// is ever run. Errors and notes never contain a token or a URL with credentials or a query.

/** The registry used when nothing is set. */
export const DEFAULT_REGISTRY = 'https://registry.npmjs.org/';

export type PackFetchErrorCode =
  | 'bad-spec' | 'bad-registry' | 'insecure' | 'offline-missing' | 'not-found' | 'http' | 'network' | 'timeout' | 'too-large'
  | 'bad-registry-data' | 'no-version' | 'integrity' | 'unsafe-tarball' | 'bad-pack' | 'cache-invalid' | 'cache-off';

/** Every failure of this file: `message` names the pack and the next step; `code` is for callers and tests. */
export class PackFetchError extends Error {
  constructor(readonly code: PackFetchErrorCode, message: string) {
    super(message);
    this.name = 'PackFetchError';
  }
}

export interface NpmOptions {
  /** Environment to read C4MP_OFFLINE, C4MP_REGISTRY, npm_config_registry, C4MP_REGISTRY_TOKEN, C4MP_PACK_CACHE from; default process.env. */
  env?: NodeJS.ProcessEnv;
  /** Pack cache folder; default packCacheDir(env). */
  cacheDir?: string;
  /** Registry base URL; default C4MP_REGISTRY, else npm_config_registry, else the public npm registry. */
  registry?: string;
  /** Use the cache only; default C4MP_OFFLINE=1 (also `true`). */
  offline?: boolean;
  /** Per request timeout in ms (headers and body); default 30000. */
  timeoutMs?: number;
  /** Largest tarball in bytes; default 50 MB. Largest packument: 20 MB. */
  maxTarballBytes?: number;
  /** Unpack caps; default tarball.ts DEFAULT_TAR_LIMITS. */
  limits?: Partial<TarLimits>;
  /** The c4mp version the pack's engines.c4mp is checked against; default PRODUCT_VERSION. */
  c4mpVersion?: string;
  /** The HTTP function (tests); default global fetch. */
  fetch?: typeof fetch;
  /** One line for the user (the "downloading ..." line, the non-HTTPS warning); default stderr unless C4MP_NO_NOTES=1. */
  note?: (line: string) => void;
}

const MAX_PACKUMENT_BYTES = 20 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const LANGUAGE_ID = /^[a-z][a-z0-9_-]*$/;
const TAG = /^[A-Za-z][A-Za-z0-9._-]*$/;
/** The npm scope packs live in (decision b1044): the config id `python` stands for `@c4mp/lang-python`. */
export const PACK_SCOPE_PREFIX = '@c4mp/lang-';

// -- URLs without secrets

/** `url` as protocol, host and path only: no credentials, no query, no fragment. Safe for messages. */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '<invalid url>';
  }
}

/** The registry base URL in effect (normalised to end in `/`); refuses credentials in the URL. */
export function registryUrl(opts: NpmOptions = {}): string {
  const env = opts.env ?? process.env;
  const raw = opts.registry ?? readEnv('REGISTRY', env) ?? readEnv('NPM_REGISTRY', env) ?? env.npm_config_registry ?? env.NPM_CONFIG_REGISTRY ?? DEFAULT_REGISTRY;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new PackFetchError('bad-registry', 'the registry setting (C4MP_REGISTRY or npm_config_registry) is not a URL');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new PackFetchError('bad-registry', `the registry setting must be an https:// URL, got ${u.protocol}//`);
  }
  if (u.username || u.password) {
    throw new PackFetchError('bad-registry', 'the registry URL must not contain a user name or password: put a token in C4MP_REGISTRY_TOKEN instead');
  }
  u.search = '';
  u.hash = '';
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  return u.toString();
}

/** True when the registry is offline by setting: `offline` option, else C4MP_OFFLINE=1|true. */
export function isOffline(opts: NpmOptions = {}): boolean {
  if (opts.offline !== undefined) return opts.offline;
  const v = readEnv('OFFLINE', opts.env ?? process.env);
  return v === '1' || v === 'true';
}

function defaultNote(opts: NpmOptions): (line: string) => void {
  if (opts.note) return opts.note;
  return (line) => { if (readEnv('NO_NOTES', opts.env ?? process.env) !== '1') process.stderr.write(line + '\n'); };
}

let warnedInsecure = new Set<string>();
/** Tests: forget which insecure registries were already warned about. */
export function resetNpmWarnings(): void { warnedInsecure = new Set(); }

function warnInsecure(registry: string, opts: NpmOptions): void {
  if (!registry.startsWith('http:') || warnedInsecure.has(registry)) return;
  warnedInsecure.add(registry);
  defaultNote(opts)(`warning: the pack registry ${redactUrl(registry)} is not HTTPS: downloaded packs are protected only by their integrity hash`);
}

// -- Spec

/** A parsed `npm:<pkg>[@range]`, `<id>[@range]` or `@scope/pkg[@range]`. */
export interface PackSpec {
  /** The npm package name. */
  name: string;
  /** The requested range, exact version or dist-tag; null: the registry's `latest`. */
  range: string | null;
  /** The language id when the spec was `<id>[@range]`; null for `npm:` specs. */
  id: string | null;
}

/** Parses a spec; throws PackFetchError('bad-spec'). `<id>` stands for `@c4mp/lang-<id>`. */
export function parsePackSpec(spec: string): PackSpec {
  let rest = spec.trim();
  let id: string | null = null;
  let explicitNpm = false;
  if (rest.startsWith('npm:')) { rest = rest.slice(4); explicitNpm = true; }
  const at = rest.indexOf('@', 1);
  let name = at > 0 ? rest.slice(0, at) : rest;
  const range = at > 0 ? rest.slice(at + 1).trim() : '';
  if (!explicitNpm && !name.startsWith('@')) {
    if (!LANGUAGE_ID.test(name)) throw new PackFetchError('bad-spec', `'${spec}' is not a language id (like python) or an npm:<package> spec`);
    id = name;
    name = PACK_SCOPE_PREFIX + name;
  }
  if (!NPM_NAME.test(name)) throw new PackFetchError('bad-spec', `'${spec}': '${name}' is not a valid npm package name`);
  if (at > 0 && range === '') throw new PackFetchError('bad-spec', `'${spec}': empty version after @`);
  return { name, range: range === '' ? null : range, id };
}

/**
 * Highest version of `versions` in `range`: exact `x.y.z`, `^`, `~`, `>=`, partial `1`, `1.x`, `1.2`, `1.2.x`, and `*`
 * or `x` (any). Prereleases only when the range itself is that exact prerelease, or has a prerelease bound.
 * Returns null when none matches; throws PackFetchError('bad-spec') for a range it cannot read.
 */
export function maxSatisfying(versions: readonly string[], range: string): string | null {
  const r = range.trim();
  let norm = r;
  let m: RegExpExecArray | null;
  if (r === '*' || r === 'x' || r === 'X' || r === '') norm = '>=0.0.0';
  else if ((m = /^v?(\d+)(?:\.(?:x|X|\*))?(?:\.(?:x|X|\*))?$/.exec(r))) norm = `^${m[1]}.0.0`;
  else if ((m = /^v?(\d+)\.(\d+)(?:\.(?:x|X|\*))?$/.exec(r))) norm = `~${m[1]}.${m[2]}.0`;
  else if (r.startsWith('v')) norm = r.slice(1);
  if (!isSemverRange(norm)) {
    throw new PackFetchError('bad-spec', `version range '${range}' is not supported: use x.y.z, ^x.y.z, ~x.y.z, >=x.y.z, 1.x or *`);
  }
  const allowPre = /-/.test(norm);
  let best: string | null = null;
  for (const v of versions) {
    const p = parseSemver(v);
    if (!p || (p.pre.length > 0 && !allowPre)) continue;
    if (!satisfiesRange(v, norm)) continue;
    if (best === null || compareSemver(p, parseSemver(best)!) > 0) best = v;
  }
  return best;
}

// -- HTTP

interface Packument {
  name?: string;
  'dist-tags'?: Record<string, string>;
  versions?: Record<string, { dist?: { tarball?: string; integrity?: string } }>;
}

function describeFetchError(err: unknown): string {
  const cause = (err as { cause?: { code?: string } }).cause;
  return cause?.code ?? (err as { code?: string }).code ?? 'connection failed';
}

/** Redirect policy: never https -> http; https tarball redirects stay https. */
export function redirectAllowed(from: string, to: string): boolean {
  return !(from.startsWith('https:') && !to.startsWith('https:')) && (to.startsWith('https:') || to.startsWith('http:'));
}

/**
 * GET with a timeout, manual redirects (policy above; the token goes only to the registry's own origin) and a byte cap
 * on the body. Throws PackFetchError; messages carry redacted URLs only.
 */
async function httpGet(
  url: string, what: string, maxBytes: number, accept: string, registry: string, opts: NpmOptions,
  onStart?: (declaredBytes: number | null) => void,
): Promise<Buffer> {
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 30000;
  const token = readEnv('REGISTRY_TOKEN', opts.env ?? process.env);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    let current = url;
    for (let hop = 0; ; hop++) {
      const headers: Record<string, string> = { accept, 'user-agent': `c4mp/${PRODUCT_VERSION}` };
      if (token && new URL(current).origin === new URL(registry).origin) headers.authorization = `Bearer ${token}`;
      let res: Response;
      try {
        res = await doFetch(current, { headers, redirect: 'manual', signal: ctl.signal });
      } catch (err) {
        if (ctl.signal.aborted) throw new PackFetchError('timeout', `${what}: no answer from ${redactUrl(current)} within ${timeoutMs} ms`);
        throw new PackFetchError('network', `${what}: cannot reach ${redactUrl(current)} (${describeFetchError(err)})`);
      }
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        await res.body?.cancel().catch(() => undefined);
        if (!loc) throw new PackFetchError('http', `${what}: ${redactUrl(current)} answered ${res.status} without a location`);
        if (hop >= MAX_REDIRECTS) throw new PackFetchError('http', `${what}: more than ${MAX_REDIRECTS} redirects from ${redactUrl(url)}`);
        let next: string;
        try {
          next = new URL(loc, current).toString();
        } catch {
          throw new PackFetchError('http', `${what}: ${redactUrl(current)} redirected to an invalid location`);
        }
        const dest = new URL(next);
        if (dest.username || dest.password || !redirectAllowed(current, next) || (registry.startsWith('https:') && !next.startsWith('https:'))) {
          throw new PackFetchError('insecure', `${what}: refused a redirect from ${redactUrl(current)} to ${redactUrl(next)} (only HTTPS, without credentials, is followed)`);
        }
        current = next;
        continue;
      }
      if (res.status === 404) {
        await res.body?.cancel().catch(() => undefined);
        throw new PackFetchError('not-found', `${what}: not found at ${redactUrl(current)} (404)`);
      }
      if (res.status < 200 || res.status >= 300) {
        await res.body?.cancel().catch(() => undefined);
        throw new PackFetchError('http', `${what}: ${redactUrl(current)} answered ${res.status}${res.status >= 500 ? ' (registry problem: try again later)' : ''}`);
      }
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body?.cancel().catch(() => undefined);
        throw new PackFetchError('too-large', `${what}: ${redactUrl(current)} is ${declared} bytes, the limit is ${maxBytes}`);
      }
      onStart?.(Number.isFinite(declared) && declared > 0 ? declared : null);
      const chunks: Buffer[] = [];
      let got = 0;
      if (res.body) {
        try {
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            got += value.length;
            if (got > maxBytes) {
              await reader.cancel().catch(() => undefined);
              throw new PackFetchError('too-large', `${what}: ${redactUrl(current)} is larger than the limit of ${maxBytes} bytes`);
            }
            chunks.push(Buffer.from(value));
          }
        } catch (err) {
          if (err instanceof PackFetchError) throw err;
          if (ctl.signal.aborted) throw new PackFetchError('timeout', `${what}: ${redactUrl(current)} stopped answering within ${timeoutMs} ms`);
          throw new PackFetchError('network', `${what}: the download from ${redactUrl(current)} broke off (${describeFetchError(err)})`);
        }
      }
      if (Number.isFinite(declared) && declared > 0 && got !== declared && !res.headers.get('content-encoding')) {
        throw new PackFetchError('network', `${what}: the download from ${redactUrl(current)} is incomplete (${got} of ${declared} bytes)`);
      }
      return Buffer.concat(chunks);
    }
  } finally {
    clearTimeout(timer);
  }
}

async function getPackument(name: string, opts: NpmOptions): Promise<Packument> {
  const registry = registryUrl(opts);
  warnInsecure(registry, opts);
  const url = registry + name.replace('/', '%2f');
  const body = await httpGet(url, `pack ${name}`, MAX_PACKUMENT_BYTES, 'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8', registry, opts);
  let doc: unknown;
  try {
    doc = JSON.parse(body.toString('utf8'));
  } catch {
    throw new PackFetchError('bad-registry-data', `pack ${name}: the registry answer from ${redactUrl(url)} is not JSON`);
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    throw new PackFetchError('bad-registry-data', `pack ${name}: the registry answer from ${redactUrl(url)} is not a package document`);
  }
  const p = doc as Packument;
  if (p.name !== undefined && p.name !== name) {
    throw new PackFetchError('bad-registry-data', `pack ${name}: the registry answered for '${String(p.name)}'`);
  }
  if (typeof p.versions !== 'object' || p.versions === null) {
    throw new PackFetchError('bad-registry-data', `pack ${name}: the registry answer has no versions`);
  }
  return p;
}

// -- Integrity

/** `sha512-<base64>` of the bytes. */
export function sha512Integrity(bytes: Uint8Array): string {
  return 'sha512-' + crypto.createHash('sha512').update(bytes).digest('base64');
}

/** The sha512 token of an SRI string (`sha512-... sha1-...`), or null. */
function sha512Token(integrity: unknown): string | null {
  if (typeof integrity !== 'string') return null;
  for (const t of integrity.split(/\s+/)) if (/^sha512-[A-Za-z0-9+/]{86}==$/.test(t)) return t;
  return null;
}

const sameText = (a: string, b: string): boolean => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const sha256Hex = (bytes: Uint8Array): string => crypto.createHash('sha256').update(bytes).digest('hex');

// -- Cache listing (offline)

/** The versions of `name` in the cache that have a marker file, with their folders. */
function cachedVersions(cacheDir: string, name: string): string[] {
  const dir = path.join(cacheDir, ...name.split('/'));
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => !n.startsWith('.') && parseSemver(n) !== null && fs.existsSync(path.join(dir, n, CACHE_MARKER_FILE)));
}

function cacheDirOf(opts: NpmOptions): string {
  if (opts.cacheDir) return path.resolve(opts.cacheDir);
  try {
    return packCacheDir(opts.env ?? process.env);
  } catch (err) {
    throw new PackFetchError('cache-off', (err as Error).message);
  }
}

// -- resolvePackSpec

/** One pack version, exactly: what a lock entry pins. */
export interface ResolvedPack {
  name: string;
  version: string;
  /** `sha512-...` of the tarball, from the registry (or, offline, from the cache marker). */
  integrity: string;
  /** The tarball URL, redacted (no credentials, no query): for messages. null when resolved from the cache. */
  tarball: string | null;
  /** The language id of an `<id>` spec, else null. */
  id: string | null;
  /** True when answered by the cache (offline), not by the registry. */
  fromCache: boolean;
}

/** Internal: the unredacted tarball URL, kept off the public type so it is never logged by accident. */
const tarballUrls = new WeakMap<ResolvedPack, string>();

const offlineMissing = (what: string, name: string, cacheDir: string, id: string | null): PackFetchError => new PackFetchError(
  'offline-missing',
  `pack ${what} is not in the cache (${path.join(cacheDir, ...name.split('/'))}) and the network is off (C4MP_OFFLINE / --offline): `
    + `run ${id ? `c4mp languages add ${id}` : `c4mp languages add npm:${name}`} once with network access, or copy the pack folder there`,
);

/**
 * Resolves a spec to one exact version: the registry's packument, the highest version in the range (no range: the
 * `latest` tag, else the highest release), its tarball URL and sha512 integrity. Offline: the highest cached version in
 * the range, with the integrity its marker file recorded. Downloads nothing.
 */
export async function resolvePackSpec(spec: string, opts: NpmOptions = {}): Promise<ResolvedPack> {
  const { name, range, id } = parsePackSpec(spec);
  if (isOffline(opts)) {
    const cacheDir = cacheDirOf(opts);
    const have = cachedVersions(cacheDir, name);
    let version: string | null;
    if (range === null) version = maxSatisfying(have, '*');
    else if (parseSemver(range) || isSemverRange(range) || /^v?\d/.test(range) || range === '*') version = maxSatisfying(have, range);
    else version = null;   // a dist-tag cannot be resolved without the registry
    if (version === null) throw offlineMissing(`${name}${range ? ' ' + range : ''}`, name, cacheDir, id);
    const info = verifyCachedPack(packCachePath(cacheDir, name, version), { name, version, c4mpVersion: opts.c4mpVersion });
    return { name, version, integrity: info.integrity, tarball: null, id, fromCache: true };
  }
  const doc = await getPackument(name, opts);
  const versions = Object.keys(doc.versions ?? {});
  let version: string | null = null;
  const tags = doc['dist-tags'] ?? {};
  if (range === null) {
    version = tags.latest && doc.versions?.[tags.latest] ? tags.latest : maxSatisfying(versions, '*');
  } else if (parseSemver(range) && doc.versions?.[range]) {
    version = range;   // an exact version, even a prerelease
  } else if (isSemverRange(range) || /^v?\d/.test(range) || range === '*' || range === 'x') {
    version = maxSatisfying(versions, range);
  } else if (TAG.test(range) && tags[range]) {
    version = tags[range];
  }
  if (version === null || !doc.versions?.[version]) {
    throw new PackFetchError('no-version', `pack ${name}: no version matches ${range ?? 'latest'} (the registry has ${versions.length === 0 ? 'none' : versions.slice(-5).join(', ')}${versions.length > 5 ? ', ...' : ''})`);
  }
  const dist = doc.versions[version].dist;
  const integrity = sha512Token(dist?.integrity);
  if (!integrity) {
    throw new PackFetchError('bad-registry-data', `pack ${name} ${version}: the registry gives no sha512 integrity for it (only sha512 is accepted)`);
  }
  if (typeof dist?.tarball !== 'string') throw new PackFetchError('bad-registry-data', `pack ${name} ${version}: the registry gives no tarball URL`);
  const resolved: ResolvedPack = { name, version, integrity, tarball: redactUrl(dist.tarball), id, fromCache: false };
  tarballUrls.set(resolved, dist.tarball);
  return resolved;
}

// -- verifyCachedPack

/** A pack folder checked by verifyCachedPack / returned by fetchPackToCache. */
export interface FetchedPack {
  name: string;
  version: string;
  /** The tarball's `sha512-...` (what the lock pins). */
  integrity: string;
  /** The pack folder in the cache. */
  dir: string;
  /** The language ids its manifest declares. */
  languages: string[];
  /** Grammar name -> sha256 of the wasm (equal to the manifest's, checked). */
  grammars: Record<string, string>;
  /** True when no download happened (the folder was already in the cache). */
  fromCache: boolean;
}

interface CacheMarker {
  name: string;
  version: string;
  integrity: string;
  /** Relative path -> sha256 of every file of the pack. */
  files: Record<string, string>;
}

function walkFiles(root: string, rel = ''): string[] {
  const out: string[] = [];
  for (const ent of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel === '' ? ent.name : `${rel}/${ent.name}`;
    if (ent.isDirectory()) out.push(...walkFiles(root, r));
    else if (ent.isFile()) out.push(r);
    else throw new PackFetchError('cache-invalid', `${r} is a link or special file`);
  }
  return out;
}

/** What a caller expects of a cached pack; each given field must match. */
export interface ExpectedPack {
  name?: string;
  version?: string;
  /** The lock's `sha512-...`. */
  integrity?: string;
  c4mpVersion?: string;
}

/**
 * Checks one cache folder without running anything: the marker file exists and names the same pack, every file has the
 * sha256 recorded at unpack time and no file was added, the manifest is valid for this c4mp and equals the marker's name
 * and version, every grammar wasm has the manifest's sha256, and `expect` (name, version, lock integrity) matches.
 * Throws PackFetchError('cache-invalid' | 'integrity' | 'bad-pack'), naming the folder and the next step.
 */
export function verifyCachedPack(dir: string, expect: ExpectedPack = {}): FetchedPack {
  const bad = (text: string): PackFetchError => new PackFetchError('cache-invalid', `cached pack ${dir}: ${text}: delete the folder and fetch the pack again (c4mp languages add)`);
  let marker: CacheMarker;
  try {
    marker = JSON.parse(fs.readFileSync(path.join(dir, CACHE_MARKER_FILE), 'utf8')) as CacheMarker;
  } catch (err) {
    throw bad((err as NodeJS.ErrnoException).code === 'ENOENT' ? `no ${CACHE_MARKER_FILE} (not a pack c4mp unpacked)` : `unreadable ${CACHE_MARKER_FILE}`);
  }
  if (typeof marker?.name !== 'string' || typeof marker.version !== 'string' || sha512Token(marker.integrity) === null
    || typeof marker.files !== 'object' || marker.files === null) throw bad(`damaged ${CACHE_MARKER_FILE}`);
  let actual: string[];
  try {
    actual = walkFiles(dir).filter((f) => f !== CACHE_MARKER_FILE).sort();
  } catch (err) {
    throw bad((err as Error).message);
  }
  const listed = Object.keys(marker.files).sort();
  if (actual.length !== listed.length || actual.some((f, i) => f !== listed[i])) throw bad('its files differ from what was unpacked');
  for (const f of listed) {
    if (sha256Hex(fs.readFileSync(path.join(dir, f))) !== marker.files[f]) throw bad(`${f} was changed after it was unpacked`);
  }
  if (expect.name !== undefined && marker.name !== expect.name) throw bad(`it holds ${marker.name}, not ${expect.name}`);
  if (expect.version !== undefined && marker.version !== expect.version) throw bad(`it holds version ${marker.version}, not ${expect.version}`);
  if (expect.integrity !== undefined && !sameText(marker.integrity, expect.integrity)) {
    throw new PackFetchError('integrity', `pack ${marker.name} ${marker.version}: the cached copy's integrity differs from the lock file: run c4mp languages add ${marker.name} if the change is wanted`);
  }
  const manifest = readManifest(dir, `pack ${marker.name} ${marker.version}`, opts_c4mp(expect.c4mpVersion));
  if (manifest.name !== marker.name || manifest.version !== marker.version) {
    throw new PackFetchError('bad-pack', `pack ${marker.name} ${marker.version}: its ${PACK_MANIFEST_FILE} says ${manifest.name} ${manifest.version}`);
  }
  return { name: marker.name, version: marker.version, integrity: marker.integrity, dir, languages: manifest.languages, grammars: grammarHashes(dir, manifest, marker.name, marker.version), fromCache: true };
}

const opts_c4mp = (v?: string): string => v ?? PRODUCT_VERSION;

function readManifest(dir: string, who: string, c4mpVersion: string): PackManifest {
  const file = path.join(dir, PACK_MANIFEST_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    throw new PackFetchError('bad-pack', `${who}: ${missing ? `no ${PACK_MANIFEST_FILE}: not a language pack` : `${PACK_MANIFEST_FILE} is not valid JSON`}`);
  }
  const problems = validatePackManifest(raw, file, { c4mpVersion });
  if (problems.length > 0) throw new PackFetchError('bad-pack', `${who}: ${problems.join('; ')}`);
  return raw as PackManifest;
}

function grammarHashes(dir: string, manifest: PackManifest, name: string, version: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const g of manifest.grammars) {
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(path.join(dir, g.file));
    } catch {
      throw new PackFetchError('bad-pack', `pack ${name} ${version} grammar ${g.file}: the file is missing`);
    }
    out[g.name] = sha256Hex(bytes);
    if (out[g.name] !== g.sha256) throw new PackFetchError('bad-pack', `pack ${name} ${version} grammar ${path.basename(g.file)}: sha256 differs from ${PACK_MANIFEST_FILE}`);
  }
  return out;
}

// -- lockEntryFor

/** The lock entry (one per language id the pack declares; the same object shape for each) of a fetched pack. */
export function lockEntryFor(pack: FetchedPack): LockedLanguage {
  return { pack: pack.name, version: pack.version, source: 'npm', integrity: pack.integrity, grammars: { ...pack.grammars } };
}

// -- fetchPackToCache

/** What the caller already knows and wants enforced. */
export interface FetchTarget {
  name: string;
  /** Exact version. */
  version: string;
  /** The lock's integrity: the registry's and the downloaded bytes' must equal it. Omit for an explicit `add`. */
  integrity?: string;
  /** For messages: the language id to tell the user to add. */
  id?: string | null;
}

const kb = (n: number): string => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Removes `.tmp-*` folders of `<cache>/<name>/` that a killed process left (its pid is gone, or older than an hour). */
export function cleanStaleTemps(packDir: string): number {
  let removed = 0;
  let names: string[];
  try {
    names = fs.readdirSync(packDir);
  } catch {
    return 0;
  }
  for (const n of names) {
    const m = /^\.tmp-(\d+)-(\d+)-[0-9a-f]+$/.exec(n);
    if (!m) continue;
    const pid = Number(m[1]);
    const age = Date.now() - Number(m[2]);
    let stale: boolean;
    try {
      stale = (pid !== process.pid && !isAlive(pid)) || age > 3600_000;
    } catch {
      stale = age > 3600_000;
    }
    if (!stale) continue;
    try {
      fs.rmSync(path.join(packDir, n), { recursive: true, force: true });
      removed++;
    } catch { /* another process removed it first */ }
  }
  return removed;
}

/**
 * Makes sure `<cache>/<name>/<version>` holds the verified pack and returns it. A folder already there that verifies
 * (verifyCachedPack, with `integrity` when given) is returned without any network. Else: offline -> error naming the pack
 * and the cache path; online -> download the tarball named by the registry for exactly this version, verify sha512,
 * unpack safely into a temp folder, validate manifest and grammar hashes, write the marker, rename into place. Two
 * processes doing this at once both finish; the loser of the rename keeps the winner's folder (verified).
 * Accepts a spec (`python@^1`, `npm:x@1.0.0`), a ResolvedPack (resolvePackSpec) or a FetchTarget.
 */
export async function fetchPackToCache(what: string | ResolvedPack | FetchTarget, opts: NpmOptions = {}): Promise<FetchedPack> {
  let target: FetchTarget;
  let tarballUrl: string | undefined;
  let lockPinned = false;
  if (typeof what === 'string') {
    const r = await resolvePackSpec(what, opts);
    target = { name: r.name, version: r.version, integrity: r.integrity, id: r.id };
    tarballUrl = tarballUrls.get(r);
  } else {
    target = { name: what.name, version: what.version, integrity: what.integrity, id: what.id ?? null };
    lockPinned = !('fromCache' in what) && what.integrity !== undefined;
    if ('fromCache' in what) tarballUrl = tarballUrls.get(what);
  }
  const { name, version } = target;
  if (!NPM_NAME.test(name) || parseSemver(version) === null) throw new PackFetchError('bad-spec', `'${name}@${version}' is not a package name and exact version`);
  const who = `${name} ${version}`;
  const cacheDir = cacheDirOf(opts);
  const final = packCachePath(cacheDir, name, version);
  const parent = path.dirname(final);
  const expect: ExpectedPack = { name, version, integrity: target.integrity, c4mpVersion: opts.c4mpVersion };

  let problemWithCopy: PackFetchError | null = null;
  if (fs.existsSync(final)) {
    try {
      return verifyCachedPack(final, expect);
    } catch (err) {
      if (!(err instanceof PackFetchError)) throw err;
      problemWithCopy = err;
    }
  }
  if (isOffline(opts)) {
    if (problemWithCopy) throw new PackFetchError(problemWithCopy.code, `${problemWithCopy.message} (the network is off, so it cannot be fetched again)`);
    throw offlineMissing(who, name, cacheDir, target.id ?? null);
  }

  // Online: registry data for exactly this version (when the caller did not bring it).
  let integrity = target.integrity ?? null;
  if (tarballUrl === undefined) {
    const r = await resolvePackSpec(`npm:${name}@${version}`, { ...opts, offline: false });
    if (r.version !== version) throw new PackFetchError('no-version', `pack ${who}: the registry has no such version`);
    tarballUrl = tarballUrls.get(r);
    if (target.integrity !== undefined && !sameText(target.integrity, r.integrity)) {
      throw new PackFetchError('integrity', `pack ${who}: the registry's integrity differs from the lock file (the package was changed after it was locked): do not trust it; run c4mp languages add ${target.id ?? 'npm:' + name} only if you know why`);
    }
    integrity = r.integrity;
  }
  if (integrity === null) throw new PackFetchError('bad-registry-data', `pack ${who}: no integrity to check against`);
  const registry = registryUrl(opts);
  if (!tarballUrl) throw new PackFetchError('bad-registry-data', `pack ${who}: no tarball URL`);
  const tu = new URL(tarballUrl);
  if (tu.username || tu.password) throw new PackFetchError('insecure', `pack ${who}: the registry's tarball URL has credentials in it: refused`);
  if (tu.protocol !== 'https:' && !(registry.startsWith('http:') && tu.protocol === 'http:')) {
    throw new PackFetchError('insecure', `pack ${who}: the tarball URL ${redactUrl(tarballUrl)} is not HTTPS: refused`);
  }

  const maxBytes = opts.maxTarballBytes ?? 50 * 1024 * 1024;
  const bytes = await httpGet(tarballUrl, `pack ${who}`, maxBytes, 'application/octet-stream', registry, opts,
    (declared) => defaultNote(opts)(`downloading ${name} ${version}${declared === null ? '' : ` (${kb(declared)})`}`));
  const got = sha512Integrity(bytes);
  if (!sameText(got, integrity)) {
    throw new PackFetchError('integrity', `pack ${who}: the downloaded tarball (${kb(bytes.length)}) does not match the integrity ${lockPinned ? 'in the lock file' : 'the registry gave'}: refused, nothing was stored`);
  }

  fs.mkdirSync(parent, { recursive: true });
  cleanStaleTemps(parent);
  const tmp = path.join(parent, `.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(tmp);
  try {
    let files: string[];
    try {
      files = extractTarball(bytes, tmp, opts.limits).files;
    } catch (err) {
      if (err instanceof TarballError) throw new PackFetchError('unsafe-tarball', `pack ${who}: ${err.message}: refused, nothing was stored`);
      throw err;
    }
    const manifest = readManifest(tmp, `pack ${who}`, opts_c4mp(opts.c4mpVersion));
    if (manifest.name !== name || manifest.version !== version) {
      throw new PackFetchError('bad-pack', `pack ${who}: the tarball's ${PACK_MANIFEST_FILE} says ${manifest.name} ${manifest.version}: refused`);
    }
    grammarHashes(tmp, manifest, name, version);
    const marker: CacheMarker = { name, version, integrity, files: {} };
    for (const f of files) marker.files[f] = sha256Hex(fs.readFileSync(path.join(tmp, f)));
    fs.writeFileSync(path.join(tmp, CACHE_MARKER_FILE), JSON.stringify(marker, null, 2) + '\n', { mode: 0o444 });

    if (problemWithCopy) fs.rmSync(final, { recursive: true, force: true });   // a damaged copy is replaced
    try {
      fs.renameSync(tmp, final);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES') throw err;
      // Another process unpacked the same pack first: its folder is the result if it verifies.
      return verifyCachedPack(final, expect);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return { ...verifyCachedPack(final, expect), fromCache: false };
}
