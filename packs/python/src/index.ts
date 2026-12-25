import type { LanguagePack, LanguageSpec, PackHost } from './kit';
import { createCalls } from './calls';
import { createImports } from './imports';
import { createOutline } from './outline';
import { createPythonResolver } from './resolve';
import { createImportNames, createPythonSubmodules } from './submodules';

// @c4mp/lang-python: the Python language of c4mp as a pack (Phase 39 LP-7, b1060). It is the code of the built-in
// handler (Project/src/languages/python/), rewritten to take the kit from the PackHost: nothing of c4mp is required at
// run time, only the node built-ins `path` (the resolver). The descriptor below must equal the built-in one field for
// field; test/parity.test.ts fails when the two drift.

const pack: LanguagePack = {
  apiVersion: 1,
  create(host: PackHost): LanguageSpec[] {
    return [{
      id: 'python',
      extensions: ['.py'],
      lineComment: ['//', '#'],
      testFiles: ['**/test_*.py'],
      grammar: host.grammar('python'),
      smoke: [{ grammar: 'python', want: ['function_definition', 'class_definition'],
        snippet: 'import os\n\ndef add(x, y):\n    return x + y\n\nclass Box:\n    def size(self):\n        return 1\n' }],
      // pytest and unittest: a `test*` function, or a `test*` method of a test class (`TestOrders.test_total`).
      testCases: { names: /^(?:[^.]+\.)?test[^.]*$/ },
      // pytest node id `file::Class::test_name`; pytest shows in its own ini files, conftest.py or a dependency.
      testRunner: {
        runners: [{ id: 'pytest', command: 'pytest "{file}::{name}"', detect: [
          { file: 'pytest.ini' }, { file: 'conftest.py' }, { file: 'pyproject.toml', contains: /\bpytest\b/ },
          { file: 'setup.cfg', contains: /^\[tool:pytest\]/m }, { file: 'tox.ini', contains: /^\[pytest\]/m },
          { file: /^requirements.*\.txt$/, contains: /^pytest\b/m },
        ] }],
        name: (n) => n.replace(/\./g, '::'),
      },
      // Rename rules. Test cases are `Class.test_x` definitions; dunder methods are called implicitly.
      identifier: {
        rule: /^[A-Za-z_]\w*$/,
        label: 'Python',
        keywords: 'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' '),
        implicit: /^__\w+__$/,
      },
      testCaseNames: 'dotted',
      outline: createOutline(host),
      outlineTypes: false,
      imports: createImports(host),
      resolver: (repoRoot, sourceFiles) => createPythonResolver(host, repoRoot, sourceFiles),
      submodules: { names: createImportNames(host), linker: createPythonSubmodules },
      calls: createCalls(host),
    }];
  },
};

export = pack;
