import type { LanguageDescriptor, SmokeCheck } from './define';
import { FILE_ONLY_ID } from '../constants';

// b1054 LP-3a: the registry names no language. The languages are registered at run time (registerLanguages; today
// languages/builtin.ts registers the built-in ones from ensureLanguagesReady, LP-4a's prepareLanguages adds packs)
// and every per-language list is a function of the active registry: ids, extensions, manifests, ignore dirs, test
// globs, comment syntax, the handler map (languages/index.ts) and the grammar checks of `c4mp languages`.

export interface LanguageRegistry {
  descriptors: LanguageDescriptor[];
  /** Language ids in list order (without the file-only id). */
  ids: string[];
  handlers: Record<string, LanguageDescriptor>;
  extensions: Record<string, string[]>;
  manifests: Record<string, { files?: Record<string, string>; suffixes?: Record<string, string> }>;
  ignoreDirs: Record<string, string[]>;
  /** Every grammar check, label filled in, in list order. */
  smoke: (SmokeCheck & { label: string })[];
}

/** Derive the registry from a descriptor list (pure: no other input). Throws on a repeated id. */
export function buildRegistry(descriptors: LanguageDescriptor[]): LanguageRegistry {
  const registry: LanguageRegistry = { descriptors, ids: [], handlers: {}, extensions: {}, manifests: {}, ignoreDirs: {}, smoke: [] };
  for (const d of descriptors) {
    if (registry.handlers[d.id]) throw new Error(`language ${d.id} listed twice`);
    registry.ids.push(d.id);
    registry.handlers[d.id] = d;
    registry.extensions[d.id] = d.extensions;
    if (d.manifests || d.suffixManifests) {
      registry.manifests[d.id] = { ...(d.manifests && { files: d.manifests }), ...(d.suffixManifests && { suffixes: d.suffixManifests }) };
    }
    if (d.ignoreDirs) registry.ignoreDirs[d.id] = d.ignoreDirs;
    for (const check of d.smoke) registry.smoke.push({ ...check, label: check.label ?? d.id });
  }
  return registry;
}

/** The exact error of activeRegistry() before registerLanguages: a bug in the entry point, never a user error. */
export const LANGUAGES_NOT_PREPARED =
  'languages are not prepared: the entry point must await prepareLanguages() (src/languages/packs/loader.ts) before using a language';

let registered: LanguageDescriptor[] = [];
let active: LanguageRegistry | null = null;

/**
 * Adds languages to the active registry, after those already registered (list order = registration order). Throws on
 * an id already registered (in this call or an earlier one); nothing is added then. LP-9a (b1200): one exception, a
 * pack descriptor (`pack` set) for an id a built-in descriptor holds replaces it in place (the loader decides which
 * built-in ids a pack may replace: packs/loader.ts).
 */
export function registerLanguages(descs: LanguageDescriptor[]): void {
  const kept = [...registered];
  const added: LanguageDescriptor[] = [];
  for (const d of descs) {
    const at = kept.findIndex((o) => o.id === d.id);
    if (at >= 0 && d.pack !== undefined && kept[at].pack === undefined) kept[at] = d;   // LP-9a: a pack replaces a built-in copy
    else added.push(d);
  }
  const next = buildRegistry([...kept, ...added]);
  registered = next.descriptors;
  active = next;
}

/** The registry of every registered language. Throws LANGUAGES_NOT_PREPARED before the first registerLanguages. */
export function activeRegistry(): LanguageRegistry {
  if (!active) throw new Error(LANGUAGES_NOT_PREPARED);
  return active;
}

/** True once a language is registered (ensureLanguagesReady registers the built-in ones only once). */
export function languagesRegistered(): boolean {
  return active !== null;
}

// LP-4a (b1056): what each prepared config entry stands for. An entry may name a pack (`path:./packs/toy`,
// `python@^1.2`); prepareLanguages records the language ids it gave, and the config (config.ts loadConfig) hands those
// ids to the scan instead of the entry. An entry not prepared stays as written (getHandlers then names it).
const entryIds = new Map<string, string[]>();

/** Records the language ids a prepared config entry stands for (packs/loader.ts prepareLanguages). */
export function recordLanguageEntry(entry: string, ids: string[]): void {
  entryIds.set(entry, [...ids]);
}

/**
 * The language ids of config entries: each prepared entry becomes the ids it stands for (recordLanguageEntry), any
 * other entry stays as written (a built-in id, `files`, or an entry no prepareLanguages has seen); repeats removed,
 * first place kept. Before any prepareLanguages it returns the entries unchanged.
 */
export function languageIdsOf(entries: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of entries) {
    for (const id of entryIds.get(entry) ?? [entry]) if (!out.includes(id)) out.push(id);
  }
  return out;
}

/** The ids of the registered languages, in list order (without the file-only id). */
export function loadedLanguageIds(): string[] {
  return activeRegistry().ids;
}

/**
 * The forms an entry of config `languages` (and `--lang`, env LANGUAGES) may take (PHASE_39_PLAN section 5): a
 * language id (`typescript`, `files`, `python`), an id with a version range (`python@^1.2`), an npm package
 * (`npm:some-name@1.0.0`, `npm:@scope/name`) or a local pack folder (`path:./tools/my-pack`). Only the form is
 * checked here; whether that language is built in or its pack is installed is the loader's question (LP-4a).
 */
export const LANGUAGE_ENTRY_FORMS = '<id>, <id>@<range>, npm:<package>[@<version>], path:<folder>';
const LANGUAGE_ID_FORM = /^[a-z][a-z0-9_-]*$/;
const ENTRY_FORMS: RegExp[] = [
  LANGUAGE_ID_FORM,
  /^[a-z][a-z0-9_-]*@[^\s@]+$/,
  /^npm:(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@[^\s@]+)?$/,
  /^path:\S.*$/,
];

/** True when `entry` has one of the LANGUAGE_ENTRY_FORMS. */
export function isLanguageEntryForm(entry: string): boolean {
  return ENTRY_FORMS.some((re) => re.test(entry));
}

/** Extensions of the registered languages whose outline lists types (descriptor `outlineTypes`). */
export function typeOutlineExtensions(): string[] {
  return activeRegistry().descriptors.filter((d) => d.outlineTypes).flatMap((d) => d.extensions);
}

/** Extensions of the languages whose line comments may start with `#` (descriptor `lineComment`, b591 H2). */
export function hashCommentExtensions(): string[] {
  return activeRegistry().descriptors.filter((d) => d.lineComment.includes('#')).flatMap((d) => d.extensions);
}

/**
 * Test-file globs of the given languages (descriptor `testFiles`, b591 H3), in list order; the file-only id has none.
 * The default of config `tests.globs` adds these of every registered language (loadedLanguageIds) to the generic names;
 * callers pass them to importer/testMatch.ts, which does not import the registry (b517).
 */
export function languageTestGlobs(ids: readonly string[]): string[] {
  return ids.flatMap((id) => {
    if (id === FILE_ONLY_ID) return [];
    const d = activeRegistry().handlers[id];
    if (!d) throw new Error(`languageTestGlobs: unknown language ${id}`);
    return d.testFiles ?? [];
  });
}

/**
 * Manifests that count as containers ONLY when that language is selected (language id -> manifest file name or
 * suffix -> tech label), from each registered language's `manifests` / `suffixManifests`.
 */
export function languageManifests(): LanguageRegistry['manifests'] {
  return activeRegistry().manifests;
}

/**
 * Build output / third-party folders skipped (at any depth) ONLY when that language is selected (language id ->
 * folder names; a name may hold `*`), from each registered language's `ignoreDirs`. Added to the user's ignore, never
 * replacing it.
 */
export function languageIgnoreDirs(): Record<string, string[]> {
  return activeRegistry().ignoreDirs;
}

/** The per-language default ignores for the selected language ids: [{language, dirs}] (dirs = folder names). */
export function languageDefaultIgnores(languages: string[] | undefined): { language: string; dirs: string[] }[] {
  if (!languages?.length) return [];
  const dirs = languageIgnoreDirs();
  return languages.filter((l) => dirs[l]).map((l) => ({ language: l, dirs: dirs[l] }));
}

/** Patterns of those defaults (`**\/<dir>`, any depth), for createIgnoreMatcher. */
export function languageIgnorePatterns(languages: string[] | undefined): string[] {
  return languageDefaultIgnores(languages).flatMap((d) => d.dirs.map((n) => `**/${n}`));
}

/** The user's ignore combined with the language defaults (user patterns first, none removed). */
export function withLanguageIgnores(ignore: string[] | undefined, languages: string[] | undefined): string[] {
  return [...(ignore ?? []), ...languageIgnorePatterns(languages)];
}
