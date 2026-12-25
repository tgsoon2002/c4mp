import * as fs from 'fs';
import * as path from 'path';
import { extractParsed, type ParsedFile } from '../src/parseCache';
import { activeRegistry } from '../src/languages/registry';

const LANGUAGES = activeRegistry();
import { handlerFor } from '../src/languages';
import { loadTreeSitter, releaseTree, wasmHeapBytes } from '../src/languages/treesitter';

// b800 W1b (Phase 39 D1): the parse step on web-tree-sitter equals the one on native tree-sitter 0.21.
// test/golden/parse-native-0.21.json was written with native tree-sitter 0.21 and the grammar packages on the commit
// before the switch (977aea67): for every file a language reads in the language fixtures, extractParsed's outline,
// raw imports and calls (the scan's whole parse step). The wasm runtime gave the same bytes for all of them.
// The same check over Project/src and real repos (flatbuffers, pydantic-core) is in
// Document/Roadmap/Phase39/W1B_RUNTIME.md (old and new CLI side by side; native is no longer installed here).
// After an intended reader change, the file is a plain golden: rewrite it with C4MP_WRITE_PARSE_GOLDEN=1.
// TypeScript/JavaScript and Python FileCalls always carry nameRefs ([] = none); absent means the language does not record it.

const FIXTURES = path.join(__dirname, 'fixtures');
const GOLDEN = path.join(__dirname, 'golden', 'parse-native-0.21.json');
const ROOTS = ['sample', 'sample-v2', 'rustshop', 'phpshop', 'cppshop', 'csharpshop', 'pyshop', 'swiftshop', 'phofast', 'level4', 'tscases'];
const SKIP = new Set(['node_modules', '.git', 'dist', 'out', 'target', 'build']);

function walk(dir: string, acc: string[]): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (SKIP.has(e.name)) continue;
    const f = path.join(dir, e.name);
    if (e.isDirectory()) walk(f, acc);
    else acc.push(f);
  }
  return acc;
}

/** extractParsed of every file a language reads under `roots` (keys relative to `base`), as the reference was written. */
function parseAll(base: string, roots: string[]): Record<string, { language: string } & ParsedFile> {
  const out: Record<string, { language: string } & ParsedFile> = {};
  for (const root of roots) {
    for (const f of walk(path.join(base, root), [])) {
      const h = handlerFor(f, LANGUAGES.descriptors);
      if (!h) continue;
      const rel = path.relative(base, f).split(path.sep).join('/');
      out[rel] = { language: h.id, ...extractParsed(h, rel, fs.readFileSync(f, 'utf8'), true) };
    }
  }
  return out;
}

describe('web-tree-sitter parity with native tree-sitter 0.21 (b800)', () => {
  it('runs on web-tree-sitter 0.27.2', () => {
    expect(loadTreeSitter()).toBe('0.27.2');
  });

  it('every file of the language fixtures: outline, raw imports and calls equal the native parse', () => {
    const got = JSON.parse(JSON.stringify(parseAll(FIXTURES, ROOTS)));
    if (process.env.C4MP_WRITE_PARSE_GOLDEN === '1') {
      const lines = Object.keys(got).map((k) => `${JSON.stringify(k)}: ${JSON.stringify(got[k])}`);
      fs.writeFileSync(GOLDEN, `{\n${lines.join(',\n')}\n}\n`);
    }
    const want = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
    expect(Object.keys(got)).toEqual(Object.keys(want));
    expect(new Set(Object.values(got).map((r: any) => r.language))).toEqual(new Set(LANGUAGES.ids));
    for (const file of Object.keys(want)) expect({ file, ...got[file] }).toEqual({ file, ...want[file] });
  });

  // Measured 2026-12-01 (darwin-arm64, Node 24): parsing all of Project/src (320 files) through extractParsed keeps the
  // heap at its 32 MB start; holding every tree instead grows it to 66.5 MB. The bound leaves room for what other test
  // files of the same jest worker parsed before (the heap never shrinks).
  it('releaseTree keeps the wasm heap small: parsing all of Project/src stays at or under 48 MB', () => {
    expect(wasmHeapBytes()).not.toBeNull();
    const parsed = parseAll(path.join(__dirname, '..'), ['src']);
    expect(Object.keys(parsed).length).toBeGreaterThan(300);
    expect(wasmHeapBytes()!).toBeLessThanOrEqual(48 * 1024 * 1024);
  });

  it('releaseTree frees a tree once: a second call does nothing', () => {
    const ts = LANGUAGES.handlers.typescript;
    const tree = ts.parse('export const a = 1;\n', 'a.ts');
    expect(tree.rootNode.type).toBe('program');
    releaseTree(tree);
    expect(() => releaseTree(tree)).not.toThrow();
    expect(() => releaseTree(null)).not.toThrow();
  });
});
