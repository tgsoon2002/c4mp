import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { createPackHost, PACK_API_VERSION, validatePackManifest, type LanguagePack } from '../../../src/languages/packApi';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { swiftHandler } from '../../../src/languages/swift';
import { releaseTree } from '../../../src/languages/treesitter';

// LP-8e (b1065): the Swift pack as a package: manifest and contract, the pinned grammar, what the entry may require, the
// trees it frees (none: it parses nothing itself), the build script and the npm tarball. The behaviour is in
// parity.test.ts, pack-only.test.ts and golden.test.ts.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const read = (...p: string[]): string => fs.readFileSync(path.join(PACK, ...p), 'utf8');
const sha256 = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const builder = require('../../../scripts/build-pack.js') as { buildPack(dir: string): { name: string; version: string; files: string[] }; allPacks(): string[] };

// npm pack of 0.1.1: 320529 bytes packed, 3455165 unpacked (the 3.4 MB wasm is 3424601 of them); bounds = that plus about 10 %.
const SIZE_PACKED = 355 * 1024;
const SIZE_UNPACKED = 3700 * 1024;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-swpkg-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('manifest and contract', () => {
  const manifest = JSON.parse(read('c4mp-pack.json'));

  it('is valid for this c4mp (validatePackManifest), with no unknown key', () => {
    const notes: string[] = [];
    expect(validatePackManifest(manifest, 'c4mp-pack.json', { notes })).toEqual([]);
    expect(notes).toEqual([]);
    expect(manifest.apiVersion).toBe(PACK_API_VERSION);
    expect(manifest).toMatchObject({ name: '@c4mp/lang-swift', main: 'dist/index.js', languages: ['swift'] });
  });

  it('package.json agrees with the manifest and ships only what the loader needs', () => {
    const pkg = JSON.parse(read('package.json'));
    expect([pkg.name, pkg.version, pkg.main, pkg.license]).toEqual([manifest.name, manifest.version, manifest.main, manifest.license]);
    expect(pkg.files.sort()).toEqual(['LICENSE', 'README.md', 'c4mp-pack.json', 'dist', 'grammars'].sort());
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.devDependencies).toBeUndefined();
  });

  it('the grammar is the built-in swift.wasm (the b1071 rebuild), byte for byte, with the sha256 the manifest pins', () => {
    const wasm = path.join(PACK, 'grammars', 'swift.wasm');
    expect(manifest.grammars).toEqual([{ name: 'swift', file: 'grammars/swift.wasm', sha256: sha256(wasm) }]);
    expect(sha256(wasm)).toBe(sha256(path.join(PROJECT, 'grammars', 'swift.wasm')));
    expect(fs.readFileSync(path.join(PROJECT, 'grammars', 'SHA256SUMS'), 'utf8')).toContain(`${sha256(wasm)}  swift.wasm`);
    expect(read('grammars', 'SOURCE.txt')).toContain(`sha256: ${sha256(wasm)}`);
    expect(fs.existsSync(path.join(PACK, 'grammars', 'LICENSE.tree-sitter-swift'))).toBe(true);
  });

  it('create(host) returns one spec, `swift`, that defineLanguage accepts', () => {
    const pack = require(path.join(PACK, manifest.main)) as LanguagePack;
    expect(pack.apiVersion).toBe(PACK_API_VERSION);
    const specs = pack.create(createPackHost({ swift: () => ({}) }));
    expect(specs.map((s) => s.id)).toEqual(['swift']);
    expect(specs[0].extensions).toEqual(swiftHandler.extensions);
  });

  it('the source is the contract: nothing but `import type` of c4mp, and no import of the core outside kit.ts', () => {
    for (const f of fs.readdirSync(path.join(PACK, 'src'))) {
      const text = read('src', f);
      const imports = [...text.matchAll(/^(?:import|export)\s[^;]*?from\s+'([^']+)'/gms)];
      for (const m of imports) {
        const line = m[0];
        if (m[1].startsWith('../')) expect({ f, line: line.slice(0, 30) }).toEqual({ f: 'kit.ts', line: expect.stringMatching(/^export type/) });
        else if (!m[1].startsWith('./')) expect({ f, spec: m[1] }).toEqual({ f, spec: expect.stringMatching(/^(?:fs|path)$/) });
      }
      expect(text).not.toMatch(/\brequire\(/);
    }
  });
});

describe('the built entry (dist)', () => {
  it('requires only its own files and the node built-ins `fs` and `path`', () => {
    const files = fs.readdirSync(path.join(PACK, 'dist')).filter((f) => f.endsWith('.js'));
    expect(files.sort()).toEqual(['calls.js', 'imports.js', 'index.js', 'kit.js', 'outline.js', 'resolve.js']);
    const required = new Set<string>();
    for (const f of files) for (const m of read('dist', f).matchAll(/\brequire\((["'])([^"']+)\1\)/g)) required.add(m[2]);
    expect([...required].filter((s) => !s.startsWith('./')).sort()).toEqual(['fs', 'path']);
  });

  it('loads through the loader: the descriptor carries the pack name and version', () => {
    const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
    if ('problems' in res) throw new Error(res.problems.join('\n'));
    expect(res.pack).toMatchObject({ name: '@c4mp/lang-swift', version: '0.1.1', languages: ['swift'], source: 'path' });
    expect(res.descriptors.map((d) => [d.id, d.pack])).toEqual([['swift', '@c4mp/lang-swift@0.1.1']]);
  });
});

describe('trees', () => {
  it('the pack parses nothing itself and frees nothing (the resolver reads Package.swift as text)', () => {
    const src = fs.readdirSync(path.join(PACK, 'src')).map((f) => read('src', f)).join('\n');
    expect(src).not.toMatch(/\.parse\(|new Parser|\.delete\(\)|parseWithGrammar|releaseTree/);
  });

  it('the hooks and the resolver never call host.parseWithGrammar or host.releaseTree (c4mp frees the trees it hands over)', () => {
    const parsed: unknown[] = [];
    const freed: unknown[] = [];
    const real = createPackHost({ swift: () => ({}) });
    const host = {
      ...real,
      parseWithGrammar: (_id: string, _g: () => unknown, code: string, file?: string) => { const t = swiftHandler.parse(code, file ?? ''); parsed.push(t); return t; },
      releaseTree: (t: unknown) => { freed.push(t); },
    };
    const spec = (require(path.join(PACK, 'dist', 'index.js')) as LanguagePack).create(host as never)[0];
    const code = '@testable import Shop\nimport struct Kit.Format\nclass A {\n  func f() -> Int { g() }\n  func g() -> Int { 1 }\n}\n';
    const tree = swiftHandler.parse(code, 'Sources/App/A.swift');
    const outline = spec.outline!(tree, 'Sources/App/A.swift', code);
    expect(outline.elements.map((e) => e.name)).toEqual(['A', 'A.f', 'A.g']);
    expect(spec.imports!(tree).map((i) => i.spec)).toEqual(['Shop', 'Kit.Format']);
    const repo = fs.mkdtempSync(path.join(tmp, 'repo-'));
    fs.mkdirSync(path.join(repo, 'Sources', 'Shop'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'Package.swift'), 'let p = Package(name: "P", targets: [.target(name: "Shop"), .target(name: "App")])\n');
    fs.writeFileSync(path.join(repo, 'Sources', 'Shop', 'Shop.swift'), 'public func shop() {}\n');
    const resolve = spec.resolver!(repo, ['Package.swift', 'Sources/Shop/Shop.swift', 'Sources/App/A.swift']);
    expect(resolve('Sources/App/A.swift', 'Shop')).toMatchObject({ status: 'internal', target: 'Sources/Shop/Shop.swift' });
    expect(resolve('Sources/App/A.swift', 'Kit.Format')).toMatchObject({ status: 'external', pkg: 'Kit' });
    expect([parsed.length, freed.length]).toEqual([0, 0]);
    releaseTree(tree);   // the one who parsed it frees it
  });

  it('an unreadable Package.swift is logged through host.log and skipped, not thrown', () => {
    const lines: unknown[][] = [];
    const real = createPackHost({ swift: () => ({}) });
    const host = { ...real, log: (...a: unknown[]) => { lines.push(a); } };
    const spec = (require(path.join(PACK, 'dist', 'index.js')) as LanguagePack).create(host as never)[0];
    const repo = fs.mkdtempSync(path.join(tmp, 'repo-'));
    const resolve = spec.resolver!(repo, ['Package.swift', 'Sources/Shop/Shop.swift']);   // listed, but not on disk
    expect(resolve('Sources/Shop/Shop.swift', 'Shop')).toMatchObject({ status: 'external', pkg: 'Shop' });
    expect(lines.some((l) => l[0] === 'swift-resolve' && l[1] === 'manifest-unreadable')).toBe(true);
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
    expect(r).toMatchObject({ name: '@c4mp/lang-swift', version: '0.1.1' });
    for (const f of r.files) expect(fs.readFileSync(path.join(a, 'dist', f), 'utf8')).toBe(read('dist', f));
    expect(builder.allPacks()).toContain(PACK);
  });

  it('refuses a pack whose entry needs a module other than path/fs, naming the pack and the file', () => {
    const dir = copy();
    fs.appendFileSync(path.join(dir, 'src', 'imports.ts'), "\nimport * as fsx from 'fs-extra';\nexport const x = fsx;\n");
    expect(() => builder.buildPack(dir)).toThrow("dist/imports.js requires 'fs-extra': a pack may require only path, fs");
  });

  it('refuses a grammar whose bytes differ from the manifest, and a package.json that disagrees', () => {
    const dir = copy();
    fs.appendFileSync(path.join(dir, 'grammars', 'swift.wasm'), 'x');
    expect(() => builder.buildPack(dir)).toThrow(/grammar grammars\/swift.wasm: sha256 is [0-9a-f]{64}, c4mp-pack.json says 1d283f5a/);
    const dir2 = copy('pack2');
    const pkg = JSON.parse(fs.readFileSync(path.join(dir2, 'package.json'), 'utf8'));
    pkg.version = '9.9.9';
    fs.writeFileSync(path.join(dir2, 'package.json'), JSON.stringify(pkg));
    expect(() => builder.buildPack(dir2)).toThrow('package.json (@c4mp/lang-swift 9.9.9) and c4mp-pack.json (@c4mp/lang-swift 0.1.1) must agree');
  });
});

describe('npm pack', () => {
  it('the tarball holds the files the loader needs and nothing else; unpacked it loads', () => {
    const out = execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', tmp], { cwd: PACK, encoding: 'utf8' });
    const [info] = JSON.parse(out) as { filename: string; size: number; unpackedSize: number; files: { path: string }[] }[];
    expect(info.files.map((f) => f.path).sort()).toEqual([
      'LICENSE', 'README.md', 'c4mp-pack.json', 'dist/calls.js', 'dist/imports.js', 'dist/index.js', 'dist/kit.js', 'dist/outline.js', 'dist/resolve.js',
      'grammars/LICENSE.tree-sitter-swift', 'grammars/SOURCE.txt', 'grammars/swift.wasm', 'package.json',
    ]);
    expect(info.size).toBeLessThan(SIZE_PACKED);
    expect(info.unpackedSize).toBeLessThan(SIZE_UNPACKED);
    const unpacked = path.join(tmp, 'unpacked');
    fs.mkdirSync(unpacked);
    execFileSync('tar', ['-xzf', path.join(tmp, info.filename), '-C', unpacked]);
    const res = loadPackFromDir(path.join(unpacked, 'package'), [{ entry: 'path:unpacked' }], null);
    if ('problems' in res) throw new Error(res.problems.join('\n'));
    expect(res.descriptors.map((d) => d.id)).toEqual(['swift']);
  });
});
