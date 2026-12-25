import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadQueryContext } from '../src/query/context';
import { addContentHashes, clearParseCache, parseCacheStats } from '../src/parseCache';
import type { FileOutline } from '../src/types';
import { repoCacheDir } from '../src/util/userCache';

// QS-2 (b676): queries keep parsed files on disk (per-user cache), so the next process skips parsing.
// clearParseCache() between two calls stands for a new process (memory empty, the disk is read again).

describe('disk parse cache', () => {
  let dir: string;
  let cacheRoot: string;
  // C4MP_ wins over C4PM_ (src/env.ts), so a C4MP_CACHE_DIR from the shell would beat a test that sets only the old name.
  const oldCacheDir = process.env.C4MP_CACHE_DIR;
  const oldLegacyCacheDir = process.env.C4PM_CACHE_DIR;
  const restore = (name: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  const write = (name: string, text: string) => fs.writeFileSync(path.join(dir, name), text);
  const query = () => {
    const snap = loadQueryContext(dir).snapshot;
    return JSON.stringify({ ...snap, meta: { ...snap.meta, createdAt: '' } });
  };
  const diskFile = () => path.join(repoCacheDir(dir)!, 'parse-cache.json');
  // SCAN-3: the file is a header line `{ format, tool, sha1 }` and the body (the entries) on the second line.
  const readDisk = () => {
    const text = fs.readFileSync(diskFile(), 'utf8');
    const at = text.indexOf('\n');
    return { header: JSON.parse(text.slice(0, at)), body: text.slice(at + 1) };
  };
  const writeDisk = (header: object, body: string) => fs.writeFileSync(diskFile(), `${JSON.stringify(header)}\n${body}`);

  beforeEach(() => {
    clearParseCache();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-pcd-'));
    write('a.ts', "import { b } from './b';\nexport function a() { return b(); }\n");
    write('b.ts', 'export function b() { return 1; }\n');
    write('c.ts', 'export function c() { return 3; }\n');
    cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-pcd-cache-'));
    delete process.env.C4PM_CACHE_DIR;
    process.env.C4MP_CACHE_DIR = cacheRoot;
  });
  afterEach(() => {
    restore('C4MP_CACHE_DIR', oldCacheDir);
    restore('C4PM_CACHE_DIR', oldLegacyCacheDir);
    clearParseCache();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  });

  it('a second process makes 0 parses and gives the same snapshot', () => {
    const first = query();
    expect(parseCacheStats()).toEqual({ hits: 0, misses: 3 });
    expect(fs.existsSync(diskFile())).toBe(true);
    clearParseCache();
    const second = query();
    expect(parseCacheStats()).toEqual({ hits: 3, misses: 0 });
    expect(second).toBe(first);
  });

  it('a changed file is the only miss', () => {
    query();
    write('c.ts', 'export function c() { return 4; }\n');
    clearParseCache();
    query();
    expect(parseCacheStats()).toEqual({ hits: 2, misses: 1 });
  });

  it('a broken cache file is ignored and rewritten as valid JSON', () => {
    const expected = query();
    fs.writeFileSync(diskFile(), '{not json');
    clearParseCache();
    expect(query()).toBe(expected);
    expect(parseCacheStats().misses).toBe(3);
    expect(readDisk().header.format).toBe(23);
    const lines = readDisk().body.split('\n');
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      const tab = line.indexOf('\t');
      expect(typeof JSON.parse(line.slice(0, tab))).toBe('string');
      expect(JSON.parse(line.slice(tab + 1))).toBeInstanceOf(Object);
    }
  });

  // 2: outlines without content hashes (b568); 3: C++ outlines read before the macro retry and nested classes (b573, b575);
  // 4: calls without positions and ownUses (b682); 5: Python files without calls (b592); 6: outlines without nested (b782);
  // 7: outlines without values (b681); 8: keys without the language pack (LP-4a); 10: one JSON object, no sha1 (SCAN-3).
  // 22: the body was one JSON object (b1324 made it one line per entry).
  it.each([2, 3, 4, 5, 6, 7, 8, 10, 22])('a format-%i cache file is ignored; the new outlines carry hashes', (format) => {
    query();
    const { header, body } = readDisk();
    if (format === 10) fs.writeFileSync(diskFile(), JSON.stringify({ format, tool: header.tool, entries: body }));
    else writeDisk({ ...header, format }, body);
    clearParseCache();
    const snap = loadQueryContext(dir).snapshot;
    expect(parseCacheStats()).toEqual({ hits: 0, misses: 3 });
    expect(snap.files.every((f) => /^[0-9a-f]{16}$/.test(f.hash ?? '') && f.elements.every((e) => /^[0-9a-f]{16}$/.test(e.hash ?? '')))).toBe(true);
  });

  it('addContentHashes hashes values too, also when the file has no elements', () => {
    const outline: FileOutline = {
      file: 'v.ts', lineCount: 2, parseError: false, elements: [],
      values: [{ name: 'a', kind: 'value', startLine: 1, endLine: 2, lineCount: 2 }],
    };
    addContentHashes(outline, 'const a = [\n  1];\n');
    expect(outline.values!.every((v) => /^[0-9a-f]{16}$/.test(v.hash ?? ''))).toBe(true);
  });

  it('a cache file of another c4pm version is ignored', () => {
    query();
    const { header, body } = readDisk();
    writeDisk({ ...header, tool: 'c4pm@0.0.0' }, body);
    clearParseCache();
    query();
    expect(parseCacheStats()).toEqual({ hits: 0, misses: 3 });
  });

  it('C4MP_CACHE_DIR=off writes no cache file', () => {
    process.env.C4MP_CACHE_DIR = 'off';
    query();
    clearParseCache();
    query();
    expect(parseCacheStats().misses).toBe(3);
    expect(fs.readdirSync(cacheRoot)).toEqual([]);
  });

  it('writes nothing to the repo folder', () => {
    const before = fs.readdirSync(dir).sort();
    query();
    clearParseCache();
    query();
    expect(fs.readdirSync(dir).sort()).toEqual(before);
  });

  it('a lock held by another live process does not block the query; nothing is written', () => {
    const cacheDir = repoCacheDir(dir)!;
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'parse-cache.lock'), `${process.ppid} ${Date.now()}`);
    const snap = loadQueryContext(dir).snapshot;
    expect(snap.files.map((f) => f.file).sort()).toEqual(['a.ts', 'b.ts', 'c.ts']);
    expect(fs.existsSync(diskFile())).toBe(false);
  }, 15000);
});
