import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import type { LanguageDescriptor } from '../../../src/languages/define';
import { parseErrorCount, releaseTree, treeSitterRuntime, wasmHeapBytes } from '../../../src/languages/treesitter';
import { CSHOP, loadC, PACK } from './helpers';

// b1366 (C3): the grammar. It is built from tree-sitter-c@0.24.1 (ABI 15) by scripts/build-grammar.sh (never run here; the
// wasm is committed), pinned by sha256 in c4mp-pack.json and SOURCE.txt, loads in this Jest next to the other languages, and
// parses the same file again and again in one process without ERROR nodes (the swift calloc bug of b1071 showed up only on
// the 2nd parse in a process).

const WASM = path.join(PACK, 'grammars', 'c.wasm');
const sha256 = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const cFiles = (): string[] => fs.readdirSync(CSHOP, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && /\.[ch]$/.test(e.name))
  .map((e) => path.join(e.parentPath, e.name)).sort();

let c: LanguageDescriptor;
beforeAll(async () => { c = await loadC(); });

describe('c.wasm', () => {
  const source = fs.readFileSync(path.join(PACK, 'grammars', 'SOURCE.txt'), 'utf8');
  const row = source.split('\n').find((l) => l.startsWith('c.wasm '))!.split(/\s+/);

  it('is a wasm file whose bytes, size, version and ABI SOURCE.txt, the manifest and the licence agree on', () => {
    const bytes = fs.readFileSync(WASM);
    expect(bytes.subarray(0, 8).toString('hex')).toBe('0061736d01000000');
    expect(row.slice(0, 5)).toEqual(['c.wasm', 'tree-sitter-c@0.24.1', '.', 'abi=15', `bytes=${bytes.length}`]);
    expect(source).toContain(`# sha256: ${sha256(WASM)}`);
    expect(source).toContain('tree-sitter-cli 0.26.13');
    expect(JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars).toEqual([{ name: 'c', file: 'grammars/c.wasm', sha256: sha256(WASM) }]);
    const licence = fs.readFileSync(path.join(PACK, 'grammars', 'LICENSE.tree-sitter-c'), 'utf8');
    expect(licence).toContain('MIT License');
    expect(licence).toContain('Copyright (c) 2014 Max Brunsfeld');
  });

  it('the build script names the same grammar version and CLI as SOURCE.txt, and the core script the same CLI', () => {
    const script = fs.readFileSync(path.join(PACK, 'scripts', 'build-grammar.sh'), 'utf8');
    expect(script).toContain('GRAMMAR_SPEC="tree-sitter-c@0.24.1"');
    const cli = /CLI_VERSION="([\d.]+)"/.exec(script)![1];
    expect(fs.readFileSync(path.join(PACK, '..', '..', 'scripts', 'build-grammars.sh'), 'utf8')).toContain(`CLI_VERSION="${cli}"`);
    expect(spawnSync('bash', ['-n', path.join(PACK, 'scripts', 'build-grammar.sh')]).status).toBe(0);
  });

  it('loads in the runtime (web-tree-sitter 0.27) at ABI 15 next to the other languages', () => {
    const language = treeSitterRuntime().Language.loadSync(fs.readFileSync(WASM) as unknown as WebAssembly.Module);
    expect(language.abiVersion).toBe(15);
    expect(language.name).toBe('c');
    expect(c.parse('int x;\n', 'a.c').rootNode.type).toBe('translation_unit');   // and through the pack's own handle
  });
});

describe('repeated parses in one process', () => {
  it('every cshop file parses without an ERROR or MISSING node (after the macro retry), 100 times each', () => {
    const files = cFiles();
    expect(files.length).toBe(9);
    for (const f of files) {
      const code = fs.readFileSync(f, 'utf8');
      for (let i = 0; i < 100; i++) {
        const tree = c.parse(code, path.basename(f));
        const errors = parseErrorCount(tree);
        releaseTree(tree);
        if (errors !== 0) throw new Error(`${path.relative(CSHOP, f)}: ${errors} parse errors on parse #${i + 1}`);
      }
    }
  });

  it('a broken file reports its error the same way every time, and the clean one after it is still clean', () => {
    const broken = 'int f( {\nint ok(void) { return 0; }\n';
    const clean = 'int ok(void) { return 0; }\n';
    const counts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const a = c.parse(broken, 'b.c');
      counts.push(parseErrorCount(a));
      releaseTree(a);
      const b = c.parse(clean, 'c.c');
      expect(parseErrorCount(b)).toBe(0);
      releaseTree(b);
    }
    expect(new Set(counts).size).toBe(1);
    expect(counts[0]).toBeGreaterThan(0);
  });

  it('the wasm heap does not grow with the number of parses (trees are released)', () => {
    const code = fs.readFileSync(path.join(CSHOP, 'src', 'ledger.c'), 'utf8');
    for (let i = 0; i < 50; i++) releaseTree(c.parse(code, 'ledger.c'));
    const before = wasmHeapBytes();
    for (let i = 0; i < 500; i++) releaseTree(c.parse(code, 'ledger.c'));
    const after = wasmHeapBytes();
    if (before !== null && after !== null) expect(after - before).toBeLessThanOrEqual(1 << 20);
  });
});
