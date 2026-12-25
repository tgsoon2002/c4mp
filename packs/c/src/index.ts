import type { LanguagePack, LanguageSpec, PackHost } from './kit';
import { createCalls } from './calls';
import { createImports } from './imports';
import { cRetryTexts } from './macros';
import { createOutline } from './outline';
import { createCResolver } from './resolve';
import { scanCDefs, withCFunctionNames } from './symbols';

// @c4mp/lang-c: the C language of c4mp as a pack (Phase 19, b1366). C is not built into the core: this is its only home.
// Nothing of c4mp is required at run time, only the node built-ins `path` and `fs` (the include resolver reads
// compile_commands.json and CMakeLists.txt). Outline, #include imports and calls (C4: calls.ts, and the function-name answers
// of symbols.ts); the parse is the core's grammar parse with the
// per-file macro retry (`retryMacros`, macros.ts). `.h` goes to C++ when both languages are selected (`yieldExtensions`).
// Decisions with their evidence are in README.md.

/** The C11 and C23 keywords: a rename to one of them is refused. */
const KEYWORDS = ('auto break case char const continue default do double else enum extern float for goto if inline int long register'
  + ' restrict return short signed sizeof static struct switch typedef union unsigned void volatile while _Alignas _Alignof _Atomic'
  + ' _Bool _Complex _Generic _Imaginary _Noreturn _Static_assert _Thread_local alignas alignof bool constexpr false nullptr'
  + ' static_assert thread_local true typeof typeof_unqual').split(' ');

const pack: LanguagePack = {
  apiVersion: 1,
  create(host: PackHost): LanguageSpec[] {
    const grammar = host.grammar('c');
    const outline = createOutline(host);
    return [{
      id: 'c',
      extensions: ['.c', '.h'],
      // C gives `.h` to C++ when both are selected: a header of a mixed project is often shared with C++ code, and the C++
      // grammar reads C headers. With `c` alone `.h` is C.
      yieldExtensions: ['.h'],
      // `Makefile` and `meson.build` mark a container of a C project (`CMakeLists.txt` is in the core's MANIFESTS already).
      manifests: { 'Makefile': 'C (Make)', 'meson.build': 'C (Meson)' },
      grammar,
      // Likely macros, only for a file with parse errors: the `__cplusplus` branches of a header, a macro inside a signature.
      retryMacros: cRetryTexts,
      smoke: [{ grammar: 'c', want: ['function_definition', 'struct_specifier', 'preproc_include'],
        snippet: '#include <stdio.h>\nstruct pt { int x; };\nint add(int a, int b) { return a + b; }\n' }],
      // C tests are built and run by the build (make, CMake): no test cases, no runner command.
      testRunner: { runners: [], unknown: 'C tests are built and run by the build (make, CMake)' },
      outline,
      outlineTypes: true,
      imports: createImports(host),
      // Rename rules: ASCII letters, digits and `_` (C11 without universal names), the keywords above.
      identifier: {
        rule: /^[A-Za-z_][A-Za-z0-9_]*$/,
        label: 'C',
        keywords: KEYWORDS,
      },
      calls: createCalls(host),
      // What each file defines and declares (scanCDefs), from the scan's parse and outline, kept in the parse cache: the resolver
      // parses only the files the scan did not hand it (a header read by C++ in a mixed project).
      resolverFacts: scanCDefs,
      resolver: (repoRoot, sourceFiles, factsOf) => withCFunctionNames(createCResolver(host, repoRoot, sourceFiles), repoRoot, sourceFiles, {
        parse: (code, file) => host.parseWithGrammar('c', grammar, code, file), outline, release: host.releaseTree,
        log: (event, data) => host.log('c-resolve', event, data), ...host.resolveKit,
      }, factsOf),
    }];
  },
};

export = pack;
