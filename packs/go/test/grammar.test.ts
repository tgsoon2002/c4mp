import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import type { LanguageDescriptor } from '../../../src/languages/define';
import { parseErrorCount, releaseTree, treeSitterRuntime, wasmHeapBytes } from '../../../src/languages/treesitter';
import { GOSHOP, loadGo, PACK } from './helpers';

// b595 (LG-5, the Go part of LG-0 b590): the grammar. It is built from tree-sitter-go@0.25.0 (ABI 15) by
// scripts/build-grammar.sh (never run here; the wasm is committed), pinned by sha256 in c4mp-pack.json and SOURCE.txt,
// loads in this Jest next to the other languages, and parses the same file again and again in one process without ERROR
// nodes (the swift calloc bug of b1071 showed up only on the 2nd parse in a process).

const WASM = path.join(PACK, 'grammars', 'go.wasm');
const sha256 = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const goFiles = (): string[] => fs.readdirSync(GOSHOP, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith('.go') && !e.parentPath.includes(`${path.sep}vendor`) && !e.parentPath.includes(`${path.sep}testdata`))
  .map((e) => path.join(e.parentPath, e.name)).sort();

let go: LanguageDescriptor;
beforeAll(async () => { go = await loadGo(); });

describe('go.wasm', () => {
  const source = fs.readFileSync(path.join(PACK, 'grammars', 'SOURCE.txt'), 'utf8');
  const row = source.split('\n').find((l) => l.startsWith('go.wasm '))!.split(/\s+/);

  it('is a wasm file whose bytes, size, version and ABI SOURCE.txt, the manifest and the licence agree on', () => {
    const bytes = fs.readFileSync(WASM);
    expect(bytes.subarray(0, 8).toString('hex')).toBe('0061736d01000000');
    expect(row.slice(0, 5)).toEqual(['go.wasm', 'tree-sitter-go@0.25.0', '.', 'abi=15', `bytes=${bytes.length}`]);
    expect(source).toContain(`# sha256: ${sha256(WASM)}`);
    expect(source).toContain('tree-sitter-cli 0.26.13');
    expect(JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars).toEqual([{ name: 'go', file: 'grammars/go.wasm', sha256: sha256(WASM) }]);
    const licence = fs.readFileSync(path.join(PACK, 'grammars', 'LICENSE.tree-sitter-go'), 'utf8');
    expect(licence).toContain('MIT License');
    expect(licence).toContain('Copyright (c) 2014 Max Brunsfeld');
  });

  it('the build script names the same grammar version and CLI as SOURCE.txt, and the core script the same CLI', () => {
    const script = fs.readFileSync(path.join(PACK, 'scripts', 'build-grammar.sh'), 'utf8');
    expect(script).toContain('GRAMMAR_SPEC="tree-sitter-go@0.25.0"');
    const cli = /CLI_VERSION="([\d.]+)"/.exec(script)![1];
    expect(fs.readFileSync(path.join(PACK, '..', '..', 'scripts', 'build-grammars.sh'), 'utf8')).toContain(`CLI_VERSION="${cli}"`);
    expect(spawnSync('bash', ['-n', path.join(PACK, 'scripts', 'build-grammar.sh')]).status).toBe(0);
  });

  it('loads in the runtime (web-tree-sitter 0.27) at ABI 15 next to the other languages', () => {
    const language = treeSitterRuntime().Language.loadSync(fs.readFileSync(WASM) as unknown as WebAssembly.Module);
    expect(language.abiVersion).toBe(15);
    expect(language.name).toBe('go');
    expect(go.parse('package p\n', 'a.go').rootNode.type).toBe('source_file');   // and through the pack's own handle
  });
});

describe('the new(expr) patch (b1190)', () => {
  const PATCH = 'tree-sitter-go-0.25.0-new-expr.patch';
  const FIXTURE = path.join(PACK, 'test', 'fixtures', 'go126', 'new_expr.go');
  /** The node type of the first argument of every new(...) call in `code`. */
  const newArgs = (code: string): string[] => {
    const tree = go.parse(code, 'n.go');
    try {
      return tree.rootNode.descendantsOfType('call_expression')
        .filter((c) => c?.childForFieldName('function')?.text === 'new')
        .map((c) => c!.childForFieldName('arguments')!.namedChild(0)!.type);
    } finally { releaseTree(tree); }
  };

  it('is recorded: SOURCE.txt names it with its sha256, the build script applies it, the package ships it', () => {
    const source = fs.readFileSync(path.join(PACK, 'grammars', 'SOURCE.txt'), 'utf8');
    expect(source).toContain(`# patch: ${PATCH} sha256 ${sha256(path.join(PACK, 'grammars', PATCH))}`);
    expect(source).toContain('src/parser.c regenerated');
    expect(fs.readFileSync(path.join(PACK, 'scripts', 'build-grammar.sh'), 'utf8')).toContain(`PATCH="${PATCH}"`);
    expect(fs.readFileSync(path.join(PACK, 'grammars', PATCH), 'utf8')).toContain('_special_argument_expression');
  });

  it('the Go 1.26 forms parse without an ERROR or MISSING node', () => {
    const tree = go.parse(fs.readFileSync(FIXTURE, 'utf8'), 'new_expr.go');
    expect(parseErrorCount(tree)).toBe(0);
    releaseTree(tree);
    expect(newArgs('package p\nvar a, b, c = new("x"), new(int64(600)), new(x + 1)\n'))
      .toEqual(['interpreted_string_literal', 'call_expression', 'binary_expression']);
    expect(newArgs('package p\nvar a, b, c = new(true), new(-x), new(xs[0])\n')).toEqual(['true', 'unary_expression', 'index_expression']);
  });

  it('a type argument keeps the tree 0.25.0 gave it (a bare name, *T and (T) stay types)', () => {
    expect(newArgs('package p\nvar a, b, c, d, e = new(int), new(Stack), new(pkg.T), new(*Stack), new((Stack))\n'))
      .toEqual(['type_identifier', 'type_identifier', 'qualified_type', 'pointer_type', 'parenthesized_type']);
    expect(newArgs('package p\nvar a, b, c = new([]int), new(map[string]int), new(G[int])\n')).toEqual(['slice_type', 'map_type', 'generic_type']);
  });
});

describe('repeated parses in one process', () => {
  it('every goshop file parses without an ERROR or MISSING node, 100 times each', () => {
    const files = goFiles();
    expect(files.length).toBe(10);
    for (const f of files) {
      const code = fs.readFileSync(f, 'utf8');
      for (let i = 0; i < 100; i++) {
        const tree = go.parse(code, path.basename(f));
        const errors = parseErrorCount(tree);
        releaseTree(tree);
        if (errors !== 0) throw new Error(`${path.relative(GOSHOP, f)}: ${errors} parse errors on parse #${i + 1}`);
      }
    }
  });

  it('a broken file reports its error the same way every time, and the clean one after it is still clean', () => {
    const broken = 'package p\nfunc ( {\nfunc ok() {}\n';
    const clean = 'package p\nfunc ok() {}\n';
    const counts: number[] = [];
    for (let i = 0; i < 20; i++) {
      const a = go.parse(broken, 'b.go');
      counts.push(parseErrorCount(a));
      releaseTree(a);
      const b = go.parse(clean, 'c.go');
      expect(parseErrorCount(b)).toBe(0);
      releaseTree(b);
    }
    expect(new Set(counts).size).toBe(1);
    expect(counts[0]).toBeGreaterThan(0);
  });

  it('the wasm heap does not grow with the number of parses (trees are released)', () => {
    const code = fs.readFileSync(path.join(GOSHOP, 'internal', 'orders', 'orders.go'), 'utf8');
    for (let i = 0; i < 50; i++) releaseTree(go.parse(code, 'orders.go'));
    const before = wasmHeapBytes();
    for (let i = 0; i < 500; i++) releaseTree(go.parse(code, 'orders.go'));
    const after = wasmHeapBytes();
    if (before !== null && after !== null) expect(after - before).toBeLessThanOrEqual(1 << 20);
  });
});
