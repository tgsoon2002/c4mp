import type { LanguagePack, LanguageSpec, PackHost, Tree } from './kit';
import { createCalls } from './calls';
import { createImports } from './imports';
import { cppRetryTexts } from './macros';
import { createOutline, TEST_MACROS } from './outline';
import { createCppResolver } from './resolve';
import { scanDefs, withCallNames } from './symbols';

// @c4mp/lang-cpp: the C++ language of c4mp as a pack (Phase 39 LP-8d, b1064). It is the code of the built-in handler
// (Project/src/languages/cpp/), rewritten to take the kit from the PackHost: nothing of c4mp is required at run time,
// only the node built-ins `fs` and `path` (the resolver reads compile_commands.json and CMakeLists.txt). The descriptor
// below must equal the built-in one field for field; test/parity.test.ts fails when the two drift.
//
// Outline and #include imports; no stubs (an empty C++ body is normal). '.h' is treated as C++: the C++ grammar also
// parses C headers. CMakeLists.txt needs no manifest here: it is already in the core's MANIFESTS. The parse is the core's
// grammar parse with `blankMacros` and the per-file macro retry (`retryMacros`, a function: the best of its retry texts
// is kept, b1172); the pack only gives the texts.

const pack: LanguagePack = {
  apiVersion: 1,
  create(host: PackHost): LanguageSpec[] {
    const outline = createOutline(host);
    let parse: ((code: string, file: string) => Tree) | null = null;   // the core's parse of this spec (blankMacros, retryMacros), made on first use
    const spec: LanguageSpec = {
      id: 'cpp',
      extensions: ['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.hxx', '.h'],
      grammar: host.grammar('cpp'),
      // A line holding only `X_BEGIN_NAMESPACE` / `X_END_NAMESPACE` (fmt, Qt): a macro for `namespace x {` / `}`.
      // Blanked, so the declarations inside parse; namespaces add no element or name prefix anyway.
      blankMacros: /^[ \t]*[A-Z_][A-Z0-9_]*_(?:BEGIN|END)_NAMESPACE(?=[ \t]*\r?$)/gm,
      // Likely macros, only for a file with parse errors (b573, b1172): macros.ts.
      retryMacros: cppRetryTexts,
      ignoreDirs: ['cmake-build-*'],
      smoke: [{ grammar: 'cpp', want: ['function_definition', 'class_specifier', 'struct_specifier'],
        snippet: '#include <vector>\nstruct Pt { int x; };\nclass Box { public: int size() { return 1; } };\nint add(int x, int y) { return x + y; }\n' }],
      // gtest bodies, named by their macro call (`TEST(Suite, Name)`, outline.ts).
      testCases: { names: new RegExp(`^(?:${[...TEST_MACROS].join('|')})\\(`) },
      // gtest: no runner command, the test binary is known only to the build. `{name}` of a config template is
      // gtest's filter form, `TEST(Suite, Name)` -> `Suite.Name`.
      testRunner: {
        runners: [],
        name: (n) => n.replace(/^\w+\(\s*([^,]+?)\s*,\s*(.+?)\s*\)$/, '$1.$2'),
        unknown: 'the gtest binary is known only to the build (CMake)',
      },
      outline,
      outlineTypes: true,
      imports: createImports(host),
      // LP-3b: rename rules (b594 gave C++ calls, which switches `edit rename` on). `~` and `operator` names are not renamed.
      identifier: {
        rule: /^[A-Za-z_\x80-\uffff][\w\x80-\uffff]*$/,
        label: 'C++',
        keywords: 'alignas alignof and and_eq asm auto bitand bitor bool break case catch char char8_t char16_t char32_t class compl concept const consteval constexpr constinit const_cast continue co_await co_return co_yield decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public register reinterpret_cast requires return short signed sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while xor xor_eq'.split(' '),
      },
      calls: createCalls(host),
      // b594: the include resolver, plus the answers to the names a call reads (`fn f ...`, `type T ...`: symbols.ts), read with
      // the language's own parse (macros blanked and retried) and outline
      // b1207: what each file defines (scanDefs), taken from the scan's parse and outline and kept in the parse cache, so the
      // resolver parses only the files the scan did not hand it (a host before b1207 hands none: it parses them all)
      resolverFacts: scanDefs,
      resolver: (repoRoot, sourceFiles, factsOf) => withCallNames(createCppResolver(host, repoRoot, sourceFiles), repoRoot, sourceFiles, {
        parse: (code, file) => (parse ??= host.defineLanguage(spec).parse)(code, file), outline, release: host.releaseTree,
        log: (event, data) => host.log('cpp-resolve', event, data), ...host.resolveKit,
      }, factsOf),
    };
    return [spec];
  },
};

export = pack;
