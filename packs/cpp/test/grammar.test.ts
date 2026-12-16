import * as fs from 'fs';
import * as path from 'path';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { parseErrorCount, releaseTree, treeSitterRuntime, wasmHeapBytes } from '../../../src/languages/treesitter';
import type { LanguageDescriptor } from '../../../src/languages/define';

// LP-8d (b1064): the grammar of the pack (tree-sitter-cpp 0.23.4, ABI 14, the built-in cpp.wasm unchanged) loads in this runtime, and
// parses the same file again and again in one process the same way, without the wasm heap growing (the swift calloc bug of b1071
// showed up only on the 2nd parse in a process). tree-sitter-cpp has an external scanner (raw string literals). The macro retry
// (b573, b1172) parses a file with errors up to three times: the trees not kept must be freed too (flat heap on such a file).

const PACK = path.resolve(__dirname, '..');
const FIXTURES = path.join(PACK, '..', '..', 'test', 'fixtures');
const CLEAN = ['cppshop/include/shop/util.h', 'cppshop/libs/gtest/gtest/gtest.h', 'cppshop/src/main.cpp', 'cppshop/src/order.cpp', 'cppshop/src/order.hpp',
  'cppshop/test/order_test.cpp'];
const RETRIED = path.join(PACK, 'test', 'fixtures', 'odd', 'macros_b573.cpp');

let cpp: LanguageDescriptor;
beforeAll(() => {
  const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
  if ('problems' in res) throw new Error(res.problems.join('\n'));
  cpp = res.descriptors[0];
});

describe('cpp.wasm', () => {
  it('loads in the runtime at ABI 14 and SOURCE.txt names the package, ABI and size', () => {
    const bytes = fs.readFileSync(path.join(PACK, 'grammars', 'cpp.wasm'));
    const language = treeSitterRuntime().Language.loadSync(bytes as unknown as WebAssembly.Module);
    expect(language.abiVersion).toBe(14);
    const source = fs.readFileSync(path.join(PACK, 'grammars', 'SOURCE.txt'), 'utf8');
    expect(source).toContain('package: tree-sitter-cpp@0.23.4');
    expect(source).toContain('abi: 14');
    expect(source).toContain(`bytes: ${bytes.length}`);
    expect(fs.readFileSync(path.join(PACK, 'grammars', 'LICENSE.tree-sitter-cpp'), 'utf8')).toContain('MIT License');
  });

  it('reads raw strings (the external scanner) and a C header', () => {
    const t = cpp.parse('auto s = R"x(a ) " b)x";\nauto u = u8R"(plain)";\nint f() { return 1; }\n', 'a.cpp');
    expect(t.rootNode.hasError).toBe(false);
    expect(t.rootNode.descendantsOfType('raw_string_literal')).toHaveLength(2);
    releaseTree(t);
    const c = cpp.parse('#ifndef A_H\n#define A_H\ntypedef struct { int x; } pt;\nint add(int, int);\n#endif\n', 'a.h');
    expect(c.rootNode.hasError).toBe(false);
    releaseTree(c);
  });
});

describe('repeated parses in one process', () => {
  it('every cppshop file parses without an ERROR or MISSING node, 100 times each', () => {
    for (const f of CLEAN) {
      const code = fs.readFileSync(path.join(FIXTURES, f), 'utf8');
      for (let i = 0; i < 100; i++) {
        const tree = cpp.parse(code, path.basename(f));
        const errors = parseErrorCount(tree);
        releaseTree(tree);
        if (errors !== 0) throw new Error(`${f}: ${errors} parse errors on parse #${i + 1}`);
      }
    }
  });

  it('a file the macro retry parses again gives the same error count every time, and the clean one after it is still clean', () => {
    const retried = fs.readFileSync(RETRIED, 'utf8');
    const clean = 'class K { void f() { } };\n';
    const counts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const a = cpp.parse(retried, 'macros.cpp');
      counts.push(parseErrorCount(a));
      releaseTree(a);
      const b = cpp.parse(clean, 'c.cpp');
      expect(parseErrorCount(b)).toBe(0);
      releaseTree(b);
    }
    expect(new Set(counts).size).toBe(1);
  });

  it('the wasm heap does not grow with the number of parses, the retried file included (trees not kept are released)', () => {
    for (const code of [fs.readFileSync(path.join(FIXTURES, 'cppshop', 'src', 'order.cpp'), 'utf8'), fs.readFileSync(RETRIED, 'utf8')]) {
      for (let i = 0; i < 50; i++) releaseTree(cpp.parse(code, 'x.cpp'));
      const before = wasmHeapBytes();
      for (let i = 0; i < 300; i++) releaseTree(cpp.parse(code, 'x.cpp'));
      const after = wasmHeapBytes();
      if (before !== null && after !== null) expect(after - before).toBeLessThanOrEqual(1 << 20);
    }
  });
});
