import { log } from '../log';
import { MODULE_CALLER, PRODUCT_VERSION } from '../constants';
import { defineLanguage, type LanguageSpec } from './define';
import * as resolveKit from './resolveKit';
import {
  collectImports, collectNameUses, countLines, createCallsCollector, createOutlineBuilder, createOwnerSweep, nodePosition, ownRefNames, parseWithGrammar, releaseTree, sortElements,
} from './treesitter';
import { TEST_NAME_SEP } from '../names';

// Phase 39 LP-2 (b1053): the versioned contract between c4mp and a language pack (plan section 3,
// Document/Roadmap/Phase39/PHASE_39_PLAN.md). A pack is a folder with c4mp-pack.json (PackManifest), a CommonJS entry
// whose export is a LanguagePack, and its grammar wasm files. A pack imports nothing from c4mp at run time: it gets
// the kit from the PackHost, so one pack build runs in the npm install, the portable zip and the single-file binary.
// Nothing loads packs yet (the loader is LP-4a).
//
// Versioning: PACK_API_VERSION is the contract version. A new optional host member or descriptor field does not
// raise it; removing or changing one does. `engines.c4mp` is a semver range checked against the running c4mp.

/** The pack API this c4mp speaks: it loads a pack only when the manifest and the entry say the same number. */
export const PACK_API_VERSION = 1;

/** The manifest file at the root of every pack. */
export const PACK_MANIFEST_FILE = 'c4mp-pack.json';

/** One grammar of a pack: its name (for `PackHost.grammar`), the wasm file in the pack and that file's sha256. */
export interface PackGrammar {
  name: string;
  /** Pack-relative path, e.g. `grammars/python.wasm`. */
  file: string;
  /** 64 lowercase hex characters. */
  sha256: string;
}

/** c4mp-pack.json. Unknown keys are kept as read (tolerant reading, PLAN-STANDARD 9.2) and reported as notes. */
export interface PackManifest {
  /** npm package name, e.g. `@c4mp/lang-python`. */
  name: string;
  /** The pack's own version (semver), for its users. */
  version: string;
  /** The pack API it was built for (PACK_API_VERSION). */
  apiVersion: number;
  /** `c4mp`: semver range of the c4mp versions it runs in (`^`, `~`, `>=` or an exact version). */
  engines: { c4mp: string };
  /** Pack-relative CommonJS entry, e.g. `dist/index.js`. */
  main: string;
  /** The language ids it declares. */
  languages: string[];
  grammars: PackGrammar[];
  description?: string;
  license?: string;
  repository?: string;
}

/**
 * A loaded grammar of the pack, in the shape `LanguageSpec.grammar` takes: called at parse time, returns the grammar
 * object the tree-sitter runtime parses with (the runtime of b800 fills it from the pack's wasm).
 */
export type GrammarHandle = () => unknown;

/** What c4mp hands a pack: the language kit. Pack code calls only these, never `require`s c4mp. */
export interface PackHost {
  apiVersion: number;
  defineLanguage: typeof defineLanguage;
  createOutlineBuilder: typeof createOutlineBuilder;
  createCallsCollector: typeof createCallsCollector;
  /** LP-7 (b1060): the imports walk (node-type rules -> RawImport[]), added when the Python pack needed it; no apiVersion bump. */
  collectImports: typeof collectImports;
  collectNameUses: typeof collectNameUses;
  createOwnerSweep: typeof createOwnerSweep;
  nodePosition: typeof nodePosition;
  /** b1297 (python pack): the file's own top-level values, classes and types, what `nameRefs` tracks; added with the submodules sync, no apiVersion bump. */
  ownRefNames: typeof ownRefNames;
  countLines: typeof countLines;
  sortElements: typeof sortElements;
  /**
   * LP-2b (b1072): frees a tree the pack parsed itself (e.g. a resolver's own parse) after its last use, as the core
   * does for the trees it parses (b800); idempotent. Trees c4mp hands to the pack's outline/imports/calls are freed
   * by c4mp: the pack must not release those.
   */
  releaseTree: typeof releaseTree;
  /**
   * LP-8a (b1061): parses `source` with a grammar of the pack (`host.grammar(name)`), through the shared parser of language
   * `id`: what a resolver needs to read another file of its language (Rust: the type names a file declares). Free the tree
   * with `releaseTree` after its last use. Added with the Rust pack; no apiVersion bump.
   */
  parseWithGrammar: typeof parseWithGrammar;
  /** The exports of src/languages/resolveKit.ts (internal, external, unresolved, createResolverKit, ...). */
  resolveKit: typeof resolveKit;
  MODULE_CALLER: typeof MODULE_CALLER;
  TEST_NAME_SEP: typeof TEST_NAME_SEP;
  /** A debug line (C4MP_DEBUG=<tag>), as c4mp's own. */
  log(tag: string, event: string, data?: object): void;
  /** The grammar of this pack named `name` (PackManifest.grammars[].name); throws for a name it does not have. */
  grammar(name: string): GrammarHandle;
}

/** What a pack's entry module exports. */
export interface LanguagePack {
  apiVersion: number;
  /** The specs of the pack's languages; c4mp passes each through `defineLanguage` itself when it registers them. */
  create(host: PackHost): LanguageSpec[];
}

/** The PackHost of one pack: the kit, plus `grammar(name)` over the pack's loaded grammars. Frozen. */
export function createPackHost(grammars: Readonly<Record<string, GrammarHandle>>): PackHost {
  const loaded = { ...grammars };
  return Object.freeze({
    apiVersion: PACK_API_VERSION,
    defineLanguage,
    createOutlineBuilder,
    createCallsCollector,
    collectImports,
    collectNameUses,
    createOwnerSweep,
    nodePosition,
    ownRefNames,
    countLines,
    sortElements,
    releaseTree,
    parseWithGrammar,
    resolveKit,
    MODULE_CALLER,
    TEST_NAME_SEP,
    log(tag: string, event: string, data?: object): void {
      log(tag, event, data);
    },
    grammar(name: string): GrammarHandle {
      if (!Object.prototype.hasOwnProperty.call(loaded, name)) {
        const names = Object.keys(loaded).sort();
        throw new Error(`pack grammar "${name}" is not loaded (this pack has: ${names.length > 0 ? names.join(', ') : 'none'})`);
      }
      return loaded[name];
    },
  });
}

// -- Semver: the small subset engines.c4mp needs (no dependency): versions x.y.z[-pre][+build]; ranges ^, ~, >=, exact.

interface Semver { major: number; minor: number; patch: number; pre: string[] }

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const RANGE = /^(\^|~|>=)?\s*(\S+)$/;

/** The parts of a semver version, or null when `text` is not one. */
export function parseSemver(text: string): Semver | null {
  const m = SEMVER.exec(text.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] };
}

function comparePre(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return b.length - a.length;   // a release ranks above its prereleases
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] === b[i]) continue;
    const na = /^\d+$/.test(a[i]);
    const nb = /^\d+$/.test(b[i]);
    if (na && nb) return Number(a[i]) - Number(b[i]);
    if (na !== nb) return na ? -1 : 1;
    return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

/** Negative, zero or positive as `a` is below, equal to or above `b` (build metadata ignored). */
export function compareSemver(a: Semver, b: Semver): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch || comparePre(a.pre, b.pre);
}

/** True when `range` is a range satisfiesRange understands: `^x.y.z`, `~x.y.z`, `>=x.y.z` or `x.y.z`. */
export function isSemverRange(range: string): boolean {
  const m = RANGE.exec(range.trim());
  return m !== null && parseSemver(m[2]) !== null;
}

/**
 * True when `version` is in `range`: `^1.2.3` (>=1.2.3 <2.0.0; `^0.2.3` <0.3.0; `^0.0.3` <0.0.4), `~1.2.3` (<1.3.0),
 * `>=1.2.3`, or exactly `1.2.3`. Throws for a version or range it cannot read (check with parseSemver / isSemverRange).
 */
export function satisfiesRange(version: string, range: string): boolean {
  const v = parseSemver(version);
  if (!v) throw new Error(`not a semver version: "${version}"`);
  const m = RANGE.exec(range.trim());
  const low = m ? parseSemver(m[2]) : null;
  if (!m || !low) throw new Error(`not a supported semver range: "${range}" (use ^x.y.z, ~x.y.z, >=x.y.z or x.y.z)`);
  const op = m[1] ?? '=';
  if (op === '=') return compareSemver(v, low) === 0;
  if (compareSemver(v, low) < 0) return false;
  if (op === '>=') return true;
  const below = (major: number, minor: number, patch: number): boolean =>
    compareSemver(v, { major, minor, patch, pre: ['0'] }) < 0;   // x.y.z-0: below every x.y.z prerelease
  if (op === '~') return below(low.major, low.minor + 1, 0);
  if (low.major > 0) return below(low.major + 1, 0, 0);
  if (low.minor > 0) return below(0, low.minor + 1, 0);
  return below(0, 0, low.patch + 1);
}

// -- Manifest check (the config.ts validateConfig style: every problem as `<file>: <key> ...`).

const MANIFEST_KEYS = ['name', 'version', 'apiVersion', 'engines', 'main', 'languages', 'grammars', 'description', 'license', 'repository'];
const GRAMMAR_KEYS = ['name', 'file', 'sha256'];
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const LANGUAGE_ID = /^[a-z][a-z0-9_-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;

export interface PackManifestCheck {
  /** The running c4mp version `engines.c4mp` is checked against; default PRODUCT_VERSION. */
  c4mpVersion?: string;
  /** Receives one `<file>: unknown key ...` note per unknown key (kept, not a problem). */
  notes?: string[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const show = (v: unknown): string => JSON.stringify(v) ?? String(v);

/** A problem with a pack-relative path, or null: a non-empty string, no absolute path, no `..`, no backslash. */
function packPathProblem(v: unknown): string | null {
  if (typeof v !== 'string' || v.trim() === '') return `must be a pack-relative path, got ${show(v)}`;
  if (v.startsWith('/') || /^[A-Za-z]:/.test(v) || v.includes('\\') || v.split('/').includes('..')) {
    return `must be a path inside the pack (no leading /, no .., / as separator), got ${show(v)}`;
  }
  return null;
}

/**
 * Every problem of a parsed c4mp-pack.json, each as `<file>: <key> ...`; empty when the manifest is valid for this
 * c4mp (apiVersion equal to PACK_API_VERSION, engines.c4mp met). Unknown keys are not problems: each goes to
 * `check.notes`. Reads only; the caller keeps `raw` as it is.
 */
export function validatePackManifest(raw: unknown, file: string, check: PackManifestCheck = {}): string[] {
  if (!isObject(raw)) return [`${file}: must be a JSON object, got ${show(raw)}`];
  const problems: string[] = [];
  const bad = (key: string, text: string): void => { problems.push(`${file}: ${key} ${text}`); };
  const missing = (key: string): boolean => {
    if (raw[key] !== undefined) return false;
    bad(key, 'is missing');
    return true;
  };

  for (const key of Object.keys(raw)) {
    if (!MANIFEST_KEYS.includes(key)) check.notes?.push(`${file}: unknown key "${key}" kept (known: ${MANIFEST_KEYS.join(', ')})`);
  }

  if (!missing('name') && (typeof raw.name !== 'string' || !NPM_NAME.test(raw.name))) {
    bad('name', `must be an npm package name like "@c4mp/lang-python", got ${show(raw.name)}`);
  }
  if (!missing('version') && (typeof raw.version !== 'string' || !parseSemver(raw.version))) {
    bad('version', `must be a semver version like "1.0.0", got ${show(raw.version)}`);
  }
  if (!missing('apiVersion')) {
    const api = raw.apiVersion;
    if (typeof api !== 'number' || !Number.isInteger(api) || api < 1) {
      bad('apiVersion', `must be a whole number from 1, got ${show(api)}`);
    } else if (api !== PACK_API_VERSION) {
      bad('apiVersion', `needs pack API ${api}, this c4mp has ${PACK_API_VERSION} (${api > PACK_API_VERSION ? 'update c4mp' : 'update the pack'})`);
    }
  }
  if (!missing('engines')) {
    const engines = raw.engines;
    const range = isObject(engines) ? engines.c4mp : undefined;
    if (!isObject(engines)) {
      bad('engines', `must be an object like { "c4mp": ">=0.13.0" }, got ${show(engines)}`);
    } else if (range === undefined) {
      bad('engines.c4mp', 'is missing');
    } else if (typeof range !== 'string' || !isSemverRange(range)) {
      bad('engines.c4mp', `must be a range ^x.y.z, ~x.y.z, >=x.y.z or x.y.z, got ${show(range)}`);
    } else {
      const running = check.c4mpVersion ?? PRODUCT_VERSION;
      if (!satisfiesRange(running, range)) bad('engines.c4mp', `needs c4mp ${range.trim()}, this is ${running}`);
    }
  }
  if (!missing('main')) {
    const p = packPathProblem(raw.main);
    if (p) bad('main', p);
  }
  if (!missing('languages')) {
    const langs = raw.languages;
    if (!Array.isArray(langs) || langs.length === 0) {
      bad('languages', `must be a non-empty list of language ids, got ${show(langs)}`);
    } else {
      langs.forEach((id, i) => {
        if (typeof id !== 'string' || !LANGUAGE_ID.test(id)) bad(`languages[${i}]`, `must be a language id like "python", got ${show(id)}`);
        else if (langs.indexOf(id) !== i) bad(`languages[${i}]`, `"${id}" is listed twice`);
      });
    }
  }
  if (!missing('grammars')) {
    const grammars = raw.grammars;
    if (!Array.isArray(grammars) || grammars.length === 0) {
      bad('grammars', `must be a non-empty list of { name, file, sha256 }, got ${show(grammars)}`);
    } else {
      const seen = new Set<string>();
      grammars.forEach((g, i) => {
        const at = `grammars[${i}]`;
        if (!isObject(g)) { bad(at, `must be an object { name, file, sha256 }, got ${show(g)}`); return; }
        for (const key of Object.keys(g)) {
          if (!GRAMMAR_KEYS.includes(key)) check.notes?.push(`${file}: ${at}: unknown key "${key}" kept (known: ${GRAMMAR_KEYS.join(', ')})`);
        }
        if (g.name === undefined) bad(`${at}.name`, 'is missing');
        else if (typeof g.name !== 'string' || g.name.trim() === '') bad(`${at}.name`, `must be a non-empty string, got ${show(g.name)}`);
        else if (seen.has(g.name)) bad(`${at}.name`, `"${g.name}" is listed twice`);
        else seen.add(g.name);
        if (g.file === undefined) bad(`${at}.file`, 'is missing');
        else {
          const p = packPathProblem(g.file);
          if (p) bad(`${at}.file`, p);
        }
        if (g.sha256 === undefined) bad(`${at}.sha256`, 'is missing');
        else if (typeof g.sha256 !== 'string' || !SHA256.test(g.sha256)) bad(`${at}.sha256`, `must be 64 lowercase hex characters, got ${show(g.sha256)}`);
      });
    }
  }
  for (const key of ['description', 'license', 'repository']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string') bad(key, `must be a string, got ${show(raw[key])}`);
  }
  return problems;
}
