import * as fs from 'fs';
import * as path from 'path';
import { getHandlers } from '../src/languages';
import { extractParsed } from '../src/parseCache';
import { blankBelowDepth, isStackOverflow, tooDeepWarning, treeDepth } from '../src/languages/deepTree';
import { releaseTree } from '../src/languages/treesitter';
import type { FileOutline } from '../src/types';
import { runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';
import { makeTree, tmpDir } from './helpers/tmp';

// b1100: one source file with a very deep syntax tree (a 5,000-term expression, thousands of nested blocks) made every
// command of the repo fail with 'Maximum call stack size exceeded'. The deep file is now read from a shallow copy
// (deepTree.ts, parseCache.ts extractParsed) and reported; every other file reads as before. Fixtures are generated here.

const [ts, py] = getHandlers(['typescript', 'python']);

const tsExpr = (n: number) => `export function big() { return 0${' + 1'.repeat(n)}; }\nexport function after() {}\n`;
const tsBlocks = (n: number) => `export function big() {\n  ${'{ '.repeat(n)}${'}'.repeat(n)}\n}\nexport function after() {}\n`;
const pyExpr = (n: number) => `def big():\n    return 0${' + 1'.repeat(n)}\n\n\ndef after():\n    pass\n`;
const pyNest = (n: number) => `def big():\n    return ${'['.repeat(n)}${']'.repeat(n)}\n\n\ndef after():\n    pass\n`;

const names = (o: FileOutline) => o.elements.map((e) => `${e.name}:${e.startLine}-${e.endLine}`);

/** extractParsed with its time, as the scan calls it (calls wanted, so the calls walk runs too). */
function timedParse(handler: typeof ts, file: string, code: string) {
  const start = Date.now();
  const parsed = extractParsed(handler, file, code, true);
  return { parsed, ms: Date.now() - start };
}

describe('deepTree helpers', () => {
  it('blankBelowDepth keeps the length and every line end, and the copy is shallower', () => {
    const code = tsBlocks(50);
    const tree = ts.parse(code, 'a.ts');
    try {
      const depth = treeDepth(tree);
      expect(depth).toBeGreaterThan(50);   // one level per block
      const shallow = blankBelowDepth(tree, code, 20);
      expect(shallow).toHaveLength(code.length);
      expect(shallow.split('\n').length).toBe(code.split('\n').length);
      expect(shallow.startsWith('export function big() {')).toBe(true);
      const again = ts.parse(shallow, 'a.ts');
      try {
        expect(treeDepth(again)).toBeLessThanOrEqual(21);
        expect(again.rootNode.hasError).toBe(false);   // whole blocks are blanked: still valid code
      } finally {
        releaseTree(again);
      }
    } finally {
      releaseTree(tree);
    }
  });

  it('isStackOverflow and the warning text', () => {
    expect(isStackOverflow(new RangeError('Maximum call stack size exceeded'))).toBe(true);
    expect(isStackOverflow(new RangeError('Invalid array length'))).toBe(false);
    expect(isStackOverflow(new Error('Maximum call stack size exceeded'))).toBe(false);
    expect(tooDeepWarning('src/a.ts', { depth: 5004, limit: 1000 }))
      .toBe('file too deep to read fully: src/a.ts: 5004 levels; elements below depth 1000 skipped');
    expect(tooDeepWarning('src/a.ts', { depth: 5004, limit: 0 })).toBe('file too deep to read: src/a.ts: 5004 levels; listed without elements');
  });
});

describe('extractParsed on deep files (b1100)', () => {
  const TS_EXPR = ['big:1-1', 'after:2-2'];
  const TS_BLOCKS = ['big:1-3', 'after:4-4'];
  const PY = ['big:1-2', 'after:5-6'];
  const cases: [string, typeof ts, string, string, string[]][] = [
    ['TS 5,000-term expression', ts, 'big.ts', tsExpr(5000), TS_EXPR],
    ['TS 8,000-term expression', ts, 'big.ts', tsExpr(8000), TS_EXPR],
    ['TS 2,000 nested blocks', ts, 'big.ts', tsBlocks(2000), TS_BLOCKS],
    ['TS 5,000 nested blocks', ts, 'big.ts', tsBlocks(5000), TS_BLOCKS],
    ['Python 5,000-term expression', py, 'big.py', pyExpr(5000), PY],
    ['Python 8,000-term expression', py, 'big.py', pyExpr(8000), PY],
    ['Python 5,000 nested lists', py, 'big.py', pyNest(5000), PY],
  ];
  it.each(cases)('%s: no throw, both functions found, too deep reported when the walk overflowed', (label, handler, file, code, want) => {
    const { parsed, ms } = timedParse(handler, file, code);
    const o = parsed.outline;
    expect(names(o)).toEqual(want);
    expect(o.parseError).toBe(false);
    expect(o.lineCount).toBe(code.split('\n').length - 1);
    if (o.tooDeep) {
      expect(o.tooDeep.limit).toBe(1000);
      expect(o.tooDeep.depth).toBeGreaterThan(o.tooDeep.limit);
    }
    // The 8,000 cases overflow on every stack: the warning must be there.
    if (label.includes('8,000')) expect(o.tooDeep).toBeDefined();
    expect(ms).toBeLessThan(30_000);
    process.stdout.write(`b1100 timing: ${label}: ${ms} ms${o.tooDeep ? ` (too deep: ${o.tooDeep.depth} levels)` : ''}\n`);
  });

  it('a normal file has no tooDeep and reads as before', () => {
    const code = 'export function a() { return 1 + 2; }\n';
    expect(extractParsed(ts, 'a.ts', code, true).outline.tooDeep).toBeUndefined();
  });
});

describe('commands on a repo with a deep file (b1100)', () => {
  const PLAN = `specification {\n  element system\n  element container\n  element component\n}\n\n` +
    `model {\n  app = system 'App' {\n    api = container 'API' {\n      core = component 'Core' {\n        link ./src/\n      }\n    }\n  }\n}\n`;
  const CLEAN: Record<string, string> = {
    'src/clean.ts': 'import { helper } from "./util";\nexport function clean() {\n  return helper(1);\n}\n',
    'src/util.ts': 'export function helper(x: number) {\n  return x + 1;\n}\nexport class Box {\n  open() { return 1; }\n}\n',
    'architecture.c4': PLAN,
  };
  let deep: string;
  let plain: string;
  beforeAll(() => {
    deep = makeTree(tmpDir('c4mp-b1100-deep-'), { ...CLEAN, 'src/big.ts': tsExpr(8000), 'src/nest.ts': tsBlocks(5000) });
    plain = makeTree(tmpDir('c4mp-b1100-plain-'), CLEAN);
    for (const r of [deep, plain]) fs.mkdirSync(path.join(r, '.c4mp'));
  });

  const snapshotFiles = (repo: string) => {
    const out = path.join(repo, 'snap-out');
    const r = runCli(['snapshot', '--repo', repo, '--out', out]);
    const snap = JSON.parse(fs.readFileSync(path.join(out, 'snapshot.json'), 'utf8')) as { files: (FileOutline & { componentId: string })[] };
    return { r, files: snap.files };
  };

  it('snapshot finishes, warns about each deep file, and the other files are unchanged', () => {
    const withDeep = snapshotFiles(deep);
    expect(withDeep.r.status).toBe(0);
    expect(withDeep.r.stderr + withDeep.r.stdout).not.toContain('call stack');
    expect(withDeep.r.stdout + withDeep.r.stderr).toContain('file too deep to read fully: src/big.ts: ');
    expect(withDeep.r.stdout + withDeep.r.stderr).toContain('file too deep to read fully: src/nest.ts: ');
    const without = snapshotFiles(plain);
    expect(without.r.status).toBe(0);
    // componentId names the repo folder, which differs between the two temp repos
    const pick = (files: (FileOutline & { componentId: string })[]) =>
      files.filter((f) => f.file === 'src/clean.ts' || f.file === 'src/util.ts').map(({ componentId, ...f }) => f);
    expect(pick(withDeep.files)).toEqual(pick(without.files));
    const big = withDeep.files.find((f) => f.file === 'src/big.ts')!;
    expect(big.tooDeep).toEqual({ depth: expect.any(Number), limit: 1000 });
    expect(big.elements.map((e) => e.name)).toEqual(['big', 'after']);
  }, SPAWN_TIMEOUT_MS);

  it('check finishes and reports code-too-deep for each deep file only', () => {
    const r = runCli(['check', '--repo', deep, '--format', 'json', '--min-severity', 'warning']);
    expect(r.stderr).not.toContain('call stack');
    const findings = JSON.parse(r.stdout) as { rule: string; id: string; message: string }[];
    expect(findings.filter((f) => f.rule === 'code-too-deep').map((f) => f.id)).toEqual(['src/big.ts', 'src/nest.ts']);
    expect(findings.filter((f) => f.rule === 'code-parse-error')).toEqual([]);
  }, SPAWN_TIMEOUT_MS);

  it('view, outline and find finish; the clean file reads as in a repo without the deep files', () => {
    expect(runCli(['view', '--repo', deep]).status).toBe(0);
    const outline = (repo: string) => runCli(['outline', 'src/util.ts', '--repo', repo]);
    expect(outline(deep).status).toBe(0);
    expect(outline(deep).stdout).toBe(outline(plain).stdout);
    const find = runCli(['find', 'after', '--repo', deep]);
    expect(find.status).toBe(0);
    expect(find.stdout).toContain('src/big.ts:');
  }, SPAWN_TIMEOUT_MS);

  it('edit refuses the deep file with a clear message and still edits a clean one', () => {
    const from = path.join(deep, 'new-fn.txt');
    fs.writeFileSync(from, 'export function after() {\n  return 2;\n}\n');
    const r = runCli(['edit', 'replace', 'src/big.ts#after', '--from', from, '--repo', deep]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/'src\/big\.ts' is too deep to edit \(\d+ syntax levels\)/);
    fs.writeFileSync(from, 'export function clean() {\n  return helper(2);\n}\n');
    const ok = runCli(['edit', 'replace', 'src/clean.ts#clean', '--from', from, '--repo', deep]);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('dry run');
  }, SPAWN_TIMEOUT_MS);
});
