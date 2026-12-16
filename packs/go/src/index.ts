import type { LanguagePack, LanguageSpec, PackHost } from './kit';
import { createCalls, packageScope } from './calls';
import { createImports } from './imports';
import { createOutline } from './outline';
import { createGoResolver } from './resolve';

// @c4mp/lang-go: the Go language of c4mp as a pack (Phase 39, b595 LG-5). Go is not built into the core and never will
// be: this is its only home. Nothing of c4mp is required at run time, only the node built-ins `path` and `fs` (the
// resolver reads go.mod / go.work). Decisions with their evidence are in README.md.

/** Go keywords (the spec's 25). Predeclared names (`string`, `len`, `nil`) may be redeclared, so they are no keywords. */
const KEYWORDS = 'break default func interface select case defer go map struct chan else goto package switch const fallthrough if range type continue for import return var'.split(' ');

const pack: LanguagePack = {
  apiVersion: 1,
  create(host: PackHost): LanguageSpec[] {
    return [{
      id: 'go',
      extensions: ['.go'],
      lineComment: ['//'],
      // `go.mod` is also in the core's MANIFESTS (tech 'Go'); `go.work` is the workspace file. The module path is not a label:
      // a manifest maps a file name to one fixed text.
      manifests: { 'go.mod': 'Go', 'go.work': 'Go (workspace)' },
      // `go build` ignores `testdata` (and `vendor`, which the core skips everywhere): its Go files are fixtures of tools,
      // often deliberately broken or in another package, never part of the module's packages.
      ignoreDirs: ['testdata'],
      testFiles: ['**/*_test.go'],
      grammar: host.grammar('go'),
      smoke: [{ grammar: 'go', want: ['function_declaration', 'method_declaration', 'import_spec'],
        snippet: 'package demo\n\nimport "fmt"\n\ntype Box struct{ size int }\n\nfunc (b *Box) Size() int { return b.size }\n\nfunc add(x, y int) int { return x + y }\n\nfunc main() { fmt.Println(add(1, 2)) }\n' }],
      // `go test` runs TestXxx, BenchmarkXxx, FuzzXxx and ExampleXxx of a _test.go file: the word, then anything but a lowercase
      // letter (`Testfoo` is a helper). TestMain(m *testing.M) is the package's setup, not a test.
      testCases: { names: /^(?:Test(?!Main$)|Benchmark|Fuzz|Example)(?![a-z])/ },
      // `go test ./<package folder> -run '^Name$' -bench '^Name$'`: -run ignores benchmarks and -bench ignores tests, so one
      // line runs a test, an example, a fuzz seed corpus or a benchmark. The folder is the test file's, relative to the
      // module root (the container root, where go.mod is: `./.` for a file at the root).
      testRunner: {
        runners: [{ id: 'go', command: `go test ./$(dirname "{file}") -run '^{nameRegex}$' -bench '^{nameRegex}$'`, detect: [{ file: 'go.mod' }, { file: 'go.work' }] }],
      },
      // Rename rules: Unicode letters and digits and `_` (the spec); `init` and `main` are called by the runtime.
      identifier: {
        rule: /^[\p{L}_][\p{L}\p{Nd}_]*$/u,
        label: 'Go',
        keywords: KEYWORDS,
        implicit: /^(?:init|main)$/,
      },
      testCaseNames: 'dotted',
      outline: createOutline(host),
      outlineTypes: true,
      imports: createImports(host),
      resolver: (repoRoot, sourceFiles) => createGoResolver(host, repoRoot, sourceFiles),
      calls: createCalls(host),
      packageScope,
    }];
  },
};

export = pack;
