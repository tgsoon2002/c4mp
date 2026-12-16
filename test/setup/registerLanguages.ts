import { registerBuiltinLanguages } from '../../src/languages/builtin';

// b1054 LP-3a: the language registry (src/languages/registry.ts) is filled at run time. The CLI fills it in its
// preAction hook (ensureLanguagesReady); jest runs this before every test file, in that file's own module registry,
// so `activeRegistry()` and everything derived from it work as in the CLI. The tree-sitter runtime itself is started
// by test/setup/languagesEnvironment.ts. A test that resets its modules (jest.resetModules / isolateModules) registers
// again itself.
registerBuiltinLanguages();
