// b1052 LP-1: the syntax tree types come from src/syntax.ts only, so the language packs type against one file.
// b800: the runtime is web-tree-sitter; only syntax.ts (types), languages/treesitter.ts (the shared slot) and
// languages/webTreeSitter.ts (the start) name it, and nothing names the native `tree-sitter` packages any more.
import * as fs from 'fs';
import * as path from 'path';

const SRC = path.join(__dirname, '..', 'src');
const ALLOWED = new Set(['syntax.ts', 'languages/treesitter.ts', 'languages/webTreeSitter.ts']);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('neutral syntax types (b1052)', () => {
  const files = sourceFiles(SRC);

  it('reads the source tree', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.map((f) => path.relative(SRC, f).split(path.sep).join('/'))).toEqual(expect.arrayContaining([...ALLOWED]));
  });

  const rels = (): string[] => files.map((f) => path.relative(SRC, f).split(path.sep).join('/'));
  const text = (rel: string): string => fs.readFileSync(path.join(SRC, rel), 'utf8');

  it("no file under src except syntax.ts, languages/treesitter.ts and languages/webTreeSitter.ts names 'web-tree-sitter'", () => {
    expect(rels().filter((rel) => !ALLOWED.has(rel)).filter((rel) => text(rel).includes("'web-tree-sitter"))).toEqual([]);
  });

  it('no file under src names a native tree-sitter package (b800)', () => {
    expect(rels().filter((rel) => /['"]tree-sitter(-[a-z-]+)?['"/]/.test(text(rel)))).toEqual([]);
  });
});
