import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { FILE_ONLY_ID, PRODUCT_VERSION } from '../../constants';
import { log } from '../../log';
import { builtinLanguageIds, ensureLanguagesReady, movesToPack } from '../builtin';
import { defineLanguage, type LanguageDescriptor, type LanguageSpec } from '../define';
import {
  createPackHost, isSemverRange, PACK_API_VERSION, PACK_MANIFEST_FILE, satisfiesRange, validatePackManifest, type GrammarHandle, type LanguagePack, type PackManifest,
} from '../packApi';
import { recordLanguageEntry, registerLanguages } from '../registry';
import { loadGrammarWasm } from '../webTreeSitter';
import { readPackLock, type PackLock } from './lock';
import { fetchPackToCache, isOffline, PackFetchError, type NpmOptions } from './npm';
import { decidePackTrust } from './trust';

// Phase 39 LP-4a (b1056): the pack loader (PHASE_39_PLAN section 5, coupling rows C16, C18). Every entry point awaits
// prepareLanguages(config languages) once before the first scan: the CLI preAction hook (so `mcp` and `serve` too),
// through services/languageCheck.ts. It starts the tree-sitter runtime, registers the built-in languages, then
// resolves each config entry in the order built-in -> local path -> npm and registers the packs it loads.
// npm packs (LP-4b, b1057; npm.ts): an entry that resolves to npm loads only when the lock pins it (trust.ts, asked before
// any download). The pinned version is taken from the cache when it is there and verifies; else it is downloaded
// (integrity-checked against the lock, one stderr line) unless offline, which is an error naming the pack and the cache
// path. An npm entry that the lock does not pin is refused: nothing is fetched. Then it is loaded like a local pack.
//
// Checks, all before any pack code runs (except the last two): the folder holds c4mp-pack.json; the manifest is valid
// for this c4mp (packApi.ts validatePackManifest: apiVersion, engines.c4mp); it declares the id the config asks for;
// every grammar wasm has the manifest's sha256 and is valid WebAssembly (b1093); the trust policy (lock); then the
// entry's apiVersion and the ids its create() returns equal the manifest's. Problems of all entries are collected and thrown once (PackLoadError),
// each naming the pack and the next step; nothing is registered then. A pack that does not load is never skipped, unless
// the caller asks for it (b1223 skipUnavailable, `c4mp lsp` only): then that entry is left out and listed.

export interface PrepareLanguagesOptions {
  /** The project's anchor (the folder holding `.c4mp`, else the repo folder): `path:` folders resolve against it. */
  anchor: string;
  /** The project's lock file (`.c4mp/languages.lock.json`); omitted or null: the project has none. */
  lockFile?: string | null;
  /** Never go online (a locked npm pack missing from the cache is then an error); default C4MP_OFFLINE=1. */
  offline?: boolean;
  /** npm source settings (registry, cache folder, timeout, fetch function, note); tests and `c4mp languages`. */
  npm?: NpmOptions;
  /** The running c4mp version manifests are checked against (tests); default PRODUCT_VERSION. */
  c4mpVersion?: string;
  /**
   * b1223: leave out an entry that is not installed or whose pack does not load, instead of throwing; the other entries
   * load as usual and the result's `skipped` lists each one left out. A broken lock file still throws. Default false
   * (every command but `c4mp lsp`).
   */
  skipUnavailable?: boolean;
}

/** One config entry prepareLanguages left out (skipUnavailable): the entry as written and its problem(s), `; `-joined. */
export interface SkippedLanguage {
  entry: string;
  problem: string;
}

/** A pack loaded into this process. */
export interface LoadedPack {
  name: string;
  version: string;
  /** The pack folder (real path). */
  dir: string;
  source: 'path' | 'npm';
  /** npm only: the tarball's sha512 SRI the pack was verified against. */
  integrity?: string;
  /** The language ids it declares, in manifest order. */
  languages: string[];
}

export interface PreparedLanguages {
  /** The language ids the entries stand for, in entry order, repeats removed (what the scan reads). */
  languages: string[];
  /** The packs loaded by this call (not those an earlier call loaded). */
  packs: LoadedPack[];
  /** The entries left out (skipUnavailable), in entry order; empty otherwise. */
  skipped: SkippedLanguage[];
}

/** Every problem of one prepareLanguages call, one per line in `message`. */
export class PackLoadError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join('\n'));
    this.name = 'PackLoadError';
  }
}

/** Where one config entry points (resolvePackSource). */
export type PackSource =
  | { kind: 'builtin'; entry: string; id: string }
  | { kind: 'files'; entry: string }
  | { kind: 'path'; entry: string; dir: string; wantId?: string }
  | { kind: 'npm'; entry: string; name: string; wantId?: string }
  | { kind: 'missing'; entry: string; problem: string };

/** The `<id>` of `<id>` or `<id>@<range>`. */
function idOf(entry: string): string {
  const at = entry.indexOf('@');
  return at > 0 ? entry.slice(0, at) : entry;
}

/** The package name of `npm:<name>[@<version>]` (a scoped name keeps its leading `@scope/`). */
function npmNameOf(spec: string): string {
  const at = spec.indexOf('@', 1);
  return at > 0 ? spec.slice(0, at) : spec;
}

/**
 * Where a config entry points, in resolution order built-in -> local path -> npm: `files` and the built-in ids (also
 * `<id>@<range>`: the built-in wins) are built in; `path:<folder>` is that folder (relative to the anchor);
 * `npm:<name>` is npm; a bare id that is not built in is what the lock says (`path:` or npm), else not installed.
 * LP-9a (b1200): a built-in id that moves to a pack (builtin.ts MOVING_TO_PACKS) is what the lock says when the lock
 * pins it (`c4mp languages add <id>`): the installed pack wins over the built-in copy.
 */
export function resolvePackSource(entry: string, anchor: string, lock: PackLock | null): PackSource {
  if (entry === FILE_ONLY_ID) return { kind: 'files', entry };
  if (entry.startsWith('path:')) return { kind: 'path', entry, dir: path.resolve(anchor, entry.slice('path:'.length)) };
  if (entry.startsWith('npm:')) return { kind: 'npm', entry, name: npmNameOf(entry.slice('npm:'.length)) };
  const id = idOf(entry);
  const locked = lock?.languages[id];
  if (builtinLanguageIds().includes(id) && !(locked && movesToPack(id))) return { kind: 'builtin', entry, id };
  if (locked?.source.startsWith('path:')) {
    return { kind: 'path', entry, dir: path.resolve(anchor, locked.source.slice('path:'.length)), wantId: id };
  }
  if (locked) return { kind: 'npm', entry, name: locked.pack, wantId: id };
  return { kind: 'missing', entry, problem: missingLanguageProblem(id) };
}

/**
 * The problem of a language that is neither built in nor locked. It points at a pack folder, not at
 * `c4mp languages add <id>`: no c4mp pack is on npm yet, so that answers 404. Put the id back once they are published.
 */
export function missingLanguageProblem(id: string): string {
  return `language '${id}' is not installed: add its pack with c4mp languages add path:<folder> (the c4mp packs are not on npm yet)`;
}

const sha256 = (bytes: Uint8Array): string => crypto.createHash('sha256').update(bytes).digest('hex');

/** Where a pack folder came from when it is not a plain local folder: the npm cache (its verified tarball integrity). */
export interface PackOrigin { source: 'npm'; integrity: string }

/** One pack folder to load, with every entry that pointed at it; `at`: the place of the first such entry. */
interface PathCandidate { dir: string; at: number; entries: { entry: string; wantId?: string }[]; origin?: PackOrigin }

/** What loadPackFromDir returns: the pack and its descriptors (registered by the caller), or the problems. */
type PackLoad = { pack: LoadedPack; descriptors: LanguageDescriptor[] } | { problems: string[] };

/**
 * Reads, checks and runs one pack folder (see the file comment for the order). `entries`: the config entries that
 * named it (the first is used in messages; each `wantId` must be declared). Never registers anything.
 */
export function loadPackFromDir(
  dir: string, entries: { entry: string; wantId?: string }[], lock: PackLock | null, c4mpVersion: string = PRODUCT_VERSION,
  origin?: PackOrigin,
): PackLoad {
  const entry = entries[0].entry;
  const manifestFile = path.join(dir, PACK_MANIFEST_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code === 'ENOENT') return { problems: [`${entry}: no ${PACK_MANIFEST_FILE} in ${dir}: not a language pack`] };
    return { problems: [`${entry}: cannot read ${manifestFile}: ${e.message}`] };
  }
  const problems = validatePackManifest(raw, manifestFile, { c4mpVersion });
  if (problems.length > 0) {
    // The API mismatch in the plan's words, when name and version are readable.
    const m = raw as Partial<PackManifest>;
    return {
      problems: problems.map((p) => {
        const api = /: apiVersion needs pack API (\d+), this c4mp has (\d+) \((.+)\)$/.exec(p);
        return api && typeof m.name === 'string' && typeof m.version === 'string'
          ? `pack ${m.name} ${m.version} needs pack API ${api[1]}, this c4mp has ${api[2]} (${api[3]})`
          : p;
      }),
    };
  }
  const manifest = raw as PackManifest;
  const who = `pack ${manifest.name} ${manifest.version}`;

  const wrongId = entries.find((e) => e.wantId !== undefined && !manifest.languages.includes(e.wantId));
  if (wrongId) {
    return { problems: [`${who} declares ${manifest.languages.map((l) => `'${l}'`).join(', ')} but config asks for '${wrongId.wantId}'`] };
  }

  // Grammar bytes, checked against the manifest; kept to load on the first parse (no second read).
  const bytes: Record<string, Uint8Array> = {};
  const hashes: Record<string, string> = {};
  for (const g of manifest.grammars) {
    const file = path.join(dir, g.file);
    try {
      bytes[g.name] = fs.readFileSync(file);
    } catch (err) {
      problems.push(`${who} grammar ${g.file}: cannot read ${file}: ${(err as Error).message}`);
      continue;
    }
    hashes[g.name] = sha256(bytes[g.name]);
    if (hashes[g.name] !== g.sha256) problems.push(`${who} grammar ${path.basename(g.file)}: sha256 differs from ${PACK_MANIFEST_FILE}`);
    // b1093: the hash only proves the bytes are the ones the manifest names; they must also be WebAssembly that
    // compiles, else every parse fails later (a scan with no file, a check that prints []). Checked here, no code runs.
    // b1215: validate is the full check, function bodies included (a broken body or a type error in one is refused,
    // not left to V8's lazy compile), and cheap: a grammar is a dozen functions and its parse tables, so ~0.2 ms on the
    // 3.4 MB cpp grammar. What it cannot see: wrong bytes in the data (parse tables) of valid WebAssembly.
    else if (!WebAssembly.validate(bytes[g.name] as Uint8Array<ArrayBuffer>)) {
      problems.push(`${who} grammar ${path.basename(g.file)}: not a valid WebAssembly module (it matches the sha256 in ${PACK_MANIFEST_FILE} but cannot compile): rebuild the grammar or reinstall the pack`);
    }
  }
  if (problems.length > 0) return { problems };

  const refusal = decidePackTrust({
    entry, source: origin?.source ?? 'path', named: 'config', pack: manifest.name, version: manifest.version,
    languages: manifest.languages, grammars: hashes, lock, integrity: origin?.integrity ?? null,
  });
  if (refusal) return { problems: [refusal] };

  // From here on the pack's own code runs.
  const mainFile = path.join(dir, manifest.main);
  let pack: LanguagePack;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(mainFile) as LanguagePack | { default: LanguagePack };
    pack = 'default' in mod && mod.default ? mod.default : (mod as LanguagePack);
  } catch (err) {
    return { problems: [`${who}: cannot load its entry ${manifest.main}: ${(err as Error).message}`] };
  }
  if (!pack || typeof pack.create !== 'function') return { problems: [`${who}: its entry ${manifest.main} exports no create(host)`] };
  if (pack.apiVersion !== manifest.apiVersion) {
    return { problems: [`${who}: its entry ${manifest.main} says pack API ${String(pack.apiVersion)}, ${PACK_MANIFEST_FILE} says ${manifest.apiVersion}`] };
  }

  const handles: Record<string, GrammarHandle> = {};
  for (const name of Object.keys(bytes)) {
    let grammar: unknown = null;
    handles[name] = () => (grammar ??= loadGrammarWasm(bytes[name]));
  }
  let specs: LanguageSpec[];
  try {
    specs = pack.create(createPackHost(handles));
  } catch (err) {
    return { problems: [`${who}: create() failed: ${(err as Error).message}`] };
  }
  if (!Array.isArray(specs)) return { problems: [`${who}: create() must return a list of language specs`] };
  const ids = specs.map((s) => s?.id);
  if (ids.length !== manifest.languages.length || !manifest.languages.every((id) => ids.includes(id))) {
    return { problems: [`${who}: create() returned ${JSON.stringify(ids)} but ${PACK_MANIFEST_FILE} declares ${JSON.stringify(manifest.languages)}`] };
  }
  const tag = `${manifest.name}@${manifest.version}`;
  const descriptors: LanguageDescriptor[] = [];
  for (const spec of specs) {
    try {
      descriptors.push({ ...defineLanguage(spec), pack: tag });
    } catch (err) {
      return { problems: [`${who}: ${(err as Error).message}`] };
    }
  }
  return {
    pack: {
      name: manifest.name, version: manifest.version, dir, source: origin?.source ?? 'path', languages: manifest.languages,
      ...(origin && { integrity: origin.integrity }),
    },
    descriptors,
  };
}

/** The range of an entry (`python@^1.2`, `npm:@c4mp/lang-x@1.0.0`), or null. */
function rangeOf(entry: string): string | null {
  const spec = entry.startsWith('npm:') ? entry.slice(4) : entry;
  const at = spec.indexOf('@', 1);
  return at > 0 && at < spec.length - 1 ? spec.slice(at + 1) : null;
}

/**
 * One npm entry -> the verified pack folder in the cache, or the problem. The trust policy is asked BEFORE anything is
 * fetched (an unlocked pack is never downloaded); the version is exactly the lock's; the lock's integrity must match.
 */
async function resolveNpmEntry(
  src: Extract<PackSource, { kind: 'npm' }>, lock: PackLock | null, npmOpts: NpmOptions,
): Promise<{ dir: string; integrity: string } | { problem: string }> {
  const pinnedIds = lock ? Object.keys(lock.languages).filter((id) => lock.languages[id].source === 'npm' && lock.languages[id].pack === src.name) : [];
  const ids = src.wantId !== undefined ? [src.wantId] : pinnedIds;
  const pinned = lock && ids.length > 0 ? lock.languages[ids[0]] : undefined;
  const refusal = decidePackTrust({
    entry: src.entry, source: 'npm', named: 'config', pack: src.name, version: pinned?.version ?? '?',
    languages: ids, grammars: {}, lock, integrity: null,
  });
  if (refusal) return { problem: refusal };
  if (!pinned?.integrity) return { problem: `${src.entry}: not pinned with an integrity in the lock file: run c4mp languages add ${src.entry}` };
  const range = rangeOf(src.entry);
  if (range !== null && isSemverRange(range) && !satisfiesRange(pinned.version, range)) {
    return { problem: `${src.entry}: the lock file pins ${src.name} ${pinned.version}, which is not ${range}: run c4mp languages add ${src.entry} to change it` };
  }
  try {
    const got = await fetchPackToCache(
      { name: src.name, version: pinned.version, integrity: pinned.integrity, id: ids[0] },
      { ...npmOpts, offline: npmOpts.offline ?? isOffline(npmOpts) },
    );
    return { dir: got.dir, integrity: got.integrity };
  } catch (err) {
    if (err instanceof PackFetchError) return { problem: `${src.entry}: ${err.message}` };
    throw err;
  }
}

/** Packs loaded by earlier calls in this process (module state), by real folder: a second call does not load again. */
const loaded = new Map<string, LoadedPack>();
/** Language id -> the entry (or BUILTIN_OWNER) that registered it, for the two-packs refusal. */
const owners = new Map<string, string>();
const BUILTIN_OWNER = 'the built-in language';
/** b1223: the entries the latest prepareLanguages call left out (skipUnavailable); read by skippedLanguages. */
let lastSkipped: SkippedLanguage[] = [];

/**
 * b1223: the entries the latest prepareLanguages call of this process left out (skipUnavailable), in entry order; empty
 * when it skipped none or was not called. How `c4mp lsp` learns what the CLI preAction skipped.
 */
export function skippedLanguages(): SkippedLanguage[] {
  return lastSkipped.map((s) => ({ ...s }));
}

/**
 * Makes the languages of these config entries ready, once per process before the first scan: starts the tree-sitter
 * runtime, registers the built-in languages, loads and registers each pack an entry names (see the file comment), and
 * records which ids each entry stands for (registry.ts recordLanguageEntry; config.ts hands those ids to the scan).
 * Throws PackLoadError with every problem of every entry; nothing new is registered then. With `skipUnavailable`
 * (b1223) an entry with a problem is left out instead: it is recorded as standing for no language, listed in
 * `skipped`, and the other entries load (a broken lock file still throws). Calling it again with entries already
 * prepared does nothing more.
 */
export async function prepareLanguages(entries: readonly string[], opts: PrepareLanguagesOptions): Promise<PreparedLanguages> {
  await ensureLanguagesReady();
  for (const id of builtinLanguageIds()) if (!owners.has(id)) owners.set(id, BUILTIN_OWNER);
  lastSkipped = [];

  // Each problem with the place of its entry (reported in entry order) and the entries it stops (skipUnavailable).
  const found: { at: number; text: string; entries: string[] }[] = [];
  let lock: PackLock | null = null;
  // LP-9a: an id that moves to a pack is not "only built in": the lock may pin a pack for it.
  const isBuiltin = (e: string): boolean => !e.startsWith('path:') && !e.startsWith('npm:') && builtinLanguageIds().includes(idOf(e)) && !movesToPack(idOf(e));
  // The lock is read only when an entry may need it (a pack entry); a broken lock is a problem, never "no lock".
  // It is no one entry's problem: it throws even with skipUnavailable.
  const needsLock = entries.some((e) => e !== FILE_ONLY_ID && !isBuiltin(e));
  if (needsLock && opts.lockFile) {
    try {
      lock = readPackLock(opts.lockFile);
    } catch (err) {
      throw new PackLoadError([(err as Error).message]);
    }
  }

  const entryIds = new Map<string, string[]>();
  const candidates = new Map<string, PathCandidate>();
  const npmEntries: { at: number; src: Extract<PackSource, { kind: 'npm' }> }[] = [];
  entries.forEach((entry, at) => {
    const problem = (text: string): void => { found.push({ at, text, entries: [entry] }); };
    const src = resolvePackSource(entry, opts.anchor, lock);
    switch (src.kind) {
      case 'files': entryIds.set(entry, [FILE_ONLY_ID]); break;
      case 'builtin': entryIds.set(entry, [src.id]); break;
      case 'missing': problem(src.problem); break;
      case 'npm': npmEntries.push({ at, src }); break;
      case 'path': {
        let dir: string;
        try {
          dir = fs.realpathSync(src.dir);
        } catch {
          problem(`${entry}: pack folder not found: ${src.dir}`);
          break;
        }
        const c = candidates.get(dir) ?? { dir, at, entries: [] };
        c.entries.push({ entry, ...(src.wantId !== undefined && { wantId: src.wantId }) });
        candidates.set(dir, c);
        break;
      }
    }
  });

  for (const { at, src } of npmEntries) {
    const problem = (text: string): void => { found.push({ at, text, entries: [src.entry] }); };
    const got = await resolveNpmEntry(src, lock, { ...opts.npm, offline: opts.offline ?? opts.npm?.offline, c4mpVersion: opts.c4mpVersion ?? opts.npm?.c4mpVersion });
    if ('problem' in got) { problem(got.problem); continue; }
    let dir: string;
    try {
      dir = fs.realpathSync(got.dir);
    } catch {
      problem(`${src.entry}: pack folder not found: ${got.dir}`);
      continue;
    }
    const c = candidates.get(dir) ?? { dir, at, entries: [], origin: { source: 'npm' as const, integrity: got.integrity } };
    c.entries.push({ entry: src.entry, ...(src.wantId !== undefined && { wantId: src.wantId }) });
    candidates.set(dir, c);
  }

  const newPacks: LoadedPack[] = [];
  const newDescriptors: LanguageDescriptor[] = [];
  const newOwners = new Map<string, string>();
  for (const c of candidates.values()) {
    // A problem of a pack folder stops every entry that named it.
    const problem = (text: string): void => { found.push({ at: c.at, text, entries: c.entries.map((e) => e.entry) }); };
    const done = loaded.get(c.dir);
    let pack: LoadedPack;
    if (done) {
      const wrong = c.entries.find((e) => e.wantId !== undefined && !done.languages.includes(e.wantId));
      if (wrong) {
        problem(`pack ${done.name} ${done.version} declares ${done.languages.map((l) => `'${l}'`).join(', ')} but config asks for '${wrong.wantId}'`);
        continue;
      }
      pack = done;
    } else {
      const res = loadPackFromDir(c.dir, c.entries, lock, opts.c4mpVersion, c.origin);
      if ('problems' in res) { res.problems.forEach(problem); continue; }
      pack = res.pack;
      // LP-9a (b1200): a pack for a built-in id that moves to a pack replaces the built-in copy (registry.ts).
      const takenBy = (id: string): string | undefined => {
        const other = newOwners.get(id) ?? owners.get(id);
        return other === BUILTIN_OWNER && movesToPack(id) ? undefined : other;
      };
      const taken = pack.languages.filter((id) => takenBy(id) !== undefined);
      for (const id of taken) problem(`two packs declare '${id}': ${c.entries[0].entry} and ${takenBy(id)}`);
      // b1223: a pack with a taken id is not registered (skipUnavailable leaves its entries out).
      if (taken.length > 0) continue;
      for (const id of pack.languages) newOwners.set(id, c.entries[0].entry);
      newPacks.push(pack);
      newDescriptors.push(...res.descriptors);
    }
    for (const e of c.entries) entryIds.set(e.entry, e.wantId !== undefined ? [e.wantId] : pack.languages);
  }

  if (found.length > 0) {
    found.sort((a, b) => a.at - b.at);
    if (!opts.skipUnavailable) {
      const problems = found.map((p) => p.text);
      log('packs', 'refused', { entries, problems });
      throw new PackLoadError(problems);
    }
    // skipUnavailable: each entry with a problem stands for no language (so the scan leaves it out); the rest load.
    const byEntry = new Map<string, string[]>();
    for (const p of found) for (const e of p.entries) byEntry.set(e, [...(byEntry.get(e) ?? []), p.text]);
    for (const [entry, problems] of byEntry) {
      entryIds.set(entry, []);
      lastSkipped.push({ entry, problem: problems.join('; ') });
    }
    log('packs', 'skipped', { skipped: lastSkipped });
  }
  if (newDescriptors.length > 0) registerLanguages(newDescriptors);
  for (const p of newPacks) loaded.set(p.dir, p);
  for (const [id, owner] of newOwners) owners.set(id, owner);
  for (const [entry, ids] of entryIds) recordLanguageEntry(entry, ids);
  const languages: string[] = [];
  for (const e of entries) for (const id of entryIds.get(e) ?? []) if (!languages.includes(id)) languages.push(id);
  log('packs', 'prepared', { entries, languages, packs: newPacks.map((p) => `${p.name}@${p.version}`), api: PACK_API_VERSION });
  return { languages, packs: newPacks, skipped: [...lastSkipped] };
}
