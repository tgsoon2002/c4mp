import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ParsedFile, beginParseGeneration, clearParseCache, getCachedParse, loadParseCacheDisk, parseCacheStats, saveParseCacheDisk, storeParse,
} from '../src/parseCache';
import { TOOL_VERSION } from '../src/constants';
import type { LanguageHandler } from '../src/types';

// b1324 (R6): the cache holds each entry as JSON bytes; a hit parses one entry into a new object.

const handler = { id: 'toy', extensions: ['.toy'] } as unknown as LanguageHandler;
const make = (file: string): ParsedFile => ({
  outline: { file, lineCount: 2, parseError: false, elements: [{ name: 'f', kind: 'function', startLine: 1, endLine: 2, lineCount: 2 }] },
  rawImports: [{ specifier: './x', line: 1 } as never],
});

describe('parse cache entries as JSON bytes', () => {
  let dir: string;
  const diskFile = () => path.join(dir, 'parse-cache.json');
  const writeFormat23 = (lines: string[], sha1?: string) => {
    const body = Buffer.from(lines.join('\n'));
    const header = { format: 23, tool: TOOL_VERSION, sha1: sha1 ?? crypto.createHash('sha1').update(body).digest('hex') };
    fs.writeFileSync(diskFile(), Buffer.concat([Buffer.from(`${JSON.stringify(header)}\n`), body]));
  };

  beforeEach(() => {
    clearParseCache();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-pce-'));
    beginParseGeneration();
  });
  afterEach(() => {
    clearParseCache();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const mutate = (v: ParsedFile) => {
    v.outline.elements.push({ name: 'g', kind: 'function', startLine: 1, endLine: 1, lineCount: 1 });
    v.outline.file = 'x';
    delete v.rawImports;
  };

  it('a returned value can be changed without changing the next hit', () => {
    const original = make('a.toy');
    storeParse('a.toy', 'x', handler, original);
    const a = getCachedParse('a.toy', 'x', handler, false)!;
    mutate(a);
    const b = getCachedParse('a.toy', 'x', handler, false)!;
    expect(b).toEqual(make('a.toy'));
    expect(b).not.toBe(a);
    expect(b.outline).not.toBe(a.outline);
  });

  it('the same for an entry loaded from disk, across two loads in one process', () => {
    storeParse('a.toy', 'x', handler, make('a.toy'));
    saveParseCacheDisk(dir);
    for (let round = 0; round < 2; round++) {
      clearParseCache();
      beginParseGeneration();
      loadParseCacheDisk(dir);
      const a = getCachedParse('a.toy', 'x', handler, false)!;
      mutate(a);
      const b = getCachedParse('a.toy', 'x', handler, false)!;
      expect(b).toEqual(make('a.toy'));
      expect(b).not.toBe(a);
      mutate(b);
      expect(getCachedParse('a.toy', 'x', handler, false)).toEqual(make('a.toy'));
    }
  });

  it('a hit never shares objects with the value stored', () => {
    const v = make('a.toy');
    storeParse('a.toy', 'x', handler, v);
    mutate(v);
    expect(getCachedParse('a.toy', 'x', handler, false)).toEqual(make('a.toy'));
  });

  it('a value stored in this process equals the value read from disk (undefined fields dropped)', () => {
    const v = { ...make('a.toy'), calls: undefined, scope: undefined } as ParsedFile;
    storeParse('a.toy', 'x', handler, v);
    const hit = getCachedParse('a.toy', 'x', handler, false);
    expect(hit).toEqual(JSON.parse(JSON.stringify(v)));
    expect('calls' in hit!).toBe(false);
  });

  it('a hit without calls when calls are wanted is a miss and the entry stays', () => {
    const wantsCalls = { ...handler, calls: () => ({}) } as unknown as LanguageHandler;
    storeParse('a.toy', 'x', wantsCalls, make('a.toy'));
    expect(getCachedParse('a.toy', 'x', wantsCalls, true)).toBeUndefined();
    expect(getCachedParse('a.toy', 'x', wantsCalls, false)).toBeDefined();
  });

  it('a broken entry is a miss, dropped, and the cache stays usable', () => {
    const good = JSON.stringify(make('g.toy'));
    const key = (name: string) => JSON.stringify(`${name}\0${crypto.createHash('sha1').update('x').digest('hex')}\0toy\0`);
    writeFormat23([`${key('g.toy')}\t${good}`, `${key('t.toy')}\t{"outline":{"fi`, `${key('w.toy')}\t{}`]);
    loadParseCacheDisk(dir);
    expect(getCachedParse('g.toy', 'x', handler, false)).toEqual(make('g.toy'));
    expect(getCachedParse('t.toy', 'x', handler, false)).toBeUndefined();
    expect(getCachedParse('w.toy', 'x', handler, false)).toBeUndefined();
    expect(parseCacheStats()).toEqual({ hits: 1, misses: 2 });
    saveParseCacheDisk(dir);
    const text = fs.readFileSync(diskFile(), 'utf8');
    expect(text.split('\n').length).toBe(2);   // header + the one good entry
  });

  it('keys with NUL, tab, newline, quote and non-ASCII round-trip; bad lines are skipped', () => {
    const keys = ['a\0b', 'tab\there', 'new\nline', 'quo"te', 'é/ü.toy'];
    keys.forEach((k, i) => storeParse(k, 'x', handler, make(`f${i}.toy`)));
    saveParseCacheDisk(dir);
    const lines = fs.readFileSync(diskFile(), 'utf8').split('\n');
    expect(lines.length).toBe(1 + keys.length);   // no raw newline inside a key
    // append bad lines: no tab; key not a string
    const text = fs.readFileSync(diskFile());
    const header = JSON.parse(lines[0]);
    const body = text.subarray(text.indexOf(10) + 1);
    const withBad = Buffer.concat([body, Buffer.from('\nnotab\n123\t{}\n')]);
    header.sha1 = crypto.createHash('sha1').update(withBad).digest('hex');
    fs.writeFileSync(diskFile(), Buffer.concat([Buffer.from(`${JSON.stringify(header)}\n`), withBad]));
    clearParseCache();
    beginParseGeneration();
    loadParseCacheDisk(dir);
    keys.forEach((k, i) => expect(getCachedParse(k, 'x', handler, false)).toEqual(make(`f${i}.toy`)));
  });

  it('an empty body loads zero entries', () => {
    writeFormat23([]);
    loadParseCacheDisk(dir);
    expect(getCachedParse('a.toy', 'x', handler, false)).toBeUndefined();
  });

  it('a body whose bytes changed inside a value fails the checksum', () => {
    storeParse('a.toy', 'x', handler, make('a.toy'));
    saveParseCacheDisk(dir);
    const text = fs.readFileSync(diskFile(), 'utf8').replace('"lineCount":2', '"lineCount":3');
    fs.writeFileSync(diskFile(), text);
    clearParseCache();
    beginParseGeneration();
    loadParseCacheDisk(dir);
    expect(getCachedParse('a.toy', 'x', handler, false)).toBeUndefined();
  });
});
