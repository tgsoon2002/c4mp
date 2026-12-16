import { spawnSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

// b799 W1a: Project/grammars holds the WebAssembly file of every grammar, built by scripts/build-grammars.sh
// (never run here). These checks keep the committed files, SHA256SUMS and SOURCE.txt in step; the last block parses
// with every file (b1071).
const DIR = path.join(__dirname, '..', 'grammars');
const BUILD_SCRIPT = path.join(__dirname, '..', 'scripts', 'build-grammars.sh');
const EXPECTED = [
  'cpp.wasm',
  'csharp.wasm',
  'php.wasm',
  'php_only.wasm',
  'python.wasm',
  'rust.wasm',
  'swift.wasm',
  'tsx.wasm',
  'typescript.wasm',
];
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]); // "\0asm", version 1

function sha256(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

interface SourceRow {
  file: string;
  pkg: string;
  version: string;
  abi: number;
  bytes: number;
  shipped: string;
}

function sourceRows(): SourceRow[] {
  return fs
    .readFileSync(path.join(DIR, 'SOURCE.txt'), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'))
    .map((line) => {
      const [file, pkgAt, , abi, bytes, shipped] = line.split(/\s+/);
      const at = pkgAt.lastIndexOf('@');
      return {
        file,
        pkg: pkgAt.slice(0, at),
        version: pkgAt.slice(at + 1),
        abi: Number(abi.replace('abi=', '')),
        bytes: Number(bytes.replace('bytes=', '')),
        shipped: shipped.replace('shipped=', ''),
      };
    });
}

describe('web grammars (Project/grammars)', () => {
  it('holds exactly the wasm file of every grammar', () => {
    const wasm = fs.readdirSync(DIR).filter((name) => name.endsWith('.wasm')).sort();
    expect(wasm).toEqual(EXPECTED);
  });

  it('every file starts with the wasm magic bytes', () => {
    for (const name of EXPECTED) {
      const head = fs.readFileSync(path.join(DIR, name)).subarray(0, WASM_MAGIC.length);
      expect({ name, head: head.toString('hex') }).toEqual({ name, head: WASM_MAGIC.toString('hex') });
    }
  });

  it('SHA256SUMS lists every file of the folder with its current sha256', () => {
    const lines = fs.readFileSync(path.join(DIR, 'SHA256SUMS'), 'utf8').trim().split('\n');
    const listed = new Map(
      lines.map((line) => {
        const match = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
        if (!match) throw new Error(`bad SHA256SUMS line: ${line}`);
        return [match[2], match[1]] as const;
      }),
    );
    expect([...listed.keys()].sort()).toEqual([...EXPECTED, 'SOURCE.txt'].sort());
    for (const [name, hash] of listed) {
      expect({ name, hash: sha256(path.join(DIR, name)) }).toEqual({ name, hash });
    }
  });

  it('SOURCE.txt has one row per file with its size, ABI 14 and the shipped-wasm comparison', () => {
    const rows = sourceRows();
    expect(rows.map((row) => row.file).sort()).toEqual(EXPECTED);
    for (const row of rows) {
      expect({ file: row.file, bytes: fs.statSync(path.join(DIR, row.file)).size }).toEqual({
        file: row.file,
        bytes: row.bytes,
      });
      expect(row.abi).toBe(14);
      expect(row.shipped).toMatch(/^(none|same|differs:[0-9a-f]{64}:\d+)$/);
    }
    const header = fs.readFileSync(path.join(DIR, 'SOURCE.txt'), 'utf8');
    expect(header).toMatch(/^# built-with: tree-sitter-cli \d+\.\d+\.\d+ /m);
  });

  // b800: the grammar packages are no longer installed; build-grammars.sh pins each one's exact version.
  it('was built from the grammar versions build-grammars.sh pins (rebuild after a grammar bump)', () => {
    const pinned = new Map<string, string>();
    for (const m of fs.readFileSync(BUILD_SCRIPT, 'utf8').matchAll(/^\s*"(\w+)\|(\S+)@(\d[^|]*)\|/gm)) pinned.set(`${m[1]}.wasm`, `${m[2]}@${m[3]}`);
    expect([...pinned.keys()].sort()).toEqual(EXPECTED);
    for (const row of sourceRows()) {
      expect({ file: row.file, source: `${row.pkg}@${row.version}` }).toEqual({ file: row.file, source: pinned.get(row.file) });
    }
  });

  // b1071: tree-sitter-swift 0.7.1's scanner allocates its state with calloc(0, ...); build-grammars.sh patches it to
  // calloc(1, ...) and lists the patch in SOURCE.txt. A rebuild of 0.7.1 without it brings back the broken swift.wasm.
  it('swift.wasm carries the scanner calloc patch while it is built from tree-sitter-swift 0.7.1', () => {
    const swift = sourceRows().find((row) => row.file === 'swift.wasm');
    const patched = fs
      .readFileSync(path.join(DIR, 'SOURCE.txt'), 'utf8')
      .split('\n')
      .some((line) => line.startsWith('# patched: swift.wasm: src/scanner.c ') && line.includes('calloc(1, ...)'));
    if (swift?.version === '0.7.1') expect(patched).toBe(true);
  });
});

// b1071: parse each grammar several times in one process with the same Parser. The first swift.wasm parsed once fine
// and failed on every later parse (scanner state of 0 bytes, LP-0 risk 1), which a single parse cannot see.
// Every sample is valid code: a tree with an ERROR or MISSING node is a failure.
const CLEAN_SAMPLES: Record<string, string> = {
  typescript: [
    'import { readFile } from "fs";',
    'export interface Item { id: number; name?: string }',
    'export class Shop<T extends Item> {',
    '  private items: T[] = [];',
    '  add(item: T): void { this.items.push(item); }',
    '  async load(file: string): Promise<string> { return `${await readFile(file, "utf8")}`; }',
    '}',
    '',
  ].join('\n'),
  tsx: [
    'import React from "react";',
    'type Props = { title: string };',
    'export function Header({ title }: Props) {',
    '  return <h1 className="title">{title.toUpperCase()}</h1>;',
    '}',
    '',
  ].join('\n'),
  python: [
    'import os',
    '',
    'class Shop:',
    '    """A shop."""',
    '    def __init__(self, name: str) -> None:',
    '        self.items = [x * 2 for x in range(3)]',
    '        self.name = f"{name}-{os.sep}"',
    '',
    '    def total(self):',
    '        return sum(self.items)',
    '',
  ].join('\n'),
  rust: [
    'use std::collections::HashMap;',
    '',
    '/// A shop.',
    'pub struct Shop { items: HashMap<String, u32> }',
    '',
    'impl Shop {',
    '    pub fn total(&self) -> u32 { self.items.values().sum() }',
    '    fn name<\'a>(&\'a self) -> &\'a str { r#"raw "shop""# }',
    '}',
    '',
  ].join('\n'),
  csharp: [
    'using System.Collections.Generic;',
    '',
    'namespace Shop {',
    '    public class Cart {',
    '        private readonly List<int> items = new List<int>();',
    '        public int Total => items.Count;',
    '        public string Name(string who) { return $"cart of {who}"; }',
    '    }',
    '}',
    '',
  ].join('\n'),
  php: [
    '<?php',
    'namespace Shop;',
    '',
    'class Cart {',
    '    private array $items = [];',
    '    public function add(int $id): void { $this->items[] = $id; }',
    '    public function label(): string { return "cart {$this->count()}"; }',
    '    public function count(): int { return count($this->items); }',
    '}',
    '?>',
    '<p>html</p>',
    '',
  ].join('\n'),
  php_only: [
    'namespace Shop;',
    '',
    'function total(array $items): int {',
    '    $sum = 0;',
    '    foreach ($items as $item) { $sum += $item; }',
    '    return $sum;',
    '}',
    '',
  ].join('\n'),
  cpp: [
    '#include <vector>',
    '',
    'namespace shop {',
    'template <typename T>',
    'class Cart {',
    ' public:',
    '  void add(const T& item) { items_.push_back(item); }',
    '  std::size_t size() const { return items_.size(); }',
    ' private:',
    '  std::vector<T> items_;',
    '};',
    '}  // namespace shop',
    '',
  ].join('\n'),
  swift: [
    'import Foundation',
    '',
    '/* A shop. */',
    'public struct Item {',
    '    let id: Int',
    '    var name: String?',
    '}',
    '',
    'final class Shop {',
    '    private var items: [Item] = []',
    '    func add(_ item: Item) { items.append(item) }',
    '    func label() -> String { return "shop of \\(items.count)" + #"raw "x""# }',
    '}',
    '',
  ].join('\n'),
};
const PARSES = 3;

interface ParseRun {
  name: string;
  hasError: boolean[];
  trees: string[];
  error?: string;
}

// The parses run in a child node with --liftoff-only: V8's optimizing wasm compiler tiers up the large lexer
// functions of cpp, csharp and swift in the background and takes ~2.3 GB doing it (LP-0 risk 2), which would sit in a
// jest worker and keep it from exiting. The flag can only be given on the node command line.
const CHILD = `
const fs = require('fs');
const path = require('path');
const { Parser, Language } = require('web-tree-sitter');
(async () => {
  const { dir, samples, parses } = JSON.parse(fs.readFileSync(0, 'utf8'));
  await Parser.init();
  const runs = [];
  for (const name of Object.keys(samples)) {
    const run = { name, hasError: [], trees: [] };
    try {
      const language = await Language.load(fs.readFileSync(path.join(dir, name + '.wasm')));
      const parser = new Parser();
      parser.setLanguage(language);
      for (let i = 0; i < parses; i++) {
        const tree = parser.parse(samples[name]);
        run.hasError.push(tree.rootNode.hasError);
        run.trees.push(tree.rootNode.toString());
        tree.delete();
      }
      parser.delete();
    } catch (err) {
      run.error = String((err && err.stack) || err);
    }
    runs.push(run);
  }
  process.stdout.write(JSON.stringify(runs));
})();
`;

describe('web grammars parse again and again (web-tree-sitter)', () => {
  let runs: Map<string, ParseRun>;

  beforeAll(() => {
    const out = spawnSync(process.execPath, ['--liftoff-only', '-e', CHILD], {
      cwd: path.join(__dirname, '..'), // resolves web-tree-sitter from Project/node_modules
      input: JSON.stringify({ dir: DIR, samples: CLEAN_SAMPLES, parses: PARSES }),
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120_000,
    });
    if (out.status !== 0) throw new Error(`parse child failed (${out.status ?? out.signal}): ${out.stderr}`);
    runs = new Map((JSON.parse(out.stdout) as ParseRun[]).map((run) => [run.name, run]));
  }, 130_000);

  it('has a clean sample for every grammar', () => {
    expect(Object.keys(CLEAN_SAMPLES).map((name) => `${name}.wasm`).sort()).toEqual(EXPECTED);
  });

  for (const name of Object.keys(CLEAN_SAMPLES).sort()) {
    it(`${name}: ${PARSES} parses with one Parser give the same tree and no ERROR nodes`, () => {
      const run = runs.get(name);
      expect({ name, error: run?.error }).toEqual({ name, error: undefined });
      expect({ name, hasError: run?.hasError }).toEqual({ name, hasError: Array(PARSES).fill(false) });
      expect(new Set(run?.trees).size).toBe(1);
      expect(run?.trees[0]).not.toMatch(/\b(ERROR|MISSING)\b/);
    });
  }
});
