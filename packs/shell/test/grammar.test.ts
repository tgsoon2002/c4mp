import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import type { LanguageDescriptor } from '../../../src/languages/define';
import { parseErrorCount, releaseTree, treeSitterRuntime, wasmHeapBytes } from '../../../src/languages/treesitter';
import { loadShell, PACK, SHSHOP } from './helpers';

// b1370 (S1): the grammar. It is built from tree-sitter-bash@0.25.1 (ABI 15) by scripts/build-grammar.sh (never run here;
// the wasm is committed), pinned by sha256 in c4mp-pack.json and SOURCE.txt. It has an external scanner (heredocs), so it
// is parsed again and again in one process (the swift calloc bug of b1071 showed up only on the 2nd parse).

const WASM = path.join(PACK, 'grammars', 'bash.wasm');
const sha256 = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const scripts = (): string[] => fs.readdirSync(SHSHOP, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && /\.(?:sh|bash)$/.test(e.name))
  .map((e) => path.join(e.parentPath, e.name)).sort();

let sh: LanguageDescriptor;
beforeAll(async () => { sh = await loadShell(); });

describe('bash.wasm', () => {
  const source = fs.readFileSync(path.join(PACK, 'grammars', 'SOURCE.txt'), 'utf8');
  const row = source.split('\n').find((l) => l.startsWith('bash.wasm '))!.split(/\s+/);

  it('is a wasm file whose bytes, size, version and ABI SOURCE.txt, the manifest and the licence agree on', () => {
    const bytes = fs.readFileSync(WASM);
    expect(bytes.subarray(0, 8).toString('hex')).toBe('0061736d01000000');
    expect(row.slice(0, 5)).toEqual(['bash.wasm', 'tree-sitter-bash@0.25.1', '.', 'abi=15', `bytes=${bytes.length}`]);
    expect(source).toContain(`# sha256: ${sha256(WASM)}`);
    expect(source).toContain('tree-sitter-cli 0.26.13');
    expect(JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars).toEqual([{ name: 'bash', file: 'grammars/bash.wasm', sha256: sha256(WASM) }]);
    const licence = fs.readFileSync(path.join(PACK, 'grammars', 'LICENSE.tree-sitter-bash'), 'utf8');
    expect(licence).toContain('MIT License');
    expect(licence).toContain('Max Brunsfeld');
  });

  it('the build script names the same grammar version and CLI as SOURCE.txt, and the core script the same CLI', () => {
    const script = fs.readFileSync(path.join(PACK, 'scripts', 'build-grammar.sh'), 'utf8');
    expect(script).toContain('GRAMMAR_SPEC="tree-sitter-bash@0.25.1"');
    const cli = /CLI_VERSION="([\d.]+)"/.exec(script)![1];
    expect(fs.readFileSync(path.join(PACK, '..', '..', 'scripts', 'build-grammars.sh'), 'utf8')).toContain(`CLI_VERSION="${cli}"`);
    expect(spawnSync('bash', ['-n', path.join(PACK, 'scripts', 'build-grammar.sh')]).status).toBe(0);
  });

  it('loads in the runtime at ABI 15 next to the other languages', () => {
    const language = treeSitterRuntime().Language.loadSync(fs.readFileSync(WASM) as unknown as WebAssembly.Module);
    expect(language.abiVersion).toBe(15);
    expect(language.name).toBe('bash');
    expect(sh.parse('x=1\n', 'a.sh').rootNode.type).toBe('program');   // and through the pack's own handle
  });
});

describe('repeated parses in one process', () => {
  it('every shshop script parses without an ERROR or MISSING node, 100 times each', () => {
    const files = scripts();
    expect(files.length).toBe(5);
    for (const f of files) {
      const code = fs.readFileSync(f, 'utf8');
      for (let i = 0; i < 100; i++) {
        const tree = sh.parse(code, path.basename(f));
        const errors = parseErrorCount(tree);
        releaseTree(tree);
        if (errors !== 0) throw new Error(`${path.relative(SHSHOP, f)}: ${errors} parse errors on parse #${i + 1}`);
      }
    }
  });

  it('a broken file reports its error the same way every time, and the clean one after it is still clean', () => {
    const broken = 'f() {\n  if [ ; then\n}\n';
    const clean = 'cat <<EOF\nhi\nEOF\n';
    const counts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const a = sh.parse(broken, 'b.sh');
      counts.push(parseErrorCount(a));
      releaseTree(a);
      const b = sh.parse(clean, 'c.sh');
      expect(parseErrorCount(b)).toBe(0);
      releaseTree(b);
    }
    expect(new Set(counts).size).toBe(1);
    expect(counts[0]).toBeGreaterThan(0);
  });

  it('the wasm heap does not grow with the number of parses (the heredoc scanner frees what it takes)', () => {
    const code = 'cat <<A <<-B\n$x\nA\n\ty\nB\n'.repeat(20);
    for (let i = 0; i < 50; i++) releaseTree(sh.parse(code, 'h.sh'));
    const before = wasmHeapBytes();
    for (let i = 0; i < 500; i++) releaseTree(sh.parse(code, 'h.sh'));
    const after = wasmHeapBytes();
    if (before !== null && after !== null) expect(after - before).toBeLessThanOrEqual(1 << 20);
  });
});
