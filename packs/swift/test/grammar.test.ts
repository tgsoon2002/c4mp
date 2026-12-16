import * as fs from 'fs';
import * as path from 'path';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { parseErrorCount, releaseTree, treeSitterRuntime, wasmHeapBytes } from '../../../src/languages/treesitter';
import type { LanguageDescriptor } from '../../../src/languages/define';

// LP-8e (b1065): the grammar of the pack (tree-sitter-swift 0.7.1, ABI 14, the built-in swift.wasm unchanged) loads in this runtime,
// and parses the same file again and again in one process without ERROR nodes and without the wasm heap growing. This is the
// grammar of the calloc bug (b1071): tree-sitter-swift's src/scanner.c created its state with calloc(0, sizeof(struct ScannerState));
// the wasm was rebuilt with calloc(1, ...). The old wasm parsed the first file of a process cleanly and every later one with errors,
// so these tests parse each file many times. The grammar version stays 0.7.1 (b159: shipped with an npm overrides entry for its
// tree-sitter peer; the wasm grammar needs neither that entry nor tree-sitter-cli).

const PACK = path.resolve(__dirname, '..');
const FIXTURES = path.join(PACK, '..', '..', 'test', 'fixtures');
const OWN = path.join(PACK, 'test', 'fixtures');
const FILES = [
  path.join(FIXTURES, 'swiftshop', 'Sources', 'Shop', 'Shop.swift'), path.join(FIXTURES, 'swiftshop', 'Sources', 'Shop', 'Util', 'Money.swift'),
  path.join(FIXTURES, 'swiftshop', 'Kit', 'Kit.swift'), path.join(FIXTURES, 'swiftshop', 'Kit', 'Format.swift'),
  path.join(FIXTURES, 'swiftshop', 'Tests', 'ShopTests', 'ShopTests.swift'), path.join(FIXTURES, 'swiftshop', 'Package.swift'),
  // odd/protocols_ext.swift is left out: it has 2 ERROR nodes on the first parse already (a grammar limit, not the scanner), so it is no clean sample
  path.join(OWN, 'odd', 'closures_builders.swift'), path.join(OWN, 'odd', 'ifdef.swift'),
  path.join(OWN, 'swiftpkgs', 'Tests', 'CoreTests', 'CoreTests.swift'), path.join(OWN, 'swiftpkgs', 'Plugins', 'Gen', 'Gen.swift'),
];

let swift: LanguageDescriptor;
beforeAll(() => {
  const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
  if ('problems' in res) throw new Error(res.problems.join('\n'));
  swift = res.descriptors[0];
});

describe('swift.wasm', () => {
  it('loads in the runtime at ABI 14 and SOURCE.txt names the package, ABI, size and the scanner patch', () => {
    const bytes = fs.readFileSync(path.join(PACK, 'grammars', 'swift.wasm'));
    const language = treeSitterRuntime().Language.loadSync(bytes as unknown as WebAssembly.Module);
    expect(language.abiVersion).toBe(14);
    const source = fs.readFileSync(path.join(PACK, 'grammars', 'SOURCE.txt'), 'utf8');
    expect(source).toContain('package: tree-sitter-swift@0.7.1');
    expect(source).toContain('abi: 14');
    expect(source).toContain(`bytes: ${bytes.length}`);
    expect(source).toContain('calloc(1, ...) (b1071');
    expect(fs.readFileSync(path.join(PACK, 'grammars', 'LICENSE.tree-sitter-swift'), 'utf8')).toContain('MIT License');
  });
});

describe('repeated parses in one process', () => {
  it('every clean fixture file parses without an ERROR or MISSING node, 100 times each', () => {
    for (const f of FILES) {
      const code = fs.readFileSync(f, 'utf8');
      for (let i = 0; i < 100; i++) {
        const tree = swift.parse(code, path.basename(f));
        const errors = parseErrorCount(tree);
        releaseTree(tree);
        if (errors !== 0) throw new Error(`${path.relative(PACK, f)}: ${errors} parse errors on parse #${i + 1}`);
      }
    }
  });

  it('string interpolation, raw and multi-line strings, regex literals and comments (the scanner\'s state) parse the same 100 times', () => {
    const code = 'let a = "x\\(b + 1)y"\nlet r = #"raw \\(no)"#\nlet m = """\n  line \\(a)\n  """\n/* block /* nested */ */\nlet re = /a+b/\nfunc f() -> Int { a.count }\n';
    for (let i = 0; i < 100; i++) {
      const tree = swift.parse(code, 's.swift');
      const errors = parseErrorCount(tree);
      releaseTree(tree);
      if (errors !== 0) throw new Error(`strings: ${errors} parse errors on parse #${i + 1}`);
    }
  });

  it('a broken file reports its error the same way every time, and the clean one after it is still clean', () => {
    const broken = 'class K: { func f(: { } \nlet s = "unterminated';
    const clean = 'class K { func f() { } }\n';
    const counts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const a = swift.parse(broken, 'b.swift');
      counts.push(parseErrorCount(a));
      releaseTree(a);
      const b = swift.parse(clean, 'c.swift');
      expect(parseErrorCount(b)).toBe(0);
      releaseTree(b);
    }
    expect(new Set(counts).size).toBe(1);
    expect(counts[0]).toBeGreaterThan(0);
  });

  it('the wasm heap does not grow with the number of parses (trees are released)', () => {
    const code = fs.readFileSync(path.join(FIXTURES, 'swiftshop', 'Tests', 'ShopTests', 'ShopTests.swift'), 'utf8');
    for (let i = 0; i < 50; i++) releaseTree(swift.parse(code, 'ShopTests.swift'));
    const before = wasmHeapBytes();
    for (let i = 0; i < 500; i++) releaseTree(swift.parse(code, 'ShopTests.swift'));
    const after = wasmHeapBytes();
    if (before !== null && after !== null) expect(after - before).toBeLessThanOrEqual(1 << 20);
  });
});
