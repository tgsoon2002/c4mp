import { defineLanguage } from '../define';
import { builtinGrammar } from '../webTreeSitter';
import { extractPythonOutline } from './outline';
import { extractPythonImports } from './imports';
import { createPythonResolver } from './resolve';
import { extractPythonCalls } from './calls';
import { createPythonSubmodules, pythonImportNames } from './submodules';

export const pythonHandler = defineLanguage({
  id: 'python',
  extensions: ['.py'],
  lineComment: ['//', '#'],
  testFiles: ['**/test_*.py'],
  grammar: builtinGrammar('python'),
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
  // LP-3b: rename rules. Test cases are `Class.test_x` definitions; dunder methods are called implicitly.
  identifier: {
    rule: /^[A-Za-z_]\w*$/,
    label: 'Python',
    keywords: 'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' '),
    implicit: /^__\w+__$/,
  },
  testCaseNames: 'dotted',
  outline: extractPythonOutline,
  outlineTypes: false,
  imports: extractPythonImports,
  resolver: createPythonResolver,
  submodules: { names: pythonImportNames, linker: createPythonSubmodules },
  calls: extractPythonCalls,
});

export default pythonHandler;
