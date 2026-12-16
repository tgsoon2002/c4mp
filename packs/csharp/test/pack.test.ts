import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { createPackHost, PACK_API_VERSION, validatePackManifest, type LanguagePack } from '../../../src/languages/packApi';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { csharpHandler } from '../../../src/languages/csharp';
import { releaseTree } from '../../../src/languages/treesitter';

// LP-8b (b1062): the C# pack as a package: manifest and contract, the pinned grammar, what the entry may require, the
// trees it frees, the build script and the npm tarball. The behaviour is in parity.test.ts, pack-only.test.ts and
// golden.test.ts.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const read = (...p: string[]): string => fs.readFileSync(path.join(PACK, ...p), 'utf8');
const sha256 = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const builder = require('../../../scripts/build-pack.js') as { buildPack(dir: string): { name: string; version: string; files: string[] }; allPacks(): string[] };

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-cspkg-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('manifest and contract', () => {
  const manifest = JSON.parse(read('c4mp-pack.json'));

  it('is valid for this c4mp (validatePackManifest), with no unknown key', () => {
    const notes: string[] = [];
    expect(validatePackManifest(manifest, 'c4mp-pack.json', { notes })).toEqual([]);
    expect(notes).toEqual([]);
    expect(manifest.apiVersion).toBe(PACK_API_VERSION);
    expect(manifest).toMatchObject({ name: '@c4mp/lang-csharp', main: 'dist/index.js', languages: ['csharp'] });
  });

  it('package.json agrees with the manifest and ships only what the loader needs', () => {
    const pkg = JSON.parse(read('package.json'));
    expect([pkg.name, pkg.version, pkg.main, pkg.license]).toEqual([manifest.name, manifest.version, manifest.main, manifest.license]);
    expect(pkg.files.sort()).toEqual(['LICENSE', 'README.md', 'c4mp-pack.json', 'dist', 'grammars'].sort());
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.devDependencies).toBeUndefined();
  });

  it('the grammar is the built-in csharp.wasm, byte for byte, with the sha256 the manifest pins', () => {
    const wasm = path.join(PACK, 'grammars', 'csharp.wasm');
    expect(manifest.grammars).toEqual([{ name: 'csharp', file: 'grammars/csharp.wasm', sha256: sha256(wasm) }]);
    expect(sha256(wasm)).toBe(sha256(path.join(PROJECT, 'grammars', 'csharp.wasm')));
    expect(fs.readFileSync(path.join(PROJECT, 'grammars', 'SHA256SUMS'), 'utf8')).toContain(`${sha256(wasm)}  csharp.wasm`);
    expect(fs.existsSync(path.join(PACK, 'grammars', 'LICENSE.tree-sitter-c-sharp'))).toBe(true);
  });

  it('create(host) returns one spec, `csharp`, that defineLanguage accepts', () => {
    const pack = require(path.join(PACK, manifest.main)) as LanguagePack;
    expect(pack.apiVersion).toBe(PACK_API_VERSION);
    const specs = pack.create(createPackHost({ csharp: () => ({}) }));
    expect(specs.map((s) => s.id)).toEqual(['csharp']);
    expect(specs[0].extensions).toEqual(csharpHandler.extensions);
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
    expect(files.sort()).toEqual(['calls.js', 'imports.js', 'index.js', 'kit.js', 'outline.js', 'resolve.js', 'stubs.js']);
    const required = new Set<string>();
    for (const f of files) for (const m of read('dist', f).matchAll(/\brequire\((["'])([^"']+)\1\)/g)) required.add(m[2]);
    expect([...required].filter((s) => !s.startsWith('./')).sort()).toEqual(['fs', 'path']);
  });

  it('loads through the loader: the descriptor carries the pack name and version', () => {
    const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
    if ('problems' in res) throw new Error(res.problems.join('\n'));
    expect(res.pack).toMatchObject({ name: '@c4mp/lang-csharp', version: '0.1.0', languages: ['csharp'], source: 'path' });
    expect(res.descriptors.map((d) => [d.id, d.pack])).toEqual([['csharp', '@c4mp/lang-csharp@0.1.0']]);
  });
});

describe('trees', () => {
  it('the only parse is the resolver\'s own, through host.parseWithGrammar, and each such tree is freed through host.releaseTree', () => {
    const src = fs.readdirSync(path.join(PACK, 'src')).map((f) => read('src', f)).join('\n');
    expect(src).not.toMatch(/\.parse\(|new Parser|\.delete\(\)/);
    expect(src.match(/host\.parseWithGrammar\(/g)).toHaveLength(1);
    expect(src.match(/host\.releaseTree\(/g)).toHaveLength(1);
  });

  it('the resolver frees every tree it parsed; the hooks free nothing (c4mp frees the trees it hands over)', () => {
    const parsed: unknown[] = [];
    const freed: unknown[] = [];
    const real = createPackHost({ csharp: () => ({}) });
    const host = {
      ...real,
      parseWithGrammar: (id: string, _g: () => unknown, code: string, file?: string) => { const t = csharpHandler.parse(code, file ?? ''); parsed.push(t); return t; },
      releaseTree: (t: unknown) => { freed.push(t); },
    };
    const spec = (require(path.join(PACK, 'dist', 'index.js')) as LanguagePack).create(host as never)[0];
    const code = 'using System;\nusing Shop.Util;\nnamespace Shop { class A { void F() { Helper(); this.G(); new B(); } void G() {} } }\n';
    const tree = csharpHandler.parse(code, 'A.cs');
    const outline = spec.outline!(tree, 'A.cs', code);
    expect(spec.imports!(tree).map((i) => i.spec)).toEqual(['System', 'Shop.Util']);
    expect(spec.calls!(tree, outline).calls.map((c) => c.callee)).toEqual(['this.Helper', 'this.G', 'B.B']);
    expect([parsed.length, freed.length]).toEqual([0, 0]);
    // the resolver reads each file for its namespaces and types
    const repo = fs.mkdtempSync(path.join(tmp, 'repo-'));
    fs.writeFileSync(path.join(repo, 'A.cs'), 'namespace Shop.Util { class U {} }\n');
    const resolve = spec.resolver!(repo, ['A.cs']);
    expect(parsed).toHaveLength(1);
    expect(freed).toEqual(parsed);
    expect(resolve('B.cs', 'Shop.Util')).toMatchObject({ status: 'internal', target: 'A.cs' });
    expect(resolve('B.cs', 'type U @ Shop.Util')).toMatchObject({ status: 'internal', target: 'A.cs' });
    expect(parsed).toHaveLength(1);   // the files are read once, when the resolver is made
    releaseTree(tree);   // the one who parsed it frees it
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
    expect(r).toMatchObject({ name: '@c4mp/lang-csharp', version: '0.1.0' });
    for (const f of r.files) expect(fs.readFileSync(path.join(a, 'dist', f), 'utf8')).toBe(read('dist', f));
    expect(builder.allPacks()).toContain(PACK);
  });

  it('refuses a pack whose entry needs a module other than path/fs, naming the pack and the file', () => {
    const dir = copy();
    fs.appendFileSync(path.join(dir, 'src', 'stubs.ts'), "\nimport * as fsx from 'fs-extra';\nexport const x = fsx;\n");
    expect(() => builder.buildPack(dir)).toThrow("dist/stubs.js requires 'fs-extra': a pack may require only path, fs");
  });

  it('refuses a grammar whose bytes differ from the manifest, and a package.json that disagrees', () => {
    const dir = copy();
    fs.appendFileSync(path.join(dir, 'grammars', 'csharp.wasm'), 'x');
    expect(() => builder.buildPack(dir)).toThrow(/grammar grammars\/csharp.wasm: sha256 is [0-9a-f]{64}, c4mp-pack.json says 7a6cac48/);
    const dir2 = copy('pack2');
    const pkg = JSON.parse(fs.readFileSync(path.join(dir2, 'package.json'), 'utf8'));
    pkg.version = '9.9.9';
    fs.writeFileSync(path.join(dir2, 'package.json'), JSON.stringify(pkg));
    expect(() => builder.buildPack(dir2)).toThrow('package.json (@c4mp/lang-csharp 9.9.9) and c4mp-pack.json (@c4mp/lang-csharp 0.1.0) must agree');
  });
});

describe('npm pack', () => {
  it('the tarball holds the files the loader needs and nothing else; unpacked it loads', () => {
    const out = execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', tmp], { cwd: PACK, encoding: 'utf8' });
    const [info] = JSON.parse(out) as { filename: string; size: number; unpackedSize: number; files: { path: string }[] }[];
    expect(info.files.map((f) => f.path).sort()).toEqual([
      'LICENSE', 'README.md', 'c4mp-pack.json', 'dist/calls.js', 'dist/imports.js', 'dist/index.js', 'dist/kit.js', 'dist/outline.js',
      'dist/resolve.js', 'dist/stubs.js', 'grammars/LICENSE.tree-sitter-c-sharp', 'grammars/SOURCE.txt', 'grammars/csharp.wasm', 'package.json',
    ]);
    expect(info.size).toBeLessThan(430 * 1024);           // packed: 384105 bytes at 0.1.0 (the 5.9 MB wasm compresses to about a sixteenth)
    expect(info.unpackedSize).toBeLessThan(6600 * 1024);  // unpacked: 6022607 bytes, the wasm is 5949919 of them
    const unpacked = path.join(tmp, 'unpacked');
    fs.mkdirSync(unpacked);
    execFileSync('tar', ['-xzf', path.join(tmp, info.filename), '-C', unpacked]);
    const res = loadPackFromDir(path.join(unpacked, 'package'), [{ entry: 'path:unpacked' }], null);
    if ('problems' in res) throw new Error(res.problems.join('\n'));
    expect(res.descriptors.map((d) => d.id)).toEqual(['csharp']);
  });
});
