import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import type { LanguageDescriptor } from '../../../src/languages/define';
import { parseErrorCount, releaseTree, treeSitterRuntime, wasmHeapBytes } from '../../../src/languages/treesitter';
import { RUBYSHOP, loadRuby, PACK } from './helpers';

// b597 (LG-7, the Ruby part of LG-0 b590): the grammar. It is built from tree-sitter-ruby@0.23.1 (ABI 14, with an external scanner) by
// scripts/build-grammar.sh (never run here; the wasm is committed), pinned by sha256 in c4mp-pack.json and SOURCE.txt,
// loads in this Jest next to the other languages, and parses the same file again and again in one process without ERROR
// nodes (the swift calloc bug of b1071 showed up only on the 2nd parse in a process).

const WASM = path.join(PACK, 'grammars', 'ruby.wasm');
const sha256 = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const rubyFiles = (): string[] => fs.readdirSync(RUBYSHOP, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith('.rb') && !/[\\/](?:vendor|tmp|log)[\\/]/.test(e.parentPath))
  .map((e) => path.join(e.parentPath, e.name)).sort();

let rb: LanguageDescriptor;
beforeAll(async () => { rb = await loadRuby(); });

describe('ruby.wasm', () => {
  const source = fs.readFileSync(path.join(PACK, 'grammars', 'SOURCE.txt'), 'utf8');
  const row = source.split('\n').find((l) => l.startsWith('ruby.wasm '))!.split(/\s+/);

  it('is a wasm file whose bytes, size, version and ABI SOURCE.txt, the manifest and the licence agree on', () => {
    const bytes = fs.readFileSync(WASM);
    expect(bytes.subarray(0, 8).toString('hex')).toBe('0061736d01000000');
    expect(row.slice(0, 5)).toEqual(['ruby.wasm', 'tree-sitter-ruby@0.23.1', '.', 'abi=14', `bytes=${bytes.length}`]);
    expect(source).toContain(`# sha256: ${sha256(WASM)}`);
    expect(source).toContain('tree-sitter-cli 0.26.13');
    expect(JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars).toEqual([{ name: 'ruby', file: 'grammars/ruby.wasm', sha256: sha256(WASM) }]);
    const licence = fs.readFileSync(path.join(PACK, 'grammars', 'LICENSE.tree-sitter-ruby'), 'utf8');
    expect(licence).toContain('The MIT License (MIT)');
    expect(licence).toContain('Copyright (c) 2016 Rob Rix');
  });

  it('the build script names the same grammar version and CLI as SOURCE.txt, and the core script the same CLI', () => {
    const script = fs.readFileSync(path.join(PACK, 'scripts', 'build-grammar.sh'), 'utf8');
    expect(script).toContain('GRAMMAR_SPEC="tree-sitter-ruby@0.23.1"');
    const cli = /CLI_VERSION="([\d.]+)"/.exec(script)![1];
    expect(fs.readFileSync(path.join(PACK, '..', '..', 'scripts', 'build-grammars.sh'), 'utf8')).toContain(`CLI_VERSION="${cli}"`);
    expect(spawnSync('bash', ['-n', path.join(PACK, 'scripts', 'build-grammar.sh')]).status).toBe(0);
  });

  it('loads in the runtime (web-tree-sitter 0.27) at ABI 14 next to the other languages', () => {
    const language = treeSitterRuntime().Language.loadSync(fs.readFileSync(WASM) as unknown as WebAssembly.Module);
    expect(language.abiVersion).toBe(14);
    expect(language.name ?? 'ruby').toBe('ruby');   // the wasm carries no name metadata (null)
    expect(rb.parse('x = 1\n', 'a.rb').rootNode.type).toBe('program');   // and through the pack's own handle
  });
});

describe('repeated parses in one process', () => {
  it('every rubyshop file parses without an ERROR or MISSING node, 100 times each', () => {
    const files = rubyFiles();
    expect(files.length).toBe(18);
    for (const f of files) {
      const code = fs.readFileSync(f, 'utf8');
      for (let i = 0; i < 100; i++) {
        const tree = rb.parse(code, path.basename(f));
        const errors = parseErrorCount(tree);
        releaseTree(tree);
        if (errors !== 0) throw new Error(`${path.relative(RUBYSHOP, f)}: ${errors} parse errors on parse #${i + 1}`);
      }
    }
  });

  it('a broken file reports its error the same way every time, and the clean one after it is still clean', () => {
    const broken = 'class A\n  def (\n  def ok; end\nend\n';
    const clean = 'class A\n  def ok; end\nend\n';
    const counts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const a = rb.parse(broken, 'b.rb');
      counts.push(parseErrorCount(a));
      releaseTree(a);
      const b = rb.parse(clean, 'c.rb');
      expect(parseErrorCount(b)).toBe(0);
      releaseTree(b);
    }
    expect(new Set(counts).size).toBe(1);
    expect(counts[0]).toBeGreaterThan(0);
  });

  it('the wasm heap does not grow with the number of parses (trees are released)', () => {
    const code = fs.readFileSync(path.join(RUBYSHOP, 'lib', 'rubyshop', 'order.rb'), 'utf8');
    for (let i = 0; i < 50; i++) releaseTree(rb.parse(code, 'order.rb'));
    const before = wasmHeapBytes();
    for (let i = 0; i < 500; i++) releaseTree(rb.parse(code, 'order.rb'));
    const after = wasmHeapBytes();
    if (before !== null && after !== null) expect(after - before).toBeLessThanOrEqual(1 << 20);
  });
});
