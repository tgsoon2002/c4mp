import type { LanguageDescriptor } from './define';
import typescript from './typescript';
import python from './python';
import rust from './rust';
import csharp from './csharp';
import php from './php';
import cpp from './cpp';
import swift from './swift';
import { FILE_ONLY_ID } from '../constants';
import { languagesRegistered, registerLanguages } from './registry';
import { GRAMMAR_LIST_FILE, grammarsDir, initWasmRuntime, shippedGrammars } from './webTreeSitter';

// b1054 LP-3a: the languages built into this c4mp, and the start every entry point awaits. The registry
// (registry.ts) names no language; ensureLanguagesReady registers these at run time. LP-9 shrinks the list to
// typescript (the others become packs). LP-4a: entry points await prepareLanguages (packs/loader.ts), which calls
// ensureLanguagesReady first and then adds the packs.

/**
 * The built-in language descriptors, in list order: those whose grammars this c4mp ships. LP-6 (b1059): the
 * single-file binary and the portable zip carry the grammars of scripts/carried-grammars.sh, in this transition
 * release (b1156) all of them, like the npm package and a source checkout; a language whose grammars are not carried
 * loads as a pack. LP-9 (b1066) leaves typescript alone. A language's grammars are the ones its smoke checks name.
 * TypeScript must always be there.
 */
export function builtinLanguages(): LanguageDescriptor[] {
  return onlyBuiltins(carriedLanguages([typescript, python, rust, csharp, php, cpp, swift], shippedGrammars()));
}

/**
 * LP-7 (b1060): a parity run leaves built-in languages out, so the same language can be given by its pack alone and
 * its output compared with the built-in handler's (the loader refuses a pack that declares a registered id, and only
 * a registered one). The env var C4MP_BUILTIN_LANGUAGES holds the ids to keep, comma separated (`typescript` keeps
 * only TypeScript); unset or empty keeps every carried language. Honoured only outside production (NODE_ENV not
 * `production`: a release never reads it). An id that is not a carried built-in language, or a list without
 * TypeScript, is an error, never ignored. It is read on every call, so set it before the first prepareLanguages.
 */
export const BUILTIN_LANGUAGES_ENV = 'C4MP_BUILTIN_LANGUAGES';

function onlyBuiltins(carried: LanguageDescriptor[]): LanguageDescriptor[] {
  const raw = process.env[BUILTIN_LANGUAGES_ENV];
  if (raw === undefined || raw.trim() === '' || process.env.NODE_ENV === 'production') return carried;
  const keep = raw.split(',').map((s) => s.trim()).filter((s) => s !== '');
  const unknown = keep.filter((id) => !carried.some((d) => d.id === id));
  if (unknown.length > 0) {
    throw new Error(`${BUILTIN_LANGUAGES_ENV}: ${unknown.map((id) => `'${id}'`).join(', ')} is not a built-in language (built in: ${carried.map((d) => d.id).join(', ')})`);
  }
  if (!keep.includes(typescript.id)) throw new Error(`${BUILTIN_LANGUAGES_ENV}: must keep typescript (TypeScript is always built in), got '${raw}'`);
  return carried.filter((d) => keep.includes(d.id));
}

/**
 * The descriptors whose grammars (named by their smoke checks) are all in `shipped`, in list order. Throws when
 * TypeScript is not among them.
 */
export function carriedLanguages(all: LanguageDescriptor[], shipped: ReadonlySet<string>): LanguageDescriptor[] {
  const carried = all.filter((d) => d.smoke.every((s) => shipped.has(s.grammar)));
  if (!carried.some((d) => d.id === typescript.id)) {
    throw new Error(`built-in grammars: ${grammarsDir()}/${GRAMMAR_LIST_FILE} lacks typescript.wasm or tsx.wasm (TypeScript is always built in)`);
  }
  return carried;
}

/** The ids of the built-in languages, in list order. */
export function builtinLanguageIds(): string[] {
  return builtinLanguages().map((d) => d.id);
}

/**
 * LP-9a (b1200, K's decision b1156): the built-in languages that move to a language pack in a later release (LP-9,
 * b1066 removes them). In this transition release they stay built in, a command that scans with one prints
 * movingToPackNote once, and a pack installed for one of these ids replaces the built-in copy (packs/loader.ts).
 */
export const MOVING_TO_PACKS: readonly string[] = [python.id, rust.id, csharp.id, php.id, cpp.id, swift.id];

/** True for a built-in language id that moves to a pack in a later release (MOVING_TO_PACKS). */
export function movesToPack(id: string): boolean {
  return MOVING_TO_PACKS.includes(id);
}

/**
 * LP-9a: the one stderr line a command prints (noteOnce) when it scans with the built-in copy of `id`. It names no
 * command: the packs are not on npm yet. editors/vscode/src/runC4mp.ts (NOTICE) knows this line by its words.
 */
export function movingToPackNote(id: string): string {
  return `${id} works as before in this release and moves to a language pack in a later release: nothing to do now`;
}

/** Every language id this c4mp knows without a pack: the built-in ids and the file-only id (help, config messages). */
export function knownLanguageIds(): string[] {
  return [...builtinLanguageIds(), FILE_ONLY_ID];
}

/** Every extension the built-in languages read, in list order, repeats removed (help text). */
export function builtinLanguageExtensions(): string[] {
  return [...new Set(builtinLanguages().flatMap((d) => d.extensions))];
}

/** The extensions TypeScript/JavaScript reads (`.ts` ... `.cjs`): TypeScript is always built in (Phase 39 D2). */
export function builtinTypescriptExtensions(): string[] {
  return typescript.extensions;
}

/**
 * Registers the built-in languages once per module instance (registry.ts state); later calls do nothing. Synchronous:
 * jest registers them in each test file's own module registry (test/setup/registerLanguages.ts).
 */
export function registerBuiltinLanguages(): void {
  if (!languagesRegistered()) registerLanguages(builtinLanguages());
}

/**
 * The built-in languages are ready: the tree-sitter runtime is started (grammars load on their first parse) and the
 * built-in languages are registered. Step one of prepareLanguages (packs/loader.ts), which the CLI awaits in its
 * preAction hook; jest does the same in test/setup/languagesEnvironment.ts (+ registerLanguages.ts).
 */
export async function ensureLanguagesReady(): Promise<void> {
  await initWasmRuntime();
  registerBuiltinLanguages();
}
