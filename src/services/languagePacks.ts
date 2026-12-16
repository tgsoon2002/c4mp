/**
 * Phase 39 LP-5 (b1058): the language packs of one project, for `c4mp languages list | add | remove | check`
 * (src/cli/languagesCmd.ts). Reads the project's `languages` config entries and its pack lock
 * (`.c4mp/languages.lock.json`), fetches and verifies packs through the npm source (languages/packs/npm.ts) and writes
 * the config entry and the lock entry as ONE change (util/fsCommit.ts: both files or neither).
 *
 * Nothing here runs a pack's code except `listLanguages` and `checkLanguagePacks`, which load a pack the way a scan
 * would (loadPackFromDir: after the manifest, the grammar hashes and the trust policy). `addLanguagePack` never runs
 * pack code: it reads the manifest and hashes the files only.
 *
 * Errors: every refusal is a LanguagePackError whose first line is the message and whose `reasons` say why; the CLI prints
 * them as the write envelope (add, remove) or the read-command error (list, check).
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { loadConfig } from '../config';
import { FILE_ONLY_ID, PRODUCT_VERSION } from '../constants';
import { builtinLanguageIds, movesToPack } from '../languages/builtin';
import type { LanguageDescriptor } from '../languages/define';
import { PACK_MANIFEST_FILE, validatePackManifest, type PackManifest } from '../languages/packApi';
import { packCacheDir, packCachePath } from '../languages/packs/cache';
import { loadPackFromDir, resolvePackSource } from '../languages/packs/loader';
import { formatPackLock, packLockFile, readPackLock, validatePackLock, type LockedLanguage, type PackLock } from '../languages/packs/lock';
import {
  fetchPackToCache, isOffline, lockEntryFor, PackFetchError, parsePackSpec, redactUrl, registryUrl, resolvePackSpec, verifyCachedPack,
  type FetchedPack, type NpmOptions,
} from '../languages/packs/npm';
import { decidePackTrust } from '../languages/packs/trust';
import { activeRegistry, isLanguageEntryForm } from '../languages/registry';
import { grammarsDir } from '../languages/webTreeSitter';
import { AnchorNotFoundError } from '../paths';
import { configOptsFor, ensureInternalDirFor, requireProject, tryResolveProject } from '../outputs';
import { commitFileSet, type FileChange } from '../util/fsCommit';
import type { ProjectPaths } from '../types';
import { smokeChecks } from './languageCheck';
import { errorText } from '../util/text';

// -- errors and context

/** A refusal or failure of a languages command: `message` is one line; `reasons` are the details, one per line. */
export class LanguagePackError extends Error {
  constructor(message: string, readonly reasons: string[] = []) {
    super(message);
    this.name = 'LanguagePackError';
  }
}

/** The one place the trust consequences are worded (printed by `languages add`, dry run and --yes). */
export const TRUST_NOTICE: readonly string[] = [
  'trust: a language pack is JavaScript that c4mp loads and runs with your user rights (it can read and write your files and use the network)',
  '       every time c4mp runs in this repository: scans, git hooks, the MCP server and `c4mp serve` included.',
  '       c4mp pins the pack\'s bytes (sha512 of the package, sha256 of each grammar) in .c4mp/languages.lock.json and refuses a changed copy,',
  '       but it cannot tell what the code does. Add only packs you trust or have read. Whoever pulls this lock file loads the same pack.',
  '       `languages add` itself runs none of the pack\'s code.',
];

/** The folders and files of the project a command works on. */
interface Ctx {
  repoRoot: string;
  project: ProjectPaths | null;
  /** The folder holding `.c4mp` (else the repo folder): `path:` entries resolve against it. */
  anchor: string;
  configFile: string | null;
  lockFile: string | null;
}

function contextOf(repoRoot: string, needProject: boolean): Ctx {
  const root = path.resolve(repoRoot);
  let project: ProjectPaths | null;
  try {
    project = needProject ? requireProject(root) : tryResolveProject(root);
  } catch (err) {
    if (err instanceof AnchorNotFoundError) throw new LanguagePackError(`no project here: ${err.message}`);
    throw err;
  }
  return {
    repoRoot: root,
    project,
    anchor: project?.anchor ?? root,
    configFile: project?.configFile ?? null,
    lockFile: project ? packLockFile(project.internalDir) : null,
  };
}

const rel = (ctx: Ctx, file: string | null): string | null => (file === null ? null : path.relative(ctx.anchor, file).split(path.sep).join('/'));
const sha256 = (bytes: Uint8Array): string => crypto.createHash('sha256').update(bytes).digest('hex');
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The id of `<id>` or `<id>@<range>`. */
const idOfEntry = (entry: string): string => {
  const at = entry.indexOf('@');
  return at > 0 ? entry.slice(0, at) : entry;
};
/** The package name of `npm:<name>[@<range>]`. */
const npmNameOfEntry = (entry: string): string => {
  const spec = entry.slice('npm:'.length);
  const at = spec.indexOf('@', 1);
  return at > 0 ? spec.slice(0, at) : spec;
};
const folderOf = (abs: string): string => abs.split(path.sep).join('/');

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new LanguagePackError(`cannot read ${file}: ${errorText(err)}`);
  }
}

function readLock(ctx: Ctx): { lock: PackLock | null; text: string | null } {
  if (!ctx.lockFile) return { lock: null, text: null };
  const text = readText(ctx.lockFile);
  if (text === null) return { lock: null, text: null };
  try {
    return { lock: readPackLock(ctx.lockFile), text };
  } catch (err) {
    const [first, ...rest] = errorText(err).split('\n');
    throw new LanguagePackError(first, rest);
  }
}

// -- the config file

interface ConfigFile {
  text: string | null;
  /** The parsed top-level object ({} when there is no file). */
  obj: Record<string, unknown>;
  /** The file's own `languages` list; undefined when the file has none (the default list is then in force). */
  languages: string[] | undefined;
}

function readConfigFile(ctx: Ctx): ConfigFile {
  const file = ctx.configFile as string;
  const text = readText(file);
  if (text === null || text.trim() === '') return { text, obj: {}, languages: undefined };
  let obj: unknown;
  try {
    obj = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (err) {
    throw new LanguagePackError(`${rel(ctx, file)} is not valid JSON: ${errorText(err)}`, ['fix the file by hand first; c4mp does not rewrite a config it cannot read']);
  }
  if (!isObject(obj)) throw new LanguagePackError(`${rel(ctx, file)} is not a JSON object`);
  const langs = obj.languages;
  if (langs !== undefined && (!Array.isArray(langs) || langs.some((l) => typeof l !== 'string'))) {
    throw new LanguagePackError(`${rel(ctx, file)}: languages must be an array of strings`);
  }
  return { text, obj, languages: langs as string[] | undefined };
}

const DEFAULT_LANGUAGES = ['typescript'];

/**
 * `before` (the config text, null = no file) with `languages` set to `list`. Every other key keeps its place and value.
 * The file's own layout is kept when the `languages` array can be replaced in place (one line stays one line, a
 * multi-line array keeps its indent); else the file is written as JSON with two-space indent.
 */
export function setConfigLanguages(before: string | null, list: string[]): string {
  const base = before === null || before.trim() === '' ? '{}' : before;
  const obj = JSON.parse(base.charCodeAt(0) === 0xfeff ? base.slice(1) : base) as Record<string, unknown>;
  const expected = JSON.stringify({ ...obj, languages: list });
  const re = /("languages"\s*:\s*)\[([^\]]*)\]/;
  const m = re.exec(base);
  if (m && obj.languages !== undefined) {
    let arr: string;
    if (m[2].includes('\n')) {
      const lines = m[2].split('\n');
      const indent = /^\s*/.exec(lines.find((l, i) => i > 0 && l.trim() !== '') ?? '')?.[0] ?? '    ';
      const closing = /^\s*/.exec(lines[lines.length - 1])?.[0] ?? '  ';
      arr = '[\n' + list.map((e) => `${indent}${JSON.stringify(e)}`).join(',\n') + '\n' + closing + ']';
    } else {
      arr = '[' + list.map((e) => JSON.stringify(e)).join(', ') + ']';
    }
    const after = base.slice(0, m.index) + m[1] + arr + base.slice(m.index + m[0].length);
    try {
      if (JSON.stringify(JSON.parse(after.charCodeAt(0) === 0xfeff ? after.slice(1) : after)) === expected) return after;
    } catch { /* fall through to the plain rewrite */ }
  }
  return JSON.stringify({ ...obj, languages: list }, null, 2) + '\n';
}

// -- text diff of one file (the dry run shows it)

/** A small unified-style diff of one file: the lines that differ with two lines of context; empty when equal. */
export function textDiff(label: string, before: string | null, after: string | null): string[] {
  if (before === after) return [];
  const a = before === null ? [] : before.replace(/\n$/, '').split('\n');
  const b = after === null ? [] : after.replace(/\n$/, '').split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const ctx = 2;
  const from = Math.max(0, start - ctx);
  const tail = Math.min(a.length - endA, ctx);
  const out = [`--- ${before === null ? '/dev/null' : label}`, `+++ ${after === null ? '/dev/null' : label}`];
  for (let i = from; i < start; i++) out.push(`  ${a[i]}`);
  for (let i = start; i < endA; i++) out.push(`- ${a[i]}`);
  for (let i = start; i < endB; i++) out.push(`+ ${b[i]}`);
  for (let i = 0; i < tail; i++) out.push(`  ${a[endA + i]}`);
  return out;
}

// -- the pack facts shown by `add`

export interface PackFacts {
  name: string;
  version: string;
  source: 'npm' | 'path';
  /** npm: the tarball's sha512 SRI; a path pack has none. */
  integrity: string | null;
  languages: string[];
  grammars: { name: string; sha256: string }[];
  /** `engines.c4mp` of the manifest. */
  engines: string;
  /** Bytes of the unpacked pack (npm) or of the files c4mp loads from it (path: main + grammars). */
  size: number;
  license: string | null;
  description: string | null;
  /** The folder holding the pack (the cache folder for npm). */
  dir: string;
  /** npm: the registry host and path (no credentials); null for a path pack. */
  registry: string | null;
  /** npm: true when the pack was already in the cache (no download). */
  fromCache: boolean;
}

export interface AddOptions {
  /** Never go online: the pack must be in the cache already. Default C4MP_OFFLINE=1. */
  offline?: boolean;
  npm?: NpmOptions;
  /** The running c4mp version manifests are checked against (tests); default PRODUCT_VERSION. */
  c4mpVersion?: string;
}

export interface AddPlan {
  spec: string;
  /** The config `languages` entry written (or already there). */
  entry: string;
  pack: PackFacts;
  /** The pack was locked before at another version/source: `from` -> `to` (`0.1.0` -> `0.2.0`); null for a new pack. */
  update: { from: string; to: string } | null;
  /** Nothing to write: config and lock already say exactly this. */
  noop: boolean;
  /** Notes for the user (a changed package under the same version, a path outside the project). */
  warnings: string[];
  /** The diff lines of config and lock (empty when noop). */
  changes: string[];
  configFile: string;
  lockFile: string;
  /** The files as they are now and as they would be left (only the ones that change). */
  files: FileChange[];
  project: ProjectPaths;
}

const SIZE_CAP = 50 * 1024 * 1024;
const kb = (n: number): string => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export const formatSize = kb;

function dirSize(dir: string): number {
  let total = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) total += dirSize(p);
    else if (ent.isFile()) total += fs.statSync(p).size;
  }
  return total;
}

/** Reads `c4mp-pack.json` of a fetched (npm) pack for the facts the lock does not hold. */
function manifestOf(dir: string): PackManifest {
  return JSON.parse(fs.readFileSync(path.join(dir, PACK_MANIFEST_FILE), 'utf8')) as PackManifest;
}

function factsOfNpm(f: FetchedPack, registry: string): PackFacts {
  const m = manifestOf(f.dir);
  return {
    name: f.name, version: f.version, source: 'npm', integrity: f.integrity, languages: f.languages,
    grammars: Object.entries(f.grammars).map(([name, sha]) => ({ name, sha256: sha })), engines: m.engines.c4mp,
    size: dirSize(f.dir), license: m.license ?? null, description: m.description ?? null, dir: f.dir, registry: f.fromCache ? null : registry, fromCache: f.fromCache,
  };
}

/** A local pack folder, checked without running any of its code: manifest valid for this c4mp, every grammar's sha256, the entry file there, size cap. */
function factsOfPath(dir: string, c4mpVersion: string): PackFacts {
  const manifestFile = path.join(dir, PACK_MANIFEST_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    throw new LanguagePackError(missing ? `${dir} is not a language pack: no ${PACK_MANIFEST_FILE}` : `cannot read ${manifestFile}: ${errorText(err)}`);
  }
  const problems = validatePackManifest(raw, manifestFile, { c4mpVersion });
  if (problems.length > 0) throw new LanguagePackError(`${dir}: ${PACK_MANIFEST_FILE} is not valid for this c4mp (${c4mpVersion})`, problems);
  const m = raw as PackManifest;
  let size = 0;
  const main = path.join(dir, m.main);
  try {
    size += fs.statSync(main).size;
  } catch {
    throw new LanguagePackError(`pack ${m.name} ${m.version}: its entry ${m.main} is missing in ${dir}`);
  }
  const grammars: PackFacts['grammars'] = [];
  const bad: string[] = [];
  for (const g of m.grammars) {
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(path.join(dir, g.file));
    } catch {
      bad.push(`grammar ${g.file}: the file is missing`);
      continue;
    }
    size += bytes.length;
    const sha = sha256(bytes);
    if (sha !== g.sha256) bad.push(`grammar ${path.basename(g.file)}: sha256 ${sha} differs from ${PACK_MANIFEST_FILE} (${g.sha256})`);
    grammars.push({ name: g.name, sha256: sha });
  }
  if (bad.length > 0) throw new LanguagePackError(`pack ${m.name} ${m.version}: its grammars do not match its manifest`, bad);
  if (size > SIZE_CAP) throw new LanguagePackError(`pack ${m.name} ${m.version}: ${kb(size)} is over the size cap of ${kb(SIZE_CAP)}`);
  return {
    name: m.name, version: m.version, source: 'path', integrity: null, languages: m.languages, grammars, engines: m.engines.c4mp, size,
    license: m.license ?? null, description: m.description ?? null, dir, registry: null, fromCache: false,
  };
}

function lockEntryOfPath(pack: PackFacts, folder: string): LockedLanguage {
  return { pack: pack.name, version: pack.version, source: `path:${folder}`, grammars: Object.fromEntries(pack.grammars.map((g) => [g.name, g.sha256])) };
}

const sameEntry = (a: LockedLanguage | undefined, b: LockedLanguage): boolean => a !== undefined && JSON.stringify(sortLock(a)) === JSON.stringify(sortLock(b));
const sortLock = (l: LockedLanguage): unknown => ({ ...l, grammars: Object.fromEntries(Object.keys(l.grammars).sort().map((k) => [k, l.grammars[k]])) });

const npmFailure = (err: unknown, spec: string): LanguagePackError => {
  if (err instanceof PackFetchError) {
    const hint = err.code === 'offline-missing' ? ['--offline (or C4MP_OFFLINE) is set: only a pack already in the cache can be added'] : [];
    return new LanguagePackError(`cannot add ${spec}: ${err.message}`, [`code: ${err.code}`, ...hint]);
  }
  return new LanguagePackError(`cannot add ${spec}: ${errorText(err)}`);
};

/**
 * Plans `c4mp languages add <spec>`: fetches the pack into the cache (npm; the cache is outside the project, a dry run
 * fills it too so the pack's name, size, grammars and engines can be shown), validates the manifest, verifies every
 * hash, checks the refusals and builds the new config and lock text. Writes nothing in the project.
 * Refused (LanguagePackError): a built-in id (LP-9a: not one that moves to a pack), an id another pack gives, an engines.c4mp this c4mp does not meet, a pack
 * over the size cap, a bad manifest or hash, an unreadable config or lock, offline with the pack not cached.
 */
export async function planAddLanguage(repoRoot: string, spec: string, opts: AddOptions = {}): Promise<AddPlan> {
  const ctx = contextOf(repoRoot, true);
  const project = ctx.project as ProjectPaths;
  const configFile = ctx.configFile as string;
  const lockFile = ctx.lockFile as string;
  const c4mpVersion = opts.c4mpVersion ?? PRODUCT_VERSION;
  const npmOpts: NpmOptions = { ...opts.npm, c4mpVersion, offline: opts.offline ?? opts.npm?.offline };
  const text = spec.trim();
  if (text === '') throw new LanguagePackError('give a pack spec: <id>, <id>@<range>, npm:<package>[@<version>] or path:<folder>');
  if (!isLanguageEntryForm(text) && !(text.startsWith('@') && !text.startsWith('@/'))) {
    throw new LanguagePackError(`'${text}' is not a pack spec`, ['use <id>, <id>@<range>, npm:<package>[@<version>] or path:<folder>']);
  }
  const config = readConfigFile(ctx);
  const { lock, text: lockBefore } = readLock(ctx);
  const warnings: string[] = [];

  let pack: PackFacts;
  let entry: string;
  let lockEntry: (id: string) => LockedLanguage;
  let wantId: string | null = null;
  if (text.startsWith('path:')) {
    const given = text.slice('path:'.length);
    if (given === '') throw new LanguagePackError('path: needs a folder: path:<folder> (relative to the folder holding .c4mp)');
    const abs = path.resolve(ctx.anchor, given);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new LanguagePackError(`pack folder not found: ${abs}`);
    const real = fs.realpathSync(abs);
    const inside = path.relative(fs.realpathSync(ctx.anchor), real);
    const folder = inside === '' ? '.' : !inside.startsWith('..') && !path.isAbsolute(inside) ? folderOf(inside) : folderOf(real);
    if (inside.startsWith('..') || path.isAbsolute(inside)) warnings.push(`the pack folder is outside the project: path:${folder} works on this machine only`);
    entry = `path:${folder}`;
    pack = factsOfPath(real, c4mpVersion);
    lockEntry = () => lockEntryOfPath(pack, folder);
  } else {
    let parsed;
    try {
      parsed = parsePackSpec(text);
    } catch (err) {
      throw npmFailure(err, text);
    }
    wantId = parsed.id;
    // LP-9a (b1200): a built-in id that moves to a pack can be added: the pack then replaces the built-in copy.
    if (parsed.id !== null && ((builtinLanguageIds().includes(parsed.id) && !movesToPack(parsed.id)) || parsed.id === FILE_ONLY_ID)) {
      throw new LanguagePackError(`'${parsed.id}' is ${parsed.id === FILE_ONLY_ID ? 'not a pack' : 'built in'}: nothing to add`, [
        parsed.id === FILE_ONLY_ID ? "'files' lists files without reading them; put it in the config languages" : `put '${parsed.id}' in the config languages (or --lang) to read it`,
      ]);
    }
    entry = parsed.id !== null ? parsed.id + (parsed.range !== null ? `@${parsed.range}` : '') : `npm:${parsed.name}${parsed.range !== null ? `@${parsed.range}` : ''}`;
    let fetched: FetchedPack;
    try {
      const resolved = await resolvePackSpec(text, npmOpts);
      fetched = await fetchPackToCache(resolved, npmOpts);
    } catch (err) {
      throw npmFailure(err, text);
    }
    pack = factsOfNpm(fetched, redactUrl(registryUrl(npmOpts)));
    lockEntry = () => lockEntryFor(fetched);
  }

  // Refusals that need the pack's declared ids.
  const refusals: string[] = [];
  for (const id of pack.languages) {
    if ((builtinLanguageIds().includes(id) && !movesToPack(id)) || id === FILE_ONLY_ID) refusals.push(`it declares '${id}', which is a built-in language of this c4mp`);
    const other = lock?.languages[id];
    if (other && other.pack !== pack.name) refusals.push(`two packs declare '${id}': ${other.pack} ${other.version} (${other.source}) is locked for it and ${pack.name} ${pack.version} (${entry}) would be too: run c4mp languages remove ${id} first`);
  }
  if (wantId !== null && !pack.languages.includes(wantId)) refusals.push(`it declares ${pack.languages.map((l) => `'${l}'`).join(', ')}, not '${wantId}'`);
  if (pack.size > SIZE_CAP) refusals.push(`${kb(pack.size)} is over the size cap of ${kb(SIZE_CAP)}`);
  if (refusals.length > 0) throw new LanguagePackError(`cannot add ${text}: pack ${pack.name} ${pack.version} refused`, refusals);

  // The new lock: this pack's ids set, ids it no longer declares dropped.
  const newLock: PackLock = { lockVersion: 1, languages: { ...(lock?.languages ?? {}) } };
  let previous: LockedLanguage | undefined;
  for (const [id, l] of Object.entries(newLock.languages)) {
    if (l.pack === pack.name) {
      previous ??= l;
      if (!pack.languages.includes(id)) delete newLock.languages[id];
    }
  }
  for (const id of pack.languages) newLock.languages[id] = lockEntry(id);
  let update: AddPlan['update'] = null;
  if (previous && (previous.version !== pack.version || previous.source !== newLock.languages[pack.languages[0]].source)) {
    update = { from: `${previous.version} (${previous.source})`, to: `${pack.version} (${newLock.languages[pack.languages[0]].source})` };
  }
  if (previous && previous.version === pack.version && previous.integrity !== undefined && pack.integrity !== null && previous.integrity !== pack.integrity) {
    warnings.push(`${pack.name} ${pack.version} was locked with a different integrity: the package was republished under the same version; check why before you keep it`);
  }

  // The new config list: entries standing for this pack are replaced by `entry` in place.
  const current = config.languages ?? DEFAULT_LANGUAGES;
  const ids = new Set(pack.languages);
  const lockedPaths = new Set<string>();
  for (const [id, l] of Object.entries(lock?.languages ?? {})) if (ids.has(id) && l.source.startsWith('path:')) lockedPaths.add(path.resolve(ctx.anchor, l.source.slice('path:'.length)));
  const standsForPack = (e: string): boolean => {
    if (e === entry) return true;
    if (e === FILE_ONLY_ID) return false;
    if (e.startsWith('path:')) return pack.source === 'path' ? path.resolve(ctx.anchor, e.slice(5)) === pack.dir : lockedPaths.has(path.resolve(ctx.anchor, e.slice(5)));
    if (e.startsWith('npm:')) return npmNameOfEntry(e) === pack.name;
    return ids.has(idOfEntry(e));
  };
  const list: string[] = [];
  let placed = false;
  for (const e of current) {
    if (standsForPack(e)) {
      if (!placed) list.push(entry);
      placed = true;
    } else if (!list.includes(e)) list.push(e);
  }
  if (!placed) list.push(entry);

  const sameConfig = config.languages !== undefined && JSON.stringify(list) === JSON.stringify(config.languages);
  const configAfter = sameConfig ? (config.text as string) : setConfigLanguages(config.text, list);
  const sameLock = lock !== null && formatPackLock(lock) === formatPackLock(newLock);
  const lockAfter = sameLock ? (lockBefore as string) : formatPackLock(newLock);
  const files: FileChange[] = [];
  if (configAfter !== config.text) files.push({ path: configFile, before: config.text, after: configAfter });
  if (lockAfter !== lockBefore) files.push({ path: lockFile, before: lockBefore, after: lockAfter });
  const changes = [
    ...textDiff(rel(ctx, configFile) as string, config.text, configAfter),
    ...textDiff(rel(ctx, lockFile) as string, lockBefore, lockAfter),
  ];
  return { spec: text, entry, pack, update, noop: files.length === 0, warnings, changes, configFile, lockFile, files, project };
}

/** Writes a plan (config and lock together). Throws LanguagePackError when a file changed since it was read or a write failed (everything is then put back). */
export function applyLanguageChange(project: ProjectPaths, files: FileChange[]): void {
  if (files.length === 0) return;
  ensureInternalDirFor(project, files[0].path);
  const verify = (file: string, text: string): string | null => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return `not valid JSON after the write: ${errorText(err)}`;
    }
    if (path.basename(file) === path.basename(packLockFile(project.internalDir))) {
      const problems = validatePackLock(parsed, file);
      return problems.length > 0 ? problems.join('; ') : null;
    }
    const langs = isObject(parsed) ? parsed.languages : undefined;
    if (!Array.isArray(langs) || langs.some((l) => typeof l !== 'string' || !isLanguageEntryForm(l))) return 'languages is not a list of language entries after the write';
    return null;
  };
  const res = commitFileSet(files, verify);
  if (!res.ok) {
    throw new LanguagePackError(
      res.reason === 'changed' ? `changed while it was being prepared, nothing written: ${res.detail}` : `rolled back, config and lock are as they were: ${res.detail}`,
      res.reason === 'changed' ? ['run the command again'] : [],
    );
  }
}

// -- remove

export interface RemovePlan {
  id: string;
  /** The pack that gives the id (lock), when known. */
  pack: string | null;
  /** The language ids removed with it. */
  ids: string[];
  /** The config entries dropped. */
  entries: string[];
  noop: false;
  changes: string[];
  configFile: string;
  lockFile: string;
  files: FileChange[];
  project: ProjectPaths;
}

/**
 * Plans `c4mp languages remove <id>`: drops the config entries and the lock entries of the pack that gives `id` (the
 * cache is kept). Refused: a built-in language, an id that is in neither config nor lock, the last language of the config.
 */
export function planRemoveLanguage(repoRoot: string, id: string): RemovePlan {
  const ctx = contextOf(repoRoot, true);
  const project = ctx.project as ProjectPaths;
  const configFile = ctx.configFile as string;
  const lockFile = ctx.lockFile as string;
  const want = id.trim();
  if (want === '') throw new LanguagePackError('give the language id to remove');
  // LP-9a: a built-in id that moves to a pack is removed like a pack when the lock pins one for it.
  const lockedPack = movesToPack(want) && readLock(ctx).lock?.languages[want] !== undefined;
  if ((builtinLanguageIds().includes(want) && !lockedPack) || want === FILE_ONLY_ID) {
    throw new LanguagePackError(`'${want}' is ${want === FILE_ONLY_ID ? 'not a pack' : 'built in'}: it is not a pack and cannot be removed`, [
      `to stop reading it, take '${want}' out of languages in ${rel(ctx, configFile)} by hand`,
    ]);
  }
  const config = readConfigFile(ctx);
  const { lock, text: lockBefore } = readLock(ctx);
  const locked = lock?.languages[want];
  const packName = locked?.pack ?? null;
  const source = locked?.source;
  const ids = lock ? Object.keys(lock.languages).filter((l) => locked && lock.languages[l].pack === locked.pack && lock.languages[l].source === locked.source) : [];
  const current = config.languages ?? DEFAULT_LANGUAGES;
  const stands = (e: string): boolean => {
    if (e === FILE_ONLY_ID) return false;
    if (e.startsWith('npm:')) return packName !== null && source === 'npm' && npmNameOfEntry(e) === packName;
    if (e.startsWith('path:')) return source !== undefined && source.startsWith('path:') && path.resolve(ctx.anchor, e.slice(5)) === path.resolve(ctx.anchor, source.slice(5));
    return idOfEntry(e) === want || ids.includes(idOfEntry(e));
  };
  const dropped = current.filter(stands);
  if (!locked && dropped.length === 0) {
    throw new LanguagePackError(`no language pack '${want}' in this project's config or lock`, [`c4mp languages list shows what is installed`]);
  }
  const remaining = current.filter((e) => !stands(e));
  if (remaining.length === 0) {
    throw new LanguagePackError(`cannot remove '${want}': it is the last language in the config`, ['a project needs at least one language; add another first']);
  }
  const newLock: PackLock = { lockVersion: 1, languages: { ...(lock?.languages ?? {}) } };
  for (const l of ids) delete newLock.languages[l];
  if (!locked) delete newLock.languages[want];

  const configAfter = dropped.length > 0 && config.languages !== undefined ? setConfigLanguages(config.text, remaining) : (config.text as string | null);
  const lockEmpty = Object.keys(newLock.languages).length === 0;
  const lockAfter = locked === undefined ? lockBefore : lockEmpty ? null : formatPackLock(newLock);
  const files: FileChange[] = [];
  if (configAfter !== config.text) files.push({ path: configFile, before: config.text, after: configAfter });
  if (lockAfter !== lockBefore) files.push({ path: lockFile, before: lockBefore, after: lockAfter });
  const changes = [...textDiff(rel(ctx, configFile) as string, config.text, configAfter), ...textDiff(rel(ctx, lockFile) as string, lockBefore, lockAfter)];
  return { id: want, pack: packName, ids: ids.length > 0 ? ids : [want], entries: dropped, noop: false, changes, configFile, lockFile, files, project };
}

// -- list and check (both read the project; neither writes)

export type PackStatus = 'loaded' | 'missing from cache' | 'not locked' | 'failed' | 'not configured';

export interface LanguageRow {
  id: string;
  source: 'builtin' | 'path' | 'npm';
  /** The pack's name; null for a built-in language. */
  pack: string | null;
  version: string | null;
  /** The config entry that names it; null when only the lock does (or for a built-in language the config does not name). */
  entry: string | null;
  configured: boolean;
  locked: boolean;
  status: PackStatus;
  /** Why, for every status but 'loaded'. */
  reason?: string;
  extensions: string[];
  grammars: { name: string; sha256: string }[];
  integrity?: string;
  /** LP-9a (b1200): set on a built-in language that moves to a pack in a later release (builtin.ts MOVING_TO_PACKS). */
  movesToPack?: true;
}

export interface ListResult {
  ok: true;
  command: 'languages list';
  repo: string;
  /** Config and lock, relative to the folder holding .c4mp; null when the project has no .c4mp yet. */
  configFile: string | null;
  lockFile: string | null;
  languages: LanguageRow[];
}

export interface ListOptions { npm?: NpmOptions; offline?: boolean; c4mpVersion?: string }

interface Inspection {
  entry: string | null;
  source: 'path' | 'npm';
  pack: string | null;
  version: string | null;
  integrity?: string;
  /** The ids it gives: the manifest's when read, else the lock's, else the entry's. */
  ids: string[];
  configured: boolean;
  locked: boolean;
  status: PackStatus;
  /** Every problem found (empty when loaded). */
  problems: string[];
  descriptors: LanguageDescriptor[];
  grammars: { name: string; sha256: string }[];
  dir: string | null;
}

interface Target { entry: string | null; kind: 'path' | 'npm'; dir?: string; name?: string; wantId?: string; lockIds?: string[] }

/** What a scan would load, as targets: each config entry that is not built in, then each locked pack no entry covers. */
function targetsOf(ctx: Ctx, entries: string[], lock: PackLock | null): { targets: Target[]; unresolved: Inspection[] } {
  const targets: Target[] = [];
  const unresolved: Inspection[] = [];
  const covered = new Set<string>();
  for (const entry of entries) {
    const src = resolvePackSource(entry, ctx.anchor, lock);
    if (src.kind === 'builtin' || src.kind === 'files') continue;
    if (src.kind === 'missing') {
      unresolved.push({ entry, source: 'npm', pack: null, version: null, ids: [idOfEntry(entry)], configured: true, locked: false, status: 'not locked', problems: [src.problem], descriptors: [], grammars: [], dir: null });
      continue;
    }
    if (src.kind === 'path') targets.push({ entry, kind: 'path', dir: src.dir, wantId: src.wantId });
    else targets.push({ entry, kind: 'npm', name: src.name, wantId: src.wantId });
  }
  for (const t of targets) {
    if (t.wantId) covered.add(t.wantId);
    if (t.kind === 'npm' && lock) for (const [id, l] of Object.entries(lock.languages)) if (l.source === 'npm' && l.pack === t.name) covered.add(id);
    if (t.kind === 'path' && t.dir && lock) for (const [id, l] of Object.entries(lock.languages)) if (l.source.startsWith('path:') && path.resolve(ctx.anchor, l.source.slice(5)) === t.dir) covered.add(id);
  }
  const seen = new Set<string>();
  for (const [id, l] of Object.entries(lock?.languages ?? {})) {
    if (covered.has(id)) continue;
    const key = `${l.pack}|${l.source}|${l.version}`;
    const lockIds = Object.keys(lock!.languages).filter((o) => lock!.languages[o].pack === l.pack && lock!.languages[o].source === l.source);
    if (seen.has(key)) continue;
    seen.add(key);
    if (l.source === 'npm') targets.push({ entry: null, kind: 'npm', name: l.pack, wantId: id, lockIds });
    else targets.push({ entry: null, kind: 'path', dir: path.resolve(ctx.anchor, l.source.slice(5)), wantId: id, lockIds });
  }
  return { targets, unresolved };
}

interface InspectOpts { offline: boolean; npm: NpmOptions; c4mpVersion: string }

function inspectTarget(ctx: Ctx, t: Target, lock: PackLock | null, o: InspectOpts): Inspection {
  const configured = t.entry !== null;
  const entryText = t.entry ?? (t.kind === 'npm' ? `npm:${t.name}` : `path:${folderOf(path.relative(ctx.anchor, t.dir as string))}`);
  const base: Inspection = {
    entry: t.entry, source: t.kind, pack: t.name ?? null, version: null, ids: t.wantId ? [t.wantId] : [], configured, locked: false,
    status: 'failed', problems: [], descriptors: [], grammars: [], dir: t.dir ?? null,
  };
  const fail = (...problems: string[]): Inspection => ({ ...base, status: 'failed', problems });
  const entries = [{ entry: entryText, ...(t.entry !== null && t.wantId !== undefined && !t.entry.startsWith('path:') && !t.entry.startsWith('npm:') && { wantId: t.wantId }) }];
  let dir: string;
  let origin: { source: 'npm'; integrity: string } | undefined;
  if (t.kind === 'path') {
    dir = t.dir as string;
    if (!fs.existsSync(dir)) return fail(`${entryText}: pack folder not found: ${dir}`);
    try {
      dir = fs.realpathSync(dir);
    } catch {
      return fail(`${entryText}: pack folder not found: ${dir}`);
    }
  } else {
    const ids = t.lockIds ?? (lock ? Object.keys(lock.languages).filter((id) => lock.languages[id].source === 'npm' && lock.languages[id].pack === t.name) : []);
    const pinned = (t.wantId ? lock?.languages[t.wantId] : undefined) ?? (ids[0] ? lock?.languages[ids[0]] : undefined);
    if (!pinned || pinned.source !== 'npm' || pinned.pack !== t.name) {
      const refusal = decidePackTrust({ entry: entryText, source: 'npm', named: 'config', pack: t.name as string, version: '?', languages: ids, grammars: {}, lock, integrity: null });
      return { ...base, ids: ids.length > 0 ? ids : base.ids, status: 'not locked', problems: [refusal ?? `${entryText}: not pinned in the lock file: run c4mp languages add ${entryText}`] };
    }
    base.version = pinned.version;
    base.integrity = pinned.integrity;
    base.locked = true;
    base.ids = ids;
    let cacheDir: string;
    try {
      cacheDir = o.npm.cacheDir ?? packCacheDir(o.npm.env ?? process.env);
    } catch (err) {
      return fail(`${entryText}: ${errorText(err)}`);
    }
    dir = packCachePath(cacheDir, t.name as string, pinned.version);
    base.dir = dir;
    if (!fs.existsSync(dir)) {
      return { ...base, status: 'missing from cache', problems: [`pack ${t.name} ${pinned.version} is not in the cache (${dir})${o.offline ? ' and the network is off' : ''}: run c4mp languages add ${entryText} (a scan downloads it when online)`] };
    }
    let verified: FetchedPack;
    try {
      verified = verifyCachedPack(dir, { name: t.name, version: pinned.version, integrity: pinned.integrity, c4mpVersion: o.c4mpVersion });
    } catch (err) {
      return fail(errorText(err));
    }
    origin = { source: 'npm', integrity: verified.integrity };
    base.grammars = Object.entries(verified.grammars).map(([name, sha]) => ({ name, sha256: sha }));
  }

  // Manifest (path packs read it here; npm packs were verified above).
  let manifest: PackManifest;
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(dir, PACK_MANIFEST_FILE), 'utf8'));
    const problems = validatePackManifest(raw, path.join(dir, PACK_MANIFEST_FILE), { c4mpVersion: o.c4mpVersion });
    if (problems.length > 0) return fail(...problems.map((p) => `${entryText}: ${p}`));
    manifest = raw as PackManifest;
  } catch (err) {
    return fail(`${entryText}: cannot read ${PACK_MANIFEST_FILE} in ${dir}: ${errorText(err)}`);
  }
  base.pack = manifest.name;
  base.version = manifest.version;
  base.ids = manifest.languages;
  base.grammars = manifest.grammars.map((g) => ({ name: g.name, sha256: g.sha256 }));
  const lockedAll = lock !== null && manifest.languages.every((id) => lock.languages[id]?.pack === manifest.name && lock.languages[id]?.version === manifest.version);
  base.locked = lockedAll;
  const problems: string[] = [];
  if (lock) {
    const extra = Object.keys(lock.languages).filter((id) => lock.languages[id].pack === manifest.name && !manifest.languages.includes(id));
    if (extra.length > 0) problems.push(`pack ${manifest.name} ${manifest.version}: the lock file lists ${extra.map((e) => `'${e}'`).join(', ')}, the pack declares ${manifest.languages.map((e) => `'${e}'`).join(', ')}`);
  }
  if (lock && !lockedAll && t.kind === 'path') {
    const refusal = decidePackTrust({
      entry: entryText, source: 'path', named: 'config', pack: manifest.name, version: manifest.version, languages: manifest.languages,
      grammars: Object.fromEntries(manifest.grammars.map((g) => [g.name, g.sha256])), lock,
    });
    return { ...base, status: 'not locked', problems: [refusal ?? `${entryText}: not in the lock file: run c4mp languages add ${entryText}`] };
  }
  const res = loadPackFromDir(dir, entries, lock, o.c4mpVersion, origin);
  if ('problems' in res) return { ...base, status: 'failed', problems: [...problems, ...res.problems] };
  return { ...base, status: problems.length > 0 ? 'failed' : configured ? 'loaded' : 'not configured', problems, descriptors: res.descriptors };
}

function npmOptsOf(o: { npm?: NpmOptions; offline?: boolean; c4mpVersion?: string }): InspectOpts {
  const npm = { ...o.npm };
  const offline = o.offline ?? isOffline(npm);
  return { offline, npm: { ...npm, offline }, c4mpVersion: o.c4mpVersion ?? npm.c4mpVersion ?? PRODUCT_VERSION };
}

function configEntries(ctx: Ctx): string[] {
  try {
    return loadConfig(ctx.repoRoot, {}, configOptsFor(ctx.repoRoot)).languages;
  } catch (err) {
    throw new LanguagePackError(errorText(err).split('\n')[0], errorText(err).split('\n').slice(1));
  }
}

/** The wasm files of the built-in languages with their sha256 (best effort: a file that cannot be read has no row). */
function builtinGrammars(d: LanguageDescriptor): { name: string; sha256: string }[] {
  const out: { name: string; sha256: string }[] = [];
  for (const name of [...new Set(d.smoke.map((s) => s.grammar))]) {
    try {
      out.push({ name, sha256: sha256(fs.readFileSync(path.join(grammarsDir(), `${name}.wasm`))) });
    } catch {
      // not readable here: no hash shown
    }
  }
  return out;
}

const rowsOf = (i: Inspection): LanguageRow[] => {
  const exts = new Map<string, string[]>();
  for (const d of i.descriptors) exts.set(d.id, d.extensions);
  const ids = i.ids.length > 0 ? i.ids : [i.pack ?? i.entry ?? '?'];
  return ids.map((id) => ({
    id, source: i.source, pack: i.pack, version: i.version, entry: i.entry, configured: i.configured, locked: i.locked, status: i.status,
    ...(i.status !== 'loaded' && i.problems.length > 0 && { reason: i.problems.join('; ') }),
    extensions: exts.get(id) ?? [], grammars: i.grammars, ...(i.integrity !== undefined && { integrity: i.integrity }),
  }));
};

/** Every language this project can see: built-in ones, configured packs and locked packs, with the status of each. Writes nothing. */
export function listLanguages(repoRoot: string, opts: ListOptions = {}): ListResult {
  const ctx = contextOf(repoRoot, false);
  const { lock } = readLock(ctx);
  const entries = configEntries(ctx);
  const o = npmOptsOf(opts);
  const { targets, unresolved } = targetsOf(ctx, entries, lock);
  const rows: LanguageRow[] = [];
  const named = new Set(entries.map(idOfEntry));
  const packRows = [...targets.flatMap((t) => rowsOf(inspectTarget(ctx, t, lock, o))), ...unresolved.flatMap(rowsOf)];
  // LP-9a (b1200): a pack for a built-in id that moves to a pack replaces the built-in copy: no built-in row for it.
  const replaced = new Set(packRows.filter((r) => r.source !== 'builtin' && movesToPack(r.id) && r.configured).map((r) => r.id));
  for (const d of activeRegistry().descriptors) {
    if (d.pack || replaced.has(d.id)) continue;
    rows.push({
      id: d.id, source: 'builtin', pack: null, version: null, entry: named.has(d.id) ? d.id : null, configured: named.has(d.id), locked: false,
      status: 'loaded', extensions: d.extensions, grammars: builtinGrammars(d), ...(movesToPack(d.id) && { movesToPack: true as const }),
    });
  }
  rows.push(...packRows);
  return { ok: true, command: 'languages list', repo: ctx.repoRoot, configFile: rel(ctx, ctx.configFile), lockFile: rel(ctx, ctx.lockFile), languages: rows };
}

export interface PackCheck {
  /** Pack name (or the entry when the pack is not known). */
  pack: string;
  version: string | null;
  source: 'path' | 'npm';
  entry: string | null;
  languages: string[];
  configured: boolean;
  ok: boolean;
  status: PackStatus;
  /** Why it failed, one text per problem; empty when ok. */
  problems: string[];
}

export interface CheckResult {
  ok: boolean;
  command: 'languages check';
  repo: string;
  offline: boolean;
  packs: PackCheck[];
}

export interface CheckOptions extends ListOptions { }

/**
 * `c4mp languages check`: every configured or locked pack end to end: in the cache, integrity equals the lock, manifest valid
 * for this c4mp, grammar sha256 equal to manifest and lock, the pack loads (its code runs, as in a scan), the ids it
 * declares equal the lock's, and its smoke snippets parse. A pack missing from the cache is downloaded as a scan would
 * (integrity-verified) unless offline. Never throws for a bad pack: that is a row with `ok: false`.
 */
export async function checkLanguagePacks(repoRoot: string, opts: CheckOptions = {}): Promise<CheckResult> {
  const ctx = contextOf(repoRoot, false);
  const { lock } = readLock(ctx);
  const entries = configEntries(ctx);
  const o = npmOptsOf(opts);
  const { targets, unresolved } = targetsOf(ctx, entries, lock);
  const out: PackCheck[] = [];
  const fetchProblems = new Map<Target, string>();
  if (!o.offline) {
    for (const t of targets) {
      if (t.kind !== 'npm' || !lock) continue;
      const pinned = (t.wantId ? lock.languages[t.wantId] : undefined) ?? Object.values(lock.languages).find((l) => l.source === 'npm' && l.pack === t.name);
      if (!pinned || pinned.source !== 'npm') continue;
      let dir: string;
      try {
        dir = packCachePath(o.npm.cacheDir ?? packCacheDir(o.npm.env ?? process.env), t.name as string, pinned.version);
      } catch {
        continue;
      }
      if (fs.existsSync(dir)) continue;
      try {
        await fetchPackToCache({ name: t.name as string, version: pinned.version, integrity: pinned.integrity, id: t.wantId }, o.npm);
      } catch (err) {
        fetchProblems.set(t, errorText(err));
      }
    }
  }
  const inspections = [...targets.map((t) => ({ t, i: inspectTarget(ctx, t, lock, o) })), ...unresolved.map((i) => ({ t: null, i }))];
  for (const { t, i } of inspections) {
    const problems = [...i.problems];
    const fetchProblem = t ? fetchProblems.get(t) : undefined;
    if (fetchProblem) problems.splice(0, problems.length, fetchProblem);
    let status = i.status;
    if (problems.length === 0 && i.descriptors.length > 0) {
      const tag = `pack ${i.pack} ${i.version}`;
      for (const d of i.descriptors) for (const row of smokeChecks(d, () => tag)) if (!row.ok) problems.push(`${tag}: ${row.label} does not parse: ${row.error}`);
      if (problems.length > 0) status = 'failed';
    }
    if (fetchProblem) status = 'failed';
    // A pack nothing in the config names is reported, but it is not a failure of the project.
    const ok = status === 'loaded' || status === 'not configured';
    out.push({
      pack: i.pack ?? i.entry ?? '?', version: i.version, source: i.source, entry: i.entry, languages: i.ids, configured: i.configured, ok, status,
      problems: ok ? [] : problems,
    });
  }
  return { ok: out.every((p) => p.ok), command: 'languages check', repo: ctx.repoRoot, offline: o.offline, packs: out };
}
