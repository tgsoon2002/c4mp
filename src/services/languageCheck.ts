/**
 * `c4pm languages` (b451): does each language grammar load and parse on this machine? Each language's smoke snippet is parsed
 * through the language's own descriptor and must give no syntax error and every expected node type. A grammar that fails
 * is reported, never thrown. b800: the runtime is web-tree-sitter; each row names the grammar's wasm file and the grammar
 * package it was built from (Project/grammars/SOURCE.txt).
 */
import * as fs from 'fs';
import * as path from 'path';
import type { LanguageDescriptor } from '../languages/define';
import { activeRegistry } from '../languages/registry';
import { loadTreeSitter, releaseTree } from '../languages/treesitter';
import { grammarsDir } from '../languages/webTreeSitter';
import { prepareLanguages, type PreparedLanguages } from '../languages/packs/loader';
import { packLockFile } from '../languages/packs/lock';
import { loadConfig } from '../config';
import { configOptsFor, tryResolveProject } from '../outputs';
import { log } from '../log';

/** b800: entry points (bin/cli.ts) start the tree-sitter runtime through this service (LAY-11: L4 goes through L3). */
export { ensureLanguagesReady } from '../languages/builtin';
/** LP-4a (b1056): the pack loader, for entry points and library users. */
export { prepareLanguages, PackLoadError, skippedLanguages } from '../languages/packs/loader';
export type { PrepareLanguagesOptions, PreparedLanguages, LoadedPack, SkippedLanguage } from '../languages/packs/loader';

/**
 * LP-4a (b1056, plan row C18): the languages of one project, made ready before a command runs (bin/cli.ts preAction,
 * so every command, `mcp` and `serve` included). The entries are the project's merged config `languages` (cli >
 * env > config file > default), with `cliLanguages` as the --lang list when given; `path:` folders resolve against
 * the anchor (the folder holding `.c4mp`, else the repo folder) and the lock is the anchor's
 * `.c4mp/languages.lock.json`. A pack that does not load throws PackLoadError (every problem, one per line), unless
 * `opts.skipUnavailable` (b1223, `c4mp lsp`): then that entry is left out and listed in the result's `skipped`.
 * A config that does not load is NOT reported here: only the built-in languages are prepared and the command's own
 * config read reports that error with its usual text (commands that never read the config keep working).
 */
export async function prepareProjectLanguages(
  repoRoot: string,
  cliLanguages?: string[],
  opts: { skipUnavailable?: boolean } = {},
): Promise<PreparedLanguages> {
  const project = tryResolveProject(repoRoot);
  const anchor = project?.anchor ?? path.resolve(repoRoot);
  let entries: string[];
  try {
    entries = loadConfig(repoRoot, cliLanguages ? { languages: cliLanguages } : {}, configOptsFor(repoRoot)).languages;
  } catch (err) {
    log('packs', 'config not readable: built-in languages only; the command reports the config error', { repoRoot, error: (err as Error).message });
    entries = [];
  }
  return prepareLanguages(entries, {
    anchor,
    lockFile: project ? packLockFile(project.internalDir) : null,
    ...(opts.skipUnavailable && { skipUnavailable: true }),
  });
}

export interface GrammarCheck {
  label: string;
  language: string;
  /** The grammar's wasm file (`typescript.wasm`). */
  grammar: string;
  /** The grammar package and version it was built from (`tree-sitter-typescript@0.21.2`); 'unknown' when not recorded (never a failure). */
  source: string;
  ok: boolean;
  error?: string;
}

export interface LanguageCheckResult {
  node: string;
  platform: string;
  arch: string;
  abi: string;
  /** The web-tree-sitter runtime. */
  treeSitter: { version?: string; error?: string };
  languages: { id: string; extensions: string[] }[];
  grammars: GrammarCheck[];
  ok: boolean;
}

/** Every node type in the tree. */
function walkTypes(node: { type: string; childCount: number; child(i: number): any }, seen: Set<string>): Set<string> {
  seen.add(node.type);
  for (let i = 0; i < node.childCount; i += 1) walkTypes(node.child(i), seen);
  return seen;
}

/** First line of an error message. */
function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message.split('\n')[0] : String(error);
}

/** wasm file -> `package@version`, from SOURCE.txt next to the grammars (rows `<file>  <package@version>  ...`); empty when unreadable. */
function grammarSources(): Map<string, string> {
  const out = new Map<string, string>();
  try {
    for (const line of fs.readFileSync(path.join(grammarsDir(), 'SOURCE.txt'), 'utf8').split('\n')) {
      const m = /^(\S+\.wasm)\s+(\S+@\S+)/.exec(line);
      if (m) out.set(m[1], m[2]);
    }
  } catch {
    // no SOURCE.txt: every source reads 'unknown'
  }
  return out;
}

/**
 * LP-5: the smoke checks of one language (its snippets parsed through its own descriptor), one row per check; a failing
 * check is a row with `ok: false`, never a throw. `sourceOf(file)` names the package a wasm file was built from.
 */
export function smokeChecks(d: LanguageDescriptor, sourceOf: (wasmFile: string) => string): GrammarCheck[] {
  const rows: GrammarCheck[] = [];
  for (const check of d.smoke) {
    const label = check.label ?? d.id;
    const file = `${check.grammar}.wasm`;
    const row: GrammarCheck = { label, language: d.id, grammar: file, source: sourceOf(file), ok: false };
    try {
      const tree = d.parse(check.snippet, check.file ?? `smoke${d.extensions[0]}`);
      const error = tree.rootNode.hasError ? tree.rootNode.toString().slice(0, 200) : null;
      const types = walkTypes(tree.rootNode, new Set());
      releaseTree(tree);
      if (error) throw new Error('snippet parsed with a syntax error: ' + error);
      const missing = check.want.filter((t) => !types.has(t));
      if (missing.length > 0) throw new Error('missing node type(s): ' + missing.join(', '));
      row.ok = true;
    } catch (error) {
      row.error = errorText(error);
    }
    rows.push(row);
  }
  return rows;
}

/** Checks every language grammar. Reads nothing but the runtime and the grammar files and writes nothing. */
export function checkLanguages(): LanguageCheckResult {
  const treeSitter: LanguageCheckResult['treeSitter'] = {};
  try {
    treeSitter.version = loadTreeSitter();
  } catch (error) {
    treeSitter.error = errorText(error);
  }

  const sources = grammarSources();
  const grammars: GrammarCheck[] = [];
  const registry = activeRegistry();
  for (const d of registry.descriptors) grammars.push(...smokeChecks(d, (file) => sources.get(file) ?? 'unknown'));

  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    abi: process.versions.modules,
    treeSitter,
    languages: registry.descriptors.map((d) => ({ id: d.id, extensions: d.extensions })),
    grammars,
    ok: !treeSitter.error && grammars.every((g) => g.ok),
  };
}
