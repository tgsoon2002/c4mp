import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { npmPackJson } from '../../../test/helpers/npmPack';
import { createPackHost, PACK_API_VERSION, validatePackManifest, type LanguagePack } from '../../../src/languages/packApi';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { cppHandler } from '../../../src/languages/cpp';
import { releaseTree } from '../../../src/languages/treesitter';

// LP-8d (b1064): the C++ pack as a package: manifest and contract, the pinned grammar, what the entry may require, the
// trees (it parses nothing itself), the build script and the npm tarball. The behaviour is in parity.test.ts,
// pack-only.test.ts and golden.test.ts.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const read = (...p: string[]): string => fs.readFileSync(path.join(PACK, ...p), 'utf8');
const sha256 = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const builder = require('../../../scripts/build-pack.js') as { buildPack(dir: string): { name: string; version: string; files: string[] }; allPacks(): string[] };
// npm pack --json at 0.1.2: packed 303646 bytes, unpacked 3522118 (the 3.47 MB wasm is 3470627 of them); bounds about 10 % above.
const TARBALL_PACKED = 335 * 1024;
const TARBALL_UNPACKED = 3800 * 1024;
const DIST = ['calls.js', 'cfamily/clib.js', 'cfamily/includeRule.js', 'cfamily/includes.js', 'cfamily/kit.js', 'cfamily/preproc.js', 'imports.js', 'index.js', 'kit.js', 'macros.js', 'outline.js', 'resolve.js', 'symbols.js'];
/** Every file under `<pack>/<dir>`, as `/` paths relative to it, sorted (the pack's src/ and dist/ have the cfamily/ subfolder). */
const filesUnder = (dir: string): string[] => {
  const walk = (d: string): string[] => fs.readdirSync(path.join(PACK, dir, d), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(`${d}${e.name}/`) : [`${d}${e.name}`]));
  return walk('').sort();
};

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-cppkg-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('manifest and contract', () => {
  const manifest = JSON.parse(read('c4mp-pack.json'));

  it('is valid for this c4mp (validatePackManifest), with no unknown key', () => {
    const notes: string[] = [];
    expect(validatePackManifest(manifest, 'c4mp-pack.json', { notes })).toEqual([]);
    expect(notes).toEqual([]);
    expect(manifest.apiVersion).toBe(PACK_API_VERSION);
    expect(manifest).toMatchObject({ name: '@c4mp/lang-cpp', main: 'dist/index.js', languages: ['cpp'] });
  });

  it('package.json agrees with the manifest and ships only what the loader needs', () => {
    const pkg = JSON.parse(read('package.json'));
    expect([pkg.name, pkg.version, pkg.main, pkg.license]).toEqual([manifest.name, manifest.version, manifest.main, manifest.license]);
    expect(pkg.files.sort()).toEqual(['LICENSE', 'README.md', 'c4mp-pack.json', 'dist', 'grammars'].sort());
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.devDependencies).toBeUndefined();
  });

  it('the grammar is the built-in cpp.wasm, byte for byte, with the sha256 the manifest pins', () => {
    const wasm = path.join(PACK, 'grammars', 'cpp.wasm');
    expect(manifest.grammars).toEqual([{ name: 'cpp', file: 'grammars/cpp.wasm', sha256: sha256(wasm) }]);
    expect(sha256(wasm)).toBe(sha256(path.join(PROJECT, 'grammars', 'cpp.wasm')));
    expect(fs.readFileSync(path.join(PROJECT, 'grammars', 'SHA256SUMS'), 'utf8')).toContain(`${sha256(wasm)}  cpp.wasm`);
    expect(read('grammars', 'SOURCE.txt')).toContain(`sha256: ${sha256(wasm)}`);
    expect(fs.existsSync(path.join(PACK, 'grammars', 'LICENSE.tree-sitter-cpp'))).toBe(true);
  });

  it('create(host) returns one spec, `cpp`, that defineLanguage accepts', () => {
    const pack = require(path.join(PACK, manifest.main)) as LanguagePack;
    expect(pack.apiVersion).toBe(PACK_API_VERSION);
    const host = createPackHost({ cpp: () => ({}) });
    const specs = pack.create(host);
    expect(specs.map((s) => s.id)).toEqual(['cpp']);
    expect(specs[0].extensions).toEqual(cppHandler.extensions);
    expect(host.defineLanguage(specs[0]).id).toBe('cpp');
  });

  it('the source is the contract: nothing but `import type` of c4mp, and no import of the core outside kit.ts', () => {
    for (const f of filesUnder('src')) {
      const text = read('src', f);
      const imports = [...text.matchAll(/^(?:import|export)\s[^;]*?from\s+'([^']+)'/gms)];
      for (const m of imports) {
        const line = m[0];
        if (m[1].startsWith('../')) expect({ f, line: line.slice(0, 30) }).toEqual({ f: expect.stringMatching(/^(?:cfamily\/)?kit\.ts$/), line: expect.stringMatching(/^export type/) });
        else if (!m[1].startsWith('./')) expect({ f, spec: m[1] }).toEqual({ f, spec: expect.stringMatching(/^(?:fs|path)$/) });
      }
      expect(text).not.toMatch(/\brequire\(/);
    }
  });
});

describe('the built entry (dist)', () => {
  it('requires only its own files and the node built-ins `fs` and `path`', () => {
    const files = filesUnder('dist').filter((f) => f.endsWith('.js'));
    expect(files.sort()).toEqual(DIST);
    const required = new Set<string>();
    for (const f of files) for (const m of read('dist', f).matchAll(/\brequire\((["'])([^"']+)\1\)/g)) required.add(m[2]);
    expect([...required].filter((s) => !s.startsWith('./')).sort()).toEqual(['fs', 'path']);
  });

  it('loads through the loader: the descriptor carries the pack name and version', () => {
    const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
    if ('problems' in res) throw new Error(res.problems.join('\n'));
    expect(res.pack).toMatchObject({ name: '@c4mp/lang-cpp', version: '0.1.5', languages: ['cpp'], source: 'path' });
    expect(res.descriptors.map((d) => [d.id, d.pack])).toEqual([['cpp', '@c4mp/lang-cpp@0.1.5']]);
  });
});

describe('trees', () => {
  it('the only parse is the resolver\'s own (b594: the files of a translation unit), through the language\'s parse, freed through host.releaseTree', () => {
    const src = filesUnder('src').map((f) => read('src', f)).join('\n');
    expect(src.replace(/JSON\.parse\(|reader\.parse\(/g, '')).not.toMatch(/\.parse\(|new Parser|\.delete\(\)|parseWithGrammar/);   // JSON.parse reads compile_commands.json
    expect(src.match(/reader\.parse\(/g)).toHaveLength(1);
    expect(src.match(/reader\.release\(/g)).toHaveLength(1);
    expect(src.match(/host\.defineLanguage\(spec\)\.parse/g)).toHaveLength(1);
    expect(src.match(/release: host\.releaseTree/g)).toHaveLength(1);
  });

  it('the hooks and the include answers free nothing and parse nothing (c4mp frees the trees it hands over); a name answer frees its own', () => {
    const parsed: unknown[] = [];
    const freed: unknown[] = [];
    const real = createPackHost({ cpp: () => ({}) });
    const host = {
      ...real,
      parseWithGrammar: (...args: unknown[]) => { parsed.push(args); throw new Error('the C++ pack must not parse'); },
      releaseTree: (t: unknown) => { freed.push(t); },
    };
    const spec = (require(path.join(PACK, 'dist', 'index.js')) as LanguagePack).create(host as never)[0];
    const code = '#include "a.h"\n#include <vector>\nclass A {\n  void f() { g(); }\n};\nint A::g() { return 1; }\n';
    const tree = cppHandler.parse(code, 'src/a.cpp');
    expect(spec.outline!(tree, 'src/a.cpp', code).elements.map((e) => e.name)).toEqual(['A', 'A.f', 'A.g']);
    expect(spec.imports!(tree).map((i) => i.spec)).toEqual(['a.h', '<vector>']);
    const resolve = spec.resolver!(path.join(PROJECT, 'test', 'fixtures', 'cppshop'), ['src/a.cpp', 'src/a.h']);
    expect(resolve('src/a.cpp', 'a.h')).toMatchObject({ status: 'internal', target: 'src/a.h' });
    expect(resolve('src/a.cpp', '<vector>')).toMatchObject({ status: 'external' });
    spec.calls!(tree, spec.outline!(tree, 'src/a.cpp', code));
    expect([parsed.length, freed.length]).toEqual([0, 0]);
    releaseTree(tree);   // the one who parsed it frees it
    // b594: a name a call reads is answered from the files of the unit, each parsed once with the language's parse and freed
    expect(resolve('src/a.cpp', 'fn nope ? ')).toMatchObject({ status: 'unresolved' });
    expect(resolve('src/a.cpp', 'fn nope2 ? ')).toMatchObject({ status: 'unresolved' });
    expect([parsed.length, freed.length]).toEqual([0, 1]);
  });
});

describe('the build script', () => {
  /** A copy of the pack's source (no dist) at <tmp>/pack. */
  function copy(name = 'pack'): string {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    for (const n of ['src', 'grammars', 'package.json', 'c4mp-pack.json']) fs.cpSync(path.join(PACK, n), path.join(dir, n), { recursive: true });
    return dir;
  }

  it('builds the same files again, byte for byte', () => {
    const a = copy();
    const r = builder.buildPack(a);
    expect(r).toMatchObject({ name: '@c4mp/lang-cpp', version: '0.1.5' });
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
    fs.appendFileSync(path.join(dir, 'grammars', 'cpp.wasm'), 'x');
    expect(() => builder.buildPack(dir)).toThrow(/grammar grammars\/cpp.wasm: sha256 is [0-9a-f]{64}, c4mp-pack.json says e8822036/);
    const dir2 = copy('pack2');
    const pkg = JSON.parse(fs.readFileSync(path.join(dir2, 'package.json'), 'utf8'));
    pkg.version = '9.9.9';
    fs.writeFileSync(path.join(dir2, 'package.json'), JSON.stringify(pkg));
    expect(() => builder.buildPack(dir2)).toThrow('package.json (@c4mp/lang-cpp 9.9.9) and c4mp-pack.json (@c4mp/lang-cpp 0.1.5) must agree');
  });
});

describe('npm pack', () => {
  it('the tarball holds the files the loader needs and nothing else; unpacked it loads', () => {
    const info = npmPackJson(PACK, tmp);
    expect(info.files.map((f) => f.path).sort()).toEqual([
      'LICENSE', 'README.md', 'c4mp-pack.json', ...DIST.map((f) => `dist/${f}`),
      'grammars/LICENSE.tree-sitter-cpp', 'grammars/SOURCE.txt', 'grammars/cpp.wasm', 'package.json',
    ]);
    expect(info.size).toBeLessThan(TARBALL_PACKED);
    expect(info.unpackedSize).toBeLessThan(TARBALL_UNPACKED);
    const unpacked = path.join(tmp, 'unpacked');
    fs.mkdirSync(unpacked);
    execFileSync('tar', ['-xzf', path.join(tmp, info.filename), '-C', unpacked]);
    const res = loadPackFromDir(path.join(unpacked, 'package'), [{ entry: 'path:unpacked' }], null);
    if ('problems' in res) throw new Error(res.problems.join('\n'));
    expect(res.descriptors.map((d) => d.id)).toEqual(['cpp']);
  });
});
