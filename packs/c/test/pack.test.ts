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

// b1366 (C3): the C pack as a package: manifest and contract, the pinned grammar, what the entry may require, the trees it
// frees (none), the build script and the npm tarball. Behaviour is in lang.test.ts, pack-only.test.ts and golden.test.ts.

const read = (...p: string[]): string => fs.readFileSync(path.join(PACK, ...p), 'utf8');
const sha256 = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const builder = require('../../../scripts/build-pack.js') as { buildPack(dir: string): { name: string; version: string; files: string[] }; allPacks(): string[] };

/** Every file under `<pack>/<dir>`, as `/` paths relative to it, sorted (src/ and dist/ have the cfamily/ subfolder). */
function filesUnder(...dir: string[]): string[] {
  return fs.readdirSync(path.join(PACK, ...dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => path.relative(path.join(PACK, ...dir), path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
}

const DIST = ['calls.js', 'cfamily/clib.js', 'cfamily/includeRule.js', 'cfamily/includes.js', 'cfamily/kit.js', 'cfamily/preproc.js', 'imports.js',
  'index.js', 'kit.js', 'macros.js', 'outline.js', 'resolve.js', 'symbols.js'];
// the wasm is 645 KB (compresses to 73 KB); the JS and docs are about 50 KB: packed 94.5 KB, unpacked 695 KB, plus about 10 %.
// A bound a growing grammar must raise on purpose.
const TARBALL_PACKED = 104 * 1024;
const TARBALL_UNPACKED = 760 * 1024;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-cpkg-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('manifest and contract', () => {
  const manifest = JSON.parse(read('c4mp-pack.json'));

  it('is valid for this c4mp (validatePackManifest), with no unknown key, and asks for the c4mp that has yieldExtensions', () => {
    const notes: string[] = [];
    expect(validatePackManifest(manifest, 'c4mp-pack.json', { notes })).toEqual([]);
    expect(notes).toEqual([]);
    expect(manifest.apiVersion).toBe(PACK_API_VERSION);
    expect(manifest).toMatchObject({ name: '@c4mp/lang-c', main: 'dist/index.js', languages: ['c'], engines: { c4mp: '>=0.13.0' } });
    expect(satisfiesRange(PRODUCT_VERSION, manifest.engines.c4mp)).toBe(true);
  });

  it('package.json agrees with the manifest and ships only what the loader needs', () => {
    const pkg = JSON.parse(read('package.json'));
    expect([pkg.name, pkg.version, pkg.main, pkg.license]).toEqual([manifest.name, manifest.version, manifest.main, manifest.license]);
    expect(pkg.files.sort()).toEqual(['LICENSE', 'README.md', 'c4mp-pack.json', 'dist', 'grammars'].sort());
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.devDependencies).toBeUndefined();
  });

  it('create(host) returns one spec, `c`, that defineLanguage accepts', () => {
    const pack = require(path.join(PACK, manifest.main)) as LanguagePack;
    expect(pack.apiVersion).toBe(PACK_API_VERSION);
    const host = createPackHost({ c: () => ({}) });
    const specs = pack.create(host);
    expect(specs.map((s) => s.id)).toEqual(['c']);
    expect(specs[0].extensions).toEqual(['.c', '.h']);
    expect(host.defineLanguage(specs[0]).id).toBe('c');
    expect(() => pack.create(createPackHost({}))).toThrow('pack grammar "c" is not loaded');
  });

  it('the source is the contract: only `import type` of c4mp (kit.ts), `path` and `fs`, and no require()', () => {
    for (const f of filesUnder('src')) {
      const text = read('src', f);
      for (const m of text.matchAll(/^(?:import|export)\s[^;]*?from\s+'([^']+)'/gms)) {
        if (m[1].startsWith('../')) expect({ f, line: m[0].slice(0, 30) }).toEqual({ f: expect.stringMatching(/^(?:cfamily\/)?kit\.ts$/), line: expect.stringMatching(/^export type/) });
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
    expect([...required].filter((s) => !s.startsWith('./') && !s.startsWith('../')).sort()).toEqual(['fs', 'path']);
  });

  it('loads through the loader: the descriptor carries the pack name and version', () => {
    const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
    if ('problems' in res) throw new Error(res.problems.join('\n'));
    expect(res.pack).toMatchObject({ name: '@c4mp/lang-c', version: '0.1.0', languages: ['c'], source: 'path' });
    expect(res.descriptors.map((d) => [d.id, d.pack])).toEqual([['c', '@c4mp/lang-c@0.1.0']]);
  });
});

describe('trees', () => {
  it('the only parse is the resolver\'s own (C4: a file the scan gave no facts of), through host.parseWithGrammar, freed through host.releaseTree', () => {
    const src = filesUnder('src').map((f) => read('src', f)).join('\n');
    // JSON.parse reads compile_commands.json; reader.parse / reader.release are the resolver's own parse and its release
    // and `host.parseWithGrammar('c', grammar, code, file)` / `host.releaseTree` are what index.ts hands the resolver
    expect(src.replace(/JSON\.parse\(|reader\.parse\(|reader\.release\(|host\.parseWithGrammar\('c', grammar, code, file\)|release: host\.releaseTree/g, ''))
      .not.toMatch(/\.parse\(|parseWithGrammar|new Parser|\.delete\(\)|releaseTree/);
    expect(src.match(/reader\.parse\(/g)).toHaveLength(1);
    expect(src.match(/reader\.release\(/g)).toHaveLength(1);
    expect(src.match(/host\.parseWithGrammar\('c', grammar, code, file\)/g)).toHaveLength(1);
    expect(src.match(/release: host\.releaseTree/g)).toHaveLength(1);
    expect(read('src', 'symbols.ts')).toMatch(/try \{ f = scanCDefs\(tree, reader\.outline\(tree, file, code\)\); \} finally \{ reader\.release\(tree\); \}/);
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
    expect(r).toMatchObject({ name: '@c4mp/lang-c', version: '0.1.0' });
    for (const f of r.files) expect(fs.readFileSync(path.join(a, 'dist', f), 'utf8')).toBe(read('dist', f));
    expect(builder.allPacks()).toContain(PACK);
  });

  it('refuses a pack whose entry needs a module other than path/fs, naming the pack and the file', () => {
    const dir = copy();
    fs.appendFileSync(path.join(dir, 'src', 'macros.ts'), "\nimport * as fsx from 'fs-extra';\nexport const x = fsx;\n");
    expect(() => builder.buildPack(dir)).toThrow("dist/macros.js requires 'fs-extra': a pack may require only path, fs");
  });

  it('refuses a grammar whose bytes differ from the manifest, and a package.json that disagrees', () => {
    const dir = copy();
    fs.appendFileSync(path.join(dir, 'grammars', 'c.wasm'), 'x');
    expect(() => builder.buildPack(dir)).toThrow(/grammar grammars\/c.wasm: sha256 is [0-9a-f]{64}, c4mp-pack.json says ebe5cd34/);
    const dir2 = copy('pack2');
    const pkg = JSON.parse(fs.readFileSync(path.join(dir2, 'package.json'), 'utf8'));
    pkg.version = '9.9.9';
    fs.writeFileSync(path.join(dir2, 'package.json'), JSON.stringify(pkg));
    expect(() => builder.buildPack(dir2)).toThrow('package.json (@c4mp/lang-c 9.9.9) and c4mp-pack.json (@c4mp/lang-c 0.1.0) must agree');
  });
});

describe('npm pack', () => {
  it('the tarball holds the files the loader needs and nothing else (no fixtures, tests or scripts); unpacked it loads', () => {
    const info = npmPackJson(PACK, tmp);
    expect(info.files.map((f) => f.path).sort()).toEqual([
      'LICENSE', 'README.md', 'c4mp-pack.json', ...DIST.map((f) => `dist/${f}`),
      'grammars/LICENSE.tree-sitter-c', 'grammars/SOURCE.txt', 'grammars/c.wasm', 'package.json',
    ].sort());
    expect(info.size).toBeLessThan(TARBALL_PACKED);
    expect(info.unpackedSize).toBeLessThan(TARBALL_UNPACKED);
    expect(sha256(path.join(PACK, 'grammars', 'c.wasm'))).toBe(JSON.parse(read('c4mp-pack.json')).grammars[0].sha256);
    const unpacked = path.join(tmp, 'unpacked');
    fs.mkdirSync(unpacked);
    execFileSync('tar', ['-xzf', path.join(tmp, info.filename), '-C', unpacked]);
    const res = loadPackFromDir(path.join(unpacked, 'package'), [{ entry: 'path:unpacked' }], null);
    if ('problems' in res) throw new Error(res.problems.join('\n'));
    expect(res.descriptors.map((d) => d.id)).toEqual(['c']);
  });
});
