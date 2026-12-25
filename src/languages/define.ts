import type { Tree } from '../syntax';
import type { LanguageHandler } from '../types';
import { noResolver, parseErrorCount, parseWithGrammar, releaseTree } from './treesitter';

/** One grammar check of `c4pm languages`: parse `snippet` cleanly and find every `want` node type. */
export interface SmokeCheck {
  label?: string;        // smoke line label; default: the language id
  grammar: string;       // b800: the grammar's wasm file name without `.wasm` (Project/grammars/<grammar>.wasm), for the report
  file?: string;         // file name the language parses the snippet as (picks the grammar when a language has several); default: smoke + first extension
  snippet: string;
  want: string[];
}

/** Phase 26: how a test case looks in one language (testCases.ts applies it). A function or method is a test when either part matches. */
export interface TestCasePattern {
  /** Matches the element name (`test_total`, `TestOrders.test_total`, `TEST(Suite, Name)`). */
  names?: RegExp;
  /** Matches the element's header: the attribute, decorator and comment lines right above it and its own
   *  lines up to the declaration (`#[test]`, `[Fact]`, `@Test`, a `@test` docblock). */
  marks?: RegExp;
}

/** Phase 26 (T26-9): one file in a container root that shows a test runner is used. */
export interface TestRunnerProbe {
  /** File name, or a pattern over the root's entry names; omitted: the language's own `manifests` and `suffixManifests`. */
  file?: string | RegExp;
  /** The file must contain a match; omitted: it only has to exist. */
  contains?: RegExp;
}

/** Phase 26 (T26-9): one test runner of a language (testRunner.ts detects it and fills its command). */
export interface TestRunnerDef {
  id: string;                 // 'jest', 'pytest'
  /** The runner is used when any probe matches in the container root. */
  detect: TestRunnerProbe[];
  /** Command template, run in the container root: {file} (relative to it), {name}, {nameRegex} (as in config `tests.command`). */
  command: string;
}

/** Phase 26 (T26-9): how a language's tests are run. */
export interface TestRunnerSpec {
  /** In priority order: the first runner detected wins. */
  runners: TestRunnerDef[];
  /** A case's outline name as its runners write it (`{name}`); the ` (2)` dedupe suffix is already removed. Default: unchanged. */
  name?: (name: string) => string;
  /** Why no command when no runner is detected (e.g. gtest: only the build knows the test binary). */
  unknown?: string;
}

/** What a language module writes: its data and its rules. Everything optional has a default. */
export interface LanguageSpec {
  id: string;
  extensions: string[];
  /** Extensions this language reads only when no other selected language lists them (C: '.h' goes to C++ when both are on). Each must be in `extensions`. */
  yieldExtensions?: string[];
  /**
   * The grammar, as a GrammarHandle (packApi.ts): returns the loaded web-tree-sitter Language, called on the first
   * parse. Built-in languages pass `builtinGrammar('<name>')` (webTreeSitter.ts: Project/grammars/<name>.wasm), a
   * pack `host.grammar('<name>')`.
   */
  grammar?: () => unknown;
  /** Own parse instead of `grammar` (TypeScript: two grammars, chosen by file extension). */
  parse?: (code: string, file: string) => Tree;
  /**
   * Known macros the grammar cannot read (there is no preprocessor), e.g. C++ `FMT_BEGIN_NAMESPACE`: each
   * match (a global regex) is replaced by spaces of the same length before the `grammar` parse, so every
   * line and column stays. Not with an own `parse`.
   */
  blankMacros?: RegExp;
  /**
   * Likely macros, tried only when the `grammar` parse has errors (b573), e.g. C++ `FMT_EXPORT class x`: each match
   * (a global regex) is blanked as with `blankMacros` (newlines kept) and the file parsed again; the parse with fewer
   * errors is kept. A file that parses cleanly is never changed by it. Not with an own `parse`.
   * A function instead (b1172) returns the whole retry text itself (C++: macros found per file), or several to try
   * (the one with the fewest errors is kept); each must keep every line and column, as blanking does.
   */
  retryMacros?: RegExp | ((code: string) => string | string[]);
  /** Manifest file name -> tech label, a container only when this language is selected. */
  manifests?: Record<string, string>;
  /** Manifest file-name suffix -> tech label (same gate as `manifests`). */
  suffixManifests?: Record<string, string>;
  /** Build output / third-party folders skipped at any depth when this language is selected (`*` allowed). */
  ignoreDirs?: string[];
  /**
   * Line-comment starts of the language (b591 H2). Default ['//']. Plan reading strips '//' from every file and '#'
   * from the files of the languages listed here with '#' (registry `hashCommentExtensions`).
   */
  lineComment?: string[];
  /**
   * Test-file names of this language (b591 H3), in the ignore syntax of config `tests.globs` (`**\/test_*.py`). The
   * default of `tests.globs` is the generic names (importer/testMatch.ts) plus these of every registered language
   * (registry `languageTestGlobs`). Default: none (the generic names cover it).
   */
  testFiles?: string[];
  smoke: SmokeCheck[];
  outline: LanguageHandler['outline'];
  /**
   * True when `outline` lists types (kind 'type': interface, enum, trait, protocol). Required, so every language
   * states it: `check` reports a link to a missing type only in files of these languages (b510).
   */
  outlineTypes: boolean;
  /** Default: no imports. */
  imports?: LanguageHandler['imports'];
  /** Default: noResolver (never asked when there are no imports). */
  resolver?: LanguageHandler['createResolver'];
  /** Call sites: TypeScript/JavaScript (own reader), Python, Rust and C# (the kit's createCallsCollector, b592, b593); default none. */
  calls?: LanguageHandler['calls'];
  /** b1130 (LG-2c): the package scope of a file (Go: folder + package clause; Java: package + module); default none. */
  packageScope?: LanguageHandler['packageScope'];
  /** b1207: what the resolver reads about a file, from the scan's parse (kept in the parse cache); default none. */
  resolverFacts?: LanguageHandler['resolverFacts'];
  /** b1306: an imported name can be a file (Python `from pkg import mod`); default none. */
  submodules?: LanguageHandler['submodules'];
  /** Phase 26: how a test case looks (testCases.ts); the scan marks matches in role-test files as kind 'test'. */
  testCases?: TestCasePattern;
  /** Phase 26: test cases of a role-test file (default: none). */
  tests?: LanguageHandler['tests'];
  /** Phase 26 (T26-9): the test runners and how they name a case (default: none, so no run command without config). */
  testRunner?: TestRunnerSpec;
  /** LP-3b: the names `edit rename` accepts (default: the TypeScript/JavaScript rule). */
  identifier?: LanguageHandler['identifier'];
  /** LP-3b: test cases named by describe titles ('title', default) or by the definition name ('dotted'). */
  testCaseNames?: LanguageHandler['testCaseNames'];
}

/** A language: the LanguageHandler the pipeline calls, plus the data the registry derives constants from. */
export interface LanguageDescriptor extends LanguageHandler {
  manifests?: Record<string, string>;
  suffixManifests?: Record<string, string>;
  ignoreDirs?: string[];
  lineComment: string[];
  testFiles?: string[];
  testCases?: TestCasePattern;
  testRunner?: TestRunnerSpec;
  smoke: SmokeCheck[];
  outlineTypes: boolean;
}

/** Default `lineComment`: every outline language strips `//` (b591 H2). */
const DEFAULT_LINE_COMMENT = ['//'];

const noImports: LanguageHandler['imports'] = () => [];
const noResolverFactory: LanguageHandler['createResolver'] = () => noResolver;

/** Every match of the global regex `re` turned into spaces, newlines kept: each line and column stays. */
export function blankMatches(re: RegExp, code: string): string {
  return code.replace(re, (m) => m.replace(/[^\n]/g, ' '));
}

/**
 * The default `grammar` parse: `blankMacros` blanked first; when that parse has errors and `retryMacros` matches,
 * a second parse with those blanked too, kept only when it has fewer errors (b573). A clean file is parsed once.
 * A `retryMacros` function can give several retry texts (b1172): each is parsed, the tree with the fewest errors kept.
 */
function parseBlanked(id: string, grammar: () => unknown, code: string, blankMacros?: RegExp,
  retryMacros?: LanguageSpec['retryMacros']): Tree {
  const blanked = blankMacros ? blankMatches(blankMacros, code) : code;
  let kept = parseWithGrammar(id, grammar, blanked);
  if (!retryMacros || !kept.rootNode.hasError) return kept;
  const texts = typeof retryMacros === 'function' ? [retryMacros(blanked)].flat() : [blankMatches(retryMacros, blanked)];
  let errors = parseErrorCount(kept);
  for (const again of new Set(texts)) {
    if (again === blanked || errors === 0) continue;
    const retry = parseWithGrammar(id, grammar, again);
    const retryErrors = parseErrorCount(retry);
    // b800: the tree not returned is freed here.
    if (retryErrors < errors) {
      releaseTree(kept);
      [kept, errors] = [retry, retryErrors];
    } else releaseTree(retry);
  }
  return kept;
}

/** Turn a language module's spec into its descriptor, filling the defaults. */
export function defineLanguage(spec: LanguageSpec): LanguageDescriptor {
  const { id, grammar, blankMacros, retryMacros } = spec;
  if (!spec.parse && !grammar) throw new Error(`language ${id}: needs grammar or parse`);
  if (spec.parse && (blankMacros || retryMacros)) throw new Error(`language ${id}: blankMacros and retryMacros need the grammar parse`);
  for (const ext of spec.yieldExtensions ?? []) {
    if (!spec.extensions.includes(ext)) throw new Error(`language ${id}: yieldExtensions lists '${ext}', which is not in extensions`);
  }
  const parse = spec.parse ?? ((code: string) => parseBlanked(id, grammar!, code, blankMacros, retryMacros));
  return {
    id,
    extensions: spec.extensions,
    ...(spec.yieldExtensions && { yieldExtensions: spec.yieldExtensions }),
    parse,
    outline: spec.outline,
    outlineTypes: spec.outlineTypes,
    imports: spec.imports ?? noImports,
    ...(spec.calls && { calls: spec.calls }),
    ...(spec.packageScope && { packageScope: spec.packageScope }),
    ...(spec.resolverFacts && { resolverFacts: spec.resolverFacts }),
    ...(spec.submodules && { submodules: spec.submodules }),
    ...(spec.tests && { tests: spec.tests }),
    createResolver: spec.resolver ?? noResolverFactory,
    ...(spec.manifests && { manifests: spec.manifests }),
    ...(spec.suffixManifests && { suffixManifests: spec.suffixManifests }),
    ...(spec.ignoreDirs && { ignoreDirs: spec.ignoreDirs }),
    lineComment: spec.lineComment ?? DEFAULT_LINE_COMMENT,
    ...(spec.testFiles && { testFiles: spec.testFiles }),
    ...(spec.testCases && { testCases: spec.testCases }),
    ...(spec.testRunner && { testRunner: spec.testRunner }),
    ...(spec.identifier && { identifier: spec.identifier }),
    ...(spec.testCaseNames && { testCaseNames: spec.testCaseNames }),
    smoke: spec.smoke,
  };
}
