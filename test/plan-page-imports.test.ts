import * as fs from 'fs';
import * as path from 'path';

// Web tier 1 (b1263, A2): the modules the plan-only page uses must not load typescript, the tree-sitter runtime, the
// scan or the schema readers (the proof bundle was 10.2 MB because two imports did). Follows value imports only: an
// `import type`, or an import whose names are all `type X`, is erased by the compiler and does not count.

const SRC = path.join(__dirname, '..', 'src');
const rel = (p: string): string => path.relative(SRC, p).split(path.sep).join('/');

// The start list: the modules the plan page (A1) builds on. The page modules join when the file exists.
const START = [
  'view/model.ts', 'view/storageModel.ts', 'view/viewTests.ts', 'view/navModel.ts', 'view/navLayout.ts',
  'view/layout.ts', 'view/simModel.ts', 'view/index.ts', 'board/view.ts', 'storage/storeFacts.ts', 'plan/parser.ts',
  'snapshot/build.ts', 'board/parse.ts', 'sim/parse.ts', 'sim/resolve.ts',
  ...['page/pageParts.ts', 'page/planSource.ts', 'page/planPage.ts', 'page/remotePlan.ts'].filter((f) => fs.existsSync(path.join(SRC, f))),
];

const FORBIDDEN_PACKAGES = ['typescript', 'web-tree-sitter'];
const FORBIDDEN_FILES: RegExp[] = [/^pipeline\.ts$/, /^scan\//, /^importer\/walk\.ts$/, /^schema\/[^/]*reader[^/]*\.ts$/i, /^schema\/readers\//];

const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');

/** Module specifiers of the value imports, re-exports, require calls and dynamic imports of one source text. */
function valueSpecifiers(text: string): string[] {
  const code = stripComments(text);
  const out: string[] = [];
  const stmt = /\b(import|export)\s+(type\s+)?([^;'"]*?)\s*\bfrom\s*['"]([^'"]+)['"]/g;
  for (let m = stmt.exec(code); m; m = stmt.exec(code)) {
    if (m[2]) continue;
    const names = /^\{([\s\S]*)\}$/.exec(m[3].trim());
    if (names) {
      const parts = names[1].split(',').map((x) => x.trim()).filter(Boolean);
      if (parts.length > 0 && parts.every((x) => /^type\s/.test(x))) continue;
    }
    out.push(m[4]);
  }
  const bare = /\bimport\s*['"]([^'"]+)['"]/g;
  for (let m = bare.exec(code); m; m = bare.exec(code)) out.push(m[1]);
  const call = /\b(?:require|import)\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (let m = call.exec(code); m; m = call.exec(code)) out.push(m[1]);
  return out;
}

function resolveFile(from: string, spec: string): string | null {
  const base = path.resolve(path.dirname(from), spec);
  for (const c of [`${base}.ts`, path.join(base, 'index.ts')]) if (fs.existsSync(c)) return c;
  return null;
}

/**
 * Every heavy module reachable from `start` by value imports, each with the chain that reaches it. `packages` collects
 * every package or Node module on the way.
 */
function heavyReached(start: string[], packages = new Set<string>()): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  const queue: Array<{ file: string; chain: string[] }> = start.map((f) => ({ file: path.join(SRC, f), chain: [f] }));
  while (queue.length > 0) {
    const { file, chain } = queue.shift()!;
    const name = rel(file);
    if (seen.has(name)) continue;
    seen.add(name);
    if (FORBIDDEN_FILES.some((re) => re.test(name))) { found.push(chain.join(' > ')); continue; }
    for (const spec of valueSpecifiers(fs.readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('.')) {
        packages.add(spec);
        if (FORBIDDEN_PACKAGES.some((p) => spec === p || spec.startsWith(`${p}/`))) found.push([...chain, spec].join(' > '));
        continue;
      }
      const next = resolveFile(file, spec);
      if (next) queue.push({ file: next, chain: [...chain, rel(next)] });
    }
  }
  return found;
}

describe('plan page imports stay light (b1263)', () => {
  it('every start module exists', () => {
    for (const f of START) expect(fs.existsSync(path.join(SRC, f))).toBe(true);
  });

  it('no value import chain from the start list reaches typescript, web-tree-sitter, the scan or the schema readers', () => {
    expect(heavyReached(START)).toEqual([]);
  });

  (fs.existsSync(path.join(SRC, 'page/remotePlan.ts')) ? it : it.skip)('loading from GitHub (remotePlan.ts, b1267) brings in no Node module or package that planPage.ts does not', () => {
    const page = new Set<string>();
    const remote = new Set<string>();
    heavyReached(['page/planPage.ts'], page);
    heavyReached(['page/remotePlan.ts'], remote);
    expect(page.size).toBeGreaterThan(0);
    expect([...remote].filter((p) => !page.has(p))).toEqual([]);
  });

  it('the checker sees a value import and ignores a type-only one', () => {
    expect(valueSpecifiers("import type { A } from './a';\nimport { type B } from './b';\nimport { C } from './c';\nexport { D } from './d';\nexport type { E } from './e';"))
      .toEqual(['./c', './d']);
  });
});
