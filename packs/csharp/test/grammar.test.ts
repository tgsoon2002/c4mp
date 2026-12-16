import * as fs from 'fs';
import * as path from 'path';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { parseErrorCount, releaseTree, treeSitterRuntime, wasmHeapBytes } from '../../../src/languages/treesitter';
import type { LanguageDescriptor } from '../../../src/languages/define';

// LP-8b (b1062): the grammar of the pack (tree-sitter-c-sharp 0.23.1, ABI 14, 5.9 MB, the built-in wasm unchanged) loads in this
// runtime, and parses the same file again and again in one process without ERROR nodes and without the wasm heap growing
// (the swift calloc bug of b1071 showed up only on the 2nd parse in a process). tree-sitter-c-sharp's scanner has no calloc.

const PACK = path.resolve(__dirname, '..');
const FIXTURES = path.join(PACK, '..', '..', 'test', 'fixtures');
const FILES = ['csharpshop/Shop/Order.cs', 'csharpshop/Shop/Checkout.cs', 'csharpshop/Shop/OrderTests.cs', 'csharpcalls/Program.cs', 'csharpcalls/Models/Order.cs', 'csharpcalls/Services/Billing.cs'];

let cs: LanguageDescriptor;
beforeAll(() => {
  const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
  if ('problems' in res) throw new Error(res.problems.join('\n'));
  cs = res.descriptors[0];
});

describe('csharp.wasm', () => {
  it('loads in the runtime at ABI 14 and SOURCE.txt names the package, ABI and size', () => {
    const wasm = path.join(PACK, 'grammars', 'csharp.wasm');
    const bytes = fs.readFileSync(wasm);
    const language = treeSitterRuntime().Language.loadSync(bytes as unknown as WebAssembly.Module);
    expect(language.abiVersion).toBe(14);
    const source = fs.readFileSync(path.join(PACK, 'grammars', 'SOURCE.txt'), 'utf8');
    expect(source).toContain('package: tree-sitter-c-sharp@0.23.1');
    expect(source).toContain('abi: 14');
    expect(source).toContain(`bytes: ${bytes.length}`);
    expect(fs.readFileSync(path.join(PACK, 'grammars', 'LICENSE.tree-sitter-c-sharp'), 'utf8')).toContain('MIT License');
  });
});

describe('repeated parses in one process', () => {
  it('every fixture file parses without an ERROR or MISSING node, 100 times each', () => {
    for (const f of FILES) {
      const code = fs.readFileSync(path.join(FIXTURES, f), 'utf8');
      for (let i = 0; i < 100; i++) {
        const tree = cs.parse(code, path.basename(f));
        const errors = parseErrorCount(tree);
        releaseTree(tree);
        if (errors !== 0) throw new Error(`${f}: ${errors} parse errors on parse #${i + 1}`);
      }
    }
  });

  it('a broken file reports its error the same way every time, and the clean one after it is still clean', () => {
    const broken = 'namespace A { class K : B, { void f(: { } \n';
    const clean = 'namespace A { class K { void F() { } } }\n';
    const counts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const a = cs.parse(broken, 'b.cs');
      counts.push(parseErrorCount(a));
      releaseTree(a);
      const b = cs.parse(clean, 'c.cs');
      expect(parseErrorCount(b)).toBe(0);
      releaseTree(b);
    }
    expect(new Set(counts).size).toBe(1);
    expect(counts[0]).toBeGreaterThan(0);
  });

  it('the wasm heap does not grow with the number of parses (trees are released)', () => {
    const code = fs.readFileSync(path.join(FIXTURES, 'csharpcalls', 'Program.cs'), 'utf8');
    for (let i = 0; i < 50; i++) releaseTree(cs.parse(code, 'Program.cs'));
    const before = wasmHeapBytes();
    for (let i = 0; i < 500; i++) releaseTree(cs.parse(code, 'Program.cs'));
    const after = wasmHeapBytes();
    if (before !== null && after !== null) expect(after - before).toBeLessThanOrEqual(1 << 20);
  });
});
