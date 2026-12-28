import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { npmPackJson } from '../../../test/helpers/npmPack';
import { createPackHost, PACK_API_VERSION, satisfiesRange, validatePackManifest, type LanguagePack } from '../../../src/languages/packApi';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { PRODUCT_VERSION } from '../../../src/constants';
import { PACK } from './helpers';

// b1370 (S1): the Shell pack as a package: manifest and contract, the pinned grammar, what the entry may require, the
// build script and the npm tarball. Behaviour is in lang.test.ts, pack-only.test.ts and golden.test.ts.

const read = (...p: string[]): string => fs.readFileSync(path.join(PACK, ...p), 'utf8');
const sha256 = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const builder = require('../../../scripts/build-pack.js') as { buildPack(dir: string): { name: string; version: string; files: string[] }; allPacks(): string[] };

const filesUnder = (...dir: string[]): string[] => fs.readdirSync(path.join(PACK, ...dir)).sort();

const DIST = ['builtins.js', 'imports.js', 'index.js', 'kit.js', 'outline.js', 'resolve.js'];
// `npm pack --json` of 0.1.0: packed 196 KB, unpacked about 1.4 MB (the wasm is 1.4 MB), plus about 10 %. A bound a
// growing grammar must raise on purpose.
const TARBALL_PACKED = 216 * 1024;
const TARBALL_UNPACKED = 1560 * 1024;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-shpkg-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('manifest and contract', () => {
  const manifest = JSON.parse(read('c4mp-pack.json'));

  it('is valid for this c4mp (validatePackManifest), with no unknown key', () => {
    const notes: string[] = [];
    expect(validatePackManifest(manifest, 'c4mp-pack.json', { notes })).toEqual([]);
    expect(notes).toEqual([]);
    expect(manifest.apiVersion).toBe(PACK_API_VERSION);
    expect(manifest).toMatchObject({ name: '@c4mp/lang-shell', main: 'dist/index.js', languages: ['shell'], engines: { c4mp: '>=0.13.0' } });
    expect(satisfiesRange(PRODUCT_VERSION, manifest.engines.c4mp)).toBe(true);
  });

  it('package.json agrees with the manifest and ships only what the loader needs', () => {
    const pkg = JSON.parse(read('package.json'));
    expect([pkg.name, pkg.version, pkg.main, pkg.license]).toEqual([manifest.name, manifest.version, manifest.main, manifest.license]);
    expect(pkg.files.sort()).toEqual(['LICENSE', 'README.md', 'c4mp-pack.json', 'dist', 'grammars'].sort());
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.devDependencies).toBeUndefined();
  });

  it('create(host) returns one spec, `shell`, that defineLanguage accepts', () => {
    const pack = require(path.join(PACK, manifest.main)) as LanguagePack;
    expect(pack.apiVersion).toBe(PACK_API_VERSION);
    const host = createPackHost({ bash: () => ({}) });
    const specs = pack.create(host);
    expect(specs.map((s) => s.id)).toEqual(['shell']);
    expect(specs[0].extensions).toEqual(['.sh', '.bash']);
    expect(host.defineLanguage(specs[0]).id).toBe('shell');
    expect(() => pack.create(createPackHost({}))).toThrow('pack grammar "bash" is not loaded');
  });

  it('the source is the contract: only `import type` of c4mp (kit.ts), `path` and `fs`, and no require()', () => {
    for (const f of filesUnder('src')) {
      const text = read('src', f);
      for (const m of text.matchAll(/^(?:import|export)\s[^;]*?from\s+'([^']+)'/gms)) {
        if (m[1].startsWith('../')) expect({ f, line: m[0].slice(0, 30) }).toEqual({ f: 'kit.ts', line: expect.stringMatching(/^export type/) });
        else if (!m[1].startsWith('./')) expect({ f, spec: m[1] }).toEqual({ f, spec: expect.stringMatching(/^(?:path|fs)$/) });
      }
      expect(text).not.toMatch(/\brequire\(/);
    }
  });
});

describe('the built entry (dist)', () => {
  it('requires only its own files and the node built-ins `path` and `fs`', () => {
    const files = filesUnder('dist').filter((f) => f.endsWith('.js'));
    expect(files).toEqual(DIST);
    const required = new Set<string>();
    for (const f of files) for (const m of read('dist', f).matchAll(/\brequire\((["'])([^"']+)\1\)/g)) required.add(m[2]);
    expect([...required].filter((s) => !s.startsWith('./')).sort()).toEqual(['fs', 'path']);
  });

  it('loads through the loader: the descriptor carries the pack name and version', () => {
    const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
    if ('problems' in res) throw new Error(res.problems.join('\n'));
    expect(res.pack).toMatchObject({ name: '@c4mp/lang-shell', version: '0.1.0', languages: ['shell'], source: 'path' });
    expect(res.descriptors.map((d) => [d.id, d.pack])).toEqual([['shell', '@c4mp/lang-shell@0.1.0']]);
  });
});

describe('trees', () => {
  it('the pack parses nothing itself (the resolver reads text only), so it has no tree to free', () => {
    const src = filesUnder('src').map((f) => read('src', f)).join('\n');
    expect(src).not.toMatch(/\.parse\(|parseWithGrammar|new Parser|\.delete\(\)|releaseTree/);
  });
});

describe('the build script', () => {
  function copy(name = 'pack'): string {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    for (const n of ['src', 'grammars', 'package.json', 'c4mp-pack.json']) fs.cpSync(path.join(PACK, n), path.join(dir, n), { recursive: true });
    return dir;
  }

  it('builds the same files again, byte for byte', () => {
    const a = copy();
    const r = builder.buildPack(a);
    expect(r).toMatchObject({ name: '@c4mp/lang-shell', version: '0.1.0' });
    for (const f of r.files) expect(fs.readFileSync(path.join(a, 'dist', f), 'utf8')).toBe(read('dist', f));
    expect(builder.allPacks()).toContain(PACK);
  });

  it('refuses a grammar whose bytes differ from the manifest', () => {
    const dir = copy();
    fs.appendFileSync(path.join(dir, 'grammars', 'bash.wasm'), 'x');
    expect(() => builder.buildPack(dir)).toThrow(/grammar grammars\/bash.wasm: sha256 is [0-9a-f]{64}, c4mp-pack.json says 3afd803c/);
  });
});

describe('npm pack', () => {
  it('the tarball holds the files the loader needs and nothing else (no fixtures, tests or scripts); unpacked it loads', () => {
    const info = npmPackJson(PACK, tmp);
    expect(info.files.map((f) => f.path).sort()).toEqual([
      'LICENSE', 'README.md', 'c4mp-pack.json', ...DIST.map((f) => `dist/${f}`),
      'grammars/LICENSE.tree-sitter-bash', 'grammars/SOURCE.txt', 'grammars/bash.wasm', 'package.json',
    ].sort());
    expect(info.size).toBeLessThan(TARBALL_PACKED);
    expect(info.unpackedSize).toBeLessThan(TARBALL_UNPACKED);
    expect(sha256(path.join(PACK, 'grammars', 'bash.wasm'))).toBe(JSON.parse(read('c4mp-pack.json')).grammars[0].sha256);
    const unpacked = path.join(tmp, 'unpacked');
    fs.mkdirSync(unpacked);
    execFileSync('tar', ['-xzf', path.join(tmp, info.filename), '-C', unpacked]);
    const res = loadPackFromDir(path.join(unpacked, 'package'), [{ entry: 'path:unpacked' }], null);
    if ('problems' in res) throw new Error(res.problems.join('\n'));
    expect(res.descriptors.map((d) => d.id)).toEqual(['shell']);
  });
});
