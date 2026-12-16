import { TestEnvironment } from 'jest-environment-node';
import { initWasmRuntime } from '../../src/languages/webTreeSitter';

// b800: the jest test environment starts the tree-sitter runtime (web-tree-sitter) before a test file is loaded, as the
// CLI does in its preAction hook. A setup file's beforeAll would come too late: some test files parse while jest
// collects them (in a describe body). The runtime lives in treesitter.ts's process-wide slot (on the core `util`
// module), so every test file of a worker uses the one started here; its grammars load on first use.
// b1054: the language registry is module state, and each test file has its own module registry, so the languages are
// registered in the test file's context by test/setup/registerLanguages.ts (jest setupFiles), not here.
export default class LanguagesEnvironment extends TestEnvironment {
  async setup(): Promise<void> {
    await super.setup();
    await initWasmRuntime();
  }
}
