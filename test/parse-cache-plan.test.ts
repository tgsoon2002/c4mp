import * as fs from 'fs';
import * as path from 'path';
import { runPlanCli, makeRepo, writeSource } from './helpers/planEditHarness';
import {
  clearParseCache, getCachedParse, loadParseCacheDisk, parseCacheStats, saveParseCacheDisk, storeParse, beginParseGeneration,
} from '../src/parseCache';
import type { ParsedFile } from '../src/parseCache';
import { planScanSession, scanWithPlan } from '../src/scan/planScan';
import { DEFAULT_CONFIG } from '../src/config';
import { repoCacheDir } from '../src/util/userCache';
import type { LanguageHandler } from '../src/types';

// SCAN-3 (b321, K1): every plan-aware scan (check, view, plan link ...) reads and writes the repo's disk parse cache.
// clearParseCache() stands for a new process: memory empty, the disk is read again. The suite's cache root is under the
// jest run root (test/globalSetup.js sets C4PM_CACHE_DIR).

const PLAN = [
  'model {',
  "  app = system 'App' {",
  "    api = container 'Api' {",
  "      auth = component 'Auth'",
  "      other = component 'Other'",
  '    }',
  '  }',
  '}',
  '',
].join('\n');

let repo: ReturnType<typeof makeRepo>;
const diskFile = () => path.join(repoCacheDir(repo.root)!, 'parse-cache.json');
const scan = (opts: { parseCacheDir?: string | null } = {}) => {
  const snap = scanWithPlan(repo.root, { ...DEFAULT_CONFIG }, undefined, opts);
  return JSON.stringify({ ...snap, meta: { ...snap.meta, createdAt: '' } });
};
/** A dry run of plan link, as a new process would see it. */
const linkDry = async () => {
  clearParseCache();
  return runPlanCli(['plan', 'link', 'auth', 'src/auth/login.ts', '--repo', repo.root]);
};

beforeEach(() => {
  clearParseCache();
  repo = makeRepo('c4mp-pcp-', { 'a.c4': PLAN });
  writeSource(repo.root, repo.planDir, 'src/auth/login.ts', "import { x } from '../x';\nexport function login(): void { x(); }\n");
  writeSource(repo.root, repo.planDir, 'src/x.ts', 'export function x(): void {}\n');
  writeSource(repo.root, repo.planDir, 'src/other.ts', 'export const other = 1;\n');
});
afterEach(() => {
  clearParseCache();
  const cacheDir = repoCacheDir(repo.root);
  if (cacheDir) fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.rmSync(repo.root, { recursive: true, force: true });
});

describe('disk parse cache of plan-aware scans (SCAN-3)', () => {
  it('hit: scanWithPlan writes the repo cache by default; a new process parses nothing and gives the same snapshot', () => {
    const cold = scan();
    expect(parseCacheStats()).toEqual({ hits: 0, misses: 3 });
    expect(fs.existsSync(diskFile())).toBe(true);
    clearParseCache();
    expect(scan()).toBe(cold);
    expect(parseCacheStats()).toEqual({ hits: 3, misses: 0 });
  });

  it('miss: a changed file is parsed again, the others hit', () => {
    scan();
    fs.writeFileSync(path.join(repo.root, 'src/other.ts'), 'export const other = 2;\n');
    clearParseCache();
    scan();
    expect(parseCacheStats()).toEqual({ hits: 2, misses: 1 });
  });

  it('the plan scan session (plan link/set/apply) uses the same cache; parseCacheDir null writes nothing', () => {
    planScanSession(repo.root, { ...DEFAULT_CONFIG }, { parseCacheDir: null }).core();
    expect(fs.existsSync(diskFile())).toBe(false);
    clearParseCache();
    planScanSession(repo.root, { ...DEFAULT_CONFIG }).core();
    expect(fs.existsSync(diskFile())).toBe(true);
    clearParseCache();
    planScanSession(repo.root, { ...DEFAULT_CONFIG }).core();
    expect(parseCacheStats()).toEqual({ hits: 3, misses: 0 });
  });

  it('plan link dry run: the same output with no cache, a warm cache and a corrupt cache; the corrupt file is rewritten', async () => {
    const none = await linkDry();
    expect(none.code).toBe(0);
    expect(none.stdout).toContain('dry run: nothing written');
    const warm = await linkDry();
    expect(parseCacheStats().misses).toBe(0);
    expect(warm).toEqual(none);
    const text = fs.readFileSync(diskFile(), 'utf8');
    const [header, body] = [text.slice(0, text.indexOf('\n')), text.slice(text.indexOf('\n') + 1)];
    // b1324: the body is one line per entry `<JSON key>\t<JSON value>`
    const badShape = body.split('\n').map((line) => {
      const tab = line.indexOf('\t');
      return (JSON.parse(line.slice(0, tab)) as string).startsWith('src/auth/login.ts\0')
        ? `${line.slice(0, tab)}\t${JSON.stringify({ outline: { file: 'src/auth/login.ts', elements: 'oops' } })}`
        : line;
    }).join('\n');
    const { createHash } = await import('crypto');
    const corrupt: Record<string, string> = {
      garbage: '\u0000ÿ not json at all',
      empty: '',
      truncated: text.slice(0, Math.floor(text.length / 2)),
      'body edited (sha1 differs)': `${header}\n${body.replace(/"login"/g, '"logout"')}`,
      'entry of the wrong shape (sha1 matches)':
        `${JSON.stringify({ ...JSON.parse(header), sha1: createHash('sha1').update(badShape).digest('hex') })}\n${badShape}`,
    };
    for (const [name, bytes] of Object.entries(corrupt)) {
      fs.writeFileSync(diskFile(), bytes);
      const out = await linkDry();
      expect({ name, out }).toEqual({ name, out: none });
      expect(parseCacheStats().misses).toBeGreaterThan(0);
      // rewritten: the next process hits every file again
      const again = await linkDry();
      expect({ name, again, misses: parseCacheStats().misses }).toEqual({ name, again: none, misses: 0 });
    }
  });

  it('an unreadable cache (a folder where the file should be) gives the same snapshot and never throws', () => {
    const cold = scan({ parseCacheDir: null });
    fs.mkdirSync(diskFile(), { recursive: true });
    clearParseCache();
    expect(scan()).toBe(cold);
  });

  it('history-safe: content that goes back to an old version (checkout of an old commit) gives the cold result', () => {
    const v1 = scan({ parseCacheDir: null });
    clearParseCache();
    scan();
    const login = path.join(repo.root, 'src/auth/login.ts');
    const old = fs.readFileSync(login, 'utf8');
    fs.writeFileSync(login, "export function login(): void {}\nexport function logout(): void {}\n");
    clearParseCache();
    const v2 = scan();
    expect(v2).toContain('logout');
    fs.writeFileSync(login, old);
    clearParseCache();
    expect(scan()).toBe(v1);
    expect(parseCacheStats().hits).toBe(2);   // the old login.ts was swept from the disk by the v2 scan: parsed again
  });
});

describe('disk parse cache key: versions (SCAN-3)', () => {
  const handler = (pack?: string) => ({ id: 'toy', extensions: ['.toy'], ...(pack ? { pack } : {}) }) as unknown as LanguageHandler;
  const value: ParsedFile = { outline: { file: 'a.toy', lineCount: 1, parseError: false, elements: [] }, rawImports: [] };

  it('a language pack upgrade (or a built-in turned pack) is a miss; the same pack version hits after a reload', () => {
    const dir = path.join(repoCacheDir(repo.root)!, 'keys');
    beginParseGeneration();
    storeParse('a.toy', 'x', handler('@c4mp/lang-toy@0.1.0'), value);
    saveParseCacheDisk(dir);
    clearParseCache();
    beginParseGeneration();
    loadParseCacheDisk(dir);
    expect(getCachedParse('a.toy', 'x', handler('@c4mp/lang-toy@0.2.0'), false)).toBeUndefined();
    expect(getCachedParse('a.toy', 'x', handler(), false)).toBeUndefined();
    expect(getCachedParse('a.toy', 'x', handler('@c4mp/lang-toy@0.1.0'), false)).toEqual(value);
    expect(getCachedParse('a.toy', 'y', handler('@c4mp/lang-toy@0.1.0'), false)).toBeUndefined();   // other content
  });

  it('another c4mp version (built-in grammars ship with it) or format ignores the whole file', () => {
    const dir = path.join(repoCacheDir(repo.root)!, 'keys');
    beginParseGeneration();
    storeParse('a.toy', 'x', handler(), value);
    saveParseCacheDisk(dir);
    const file = path.join(dir, 'parse-cache.json');
    const text = fs.readFileSync(file, 'utf8');
    const at = text.indexOf('\n');
    const header = JSON.parse(text.slice(0, at));
    for (const changed of [{ ...header, tool: 'c4mp@0.0.1' }, { ...header, format: header.format - 1 }]) {
      fs.writeFileSync(file, `${JSON.stringify(changed)}\n${text.slice(at + 1)}`);
      clearParseCache();
      beginParseGeneration();
      loadParseCacheDisk(dir);
      expect(getCachedParse('a.toy', 'x', handler(), false)).toBeUndefined();
    }
  });
});
