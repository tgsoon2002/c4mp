import * as fs from 'fs';
import * as path from 'path';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { parseErrorCount, releaseTree, treeSitterRuntime, wasmHeapBytes } from '../../../src/languages/treesitter';
import type { LanguageDescriptor } from '../../../src/languages/define';

// LP-8c (b1063): the grammar of the pack (tree-sitter-php 0.23.12, ABI 14, the built-in php.wasm unchanged) loads in this runtime, and
// parses the same file again and again in one process without ERROR nodes and without the wasm heap growing (the swift calloc bug
// of b1071 showed up only on the 2nd parse in a process). tree-sitter-php has an external scanner (common/scanner.h): its create()
// is ts_calloc(1, sizeof(Scanner)), no calloc(0). The built-in handler reads every file with this grammar (the HTML around <?php ?>
// included), so the pack ships it alone; php_only.wasm is used by nothing.

const PACK = path.resolve(__dirname, '..');
const FIXTURES = path.join(PACK, '..', '..', 'test', 'fixtures');
const FILES = ['phpshop/src/Models/Order.php', 'phpshop/src/Util/Money.php', 'phpshop/public/index.php', 'phpshop/views/list.php', 'phpshop/tests/OrderTest.php',
  'phpcalls/src/Services/Billing.php', 'phpcalls/src/Models/Order.php', 'phpcalls/src/helpers.php', 'phplegacy/index.php', 'phplegacy/views/page.phtml'];

let php: LanguageDescriptor;
beforeAll(() => {
  const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
  if ('problems' in res) throw new Error(res.problems.join('\n'));
  php = res.descriptors[0];
});

describe('php.wasm', () => {
  it('loads in the runtime at ABI 14 and SOURCE.txt names the package, ABI and size', () => {
    const bytes = fs.readFileSync(path.join(PACK, 'grammars', 'php.wasm'));
    const language = treeSitterRuntime().Language.loadSync(bytes as unknown as WebAssembly.Module);
    expect(language.abiVersion).toBe(14);
    const source = fs.readFileSync(path.join(PACK, 'grammars', 'SOURCE.txt'), 'utf8');
    expect(source).toContain('package: tree-sitter-php@0.23.12');
    expect(source).toContain('abi: 14');
    expect(source).toContain(`bytes: ${bytes.length}`);
    expect(fs.readFileSync(path.join(PACK, 'grammars', 'LICENSE.tree-sitter-php'), 'utf8')).toContain('MIT License');
  });

  it('reads the HTML around PHP (text nodes) and a file without a PHP tag', () => {
    const t = php.parse('<html><?php function f() {} ?></html>\n', 'a.phtml');
    expect(t.rootNode.hasError).toBe(false);
    expect(t.rootNode.namedChildren.map((c) => c.type)).toEqual(expect.arrayContaining(['text', 'function_definition']));
    releaseTree(t);
    const plain = php.parse('just text\n', 'b.php');
    expect(plain.rootNode.namedChildren.map((c) => c.type)).toEqual(['text']);
    releaseTree(plain);
  });
});

describe('repeated parses in one process', () => {
  it('every fixture file parses without an ERROR or MISSING node, 100 times each', () => {
    for (const f of FILES) {
      const code = fs.readFileSync(path.join(FIXTURES, f), 'utf8');
      for (let i = 0; i < 100; i++) {
        const tree = php.parse(code, path.basename(f));
        const errors = parseErrorCount(tree);
        releaseTree(tree);
        if (errors !== 0) throw new Error(`${f}: ${errors} parse errors on parse #${i + 1}`);
      }
    }
  });

  it('heredoc, nowdoc and string interpolation (the scanner\'s state) parse the same 100 times', () => {
    const code = '<?php\n$a = <<<EOT\nHello {$x->y} and $z\nEOT;\n$b = <<<\'RAW\'\nno $interp\nRAW;\necho "x{$a[1]}y";\nfunction f() { return <<<X\n  a\n  X; }\n';
    for (let i = 0; i < 100; i++) {
      const tree = php.parse(code, 'h.php');
      const errors = parseErrorCount(tree);
      releaseTree(tree);
      if (errors !== 0) throw new Error(`heredoc: ${errors} parse errors on parse #${i + 1}`);
    }
  });

  it('a broken file reports its error the same way every time, and the clean one after it is still clean', () => {
    const broken = '<?php\nclass K extends { function f(: { } \n<<<EOT\nunterminated';
    const clean = '<?php\nclass K { function f() { } }\n';
    const counts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const a = php.parse(broken, 'b.php');
      counts.push(parseErrorCount(a));
      releaseTree(a);
      const b = php.parse(clean, 'c.php');
      expect(parseErrorCount(b)).toBe(0);
      releaseTree(b);
    }
    expect(new Set(counts).size).toBe(1);
    expect(counts[0]).toBeGreaterThan(0);
  });

  it('the wasm heap does not grow with the number of parses (trees are released)', () => {
    const code = fs.readFileSync(path.join(FIXTURES, 'phpcalls', 'src', 'Services', 'Billing.php'), 'utf8');
    for (let i = 0; i < 50; i++) releaseTree(php.parse(code, 'Billing.php'));
    const before = wasmHeapBytes();
    for (let i = 0; i < 500; i++) releaseTree(php.parse(code, 'Billing.php'));
    const after = wasmHeapBytes();
    if (before !== null && after !== null) expect(after - before).toBeLessThanOrEqual(1 << 20);
  });
});
