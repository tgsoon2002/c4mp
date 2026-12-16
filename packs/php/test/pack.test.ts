import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { createPackHost, PACK_API_VERSION, validatePackManifest, type LanguagePack } from '../../../src/languages/packApi';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { phpHandler } from '../../../src/languages/php';
import { releaseTree } from '../../../src/languages/treesitter';

// LP-8c (b1063): the PHP pack as a package: manifest and contract, the pinned grammar, what the entry may require, the
// trees it frees, the build script and the npm tarball. The behaviour is in parity.test.ts, pack-only.test.ts and
// golden.test.ts.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const read = (...p: string[]): string => fs.readFileSync(path.join(PACK, ...p), 'utf8');
const sha256 = (file: string): string => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const builder = require('../../../scripts/build-pack.js') as { buildPack(dir: string): { name: string; version: string; files: string[] }; allPacks(): string[] };

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-phpkg-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('manifest and contract', () => {
  const manifest = JSON.parse(read('c4mp-pack.json'));

  it('is valid for this c4mp (validatePackManifest), with no unknown key', () => {
    const notes: string[] = [];
    expect(validatePackManifest(manifest, 'c4mp-pack.json', { notes })).toEqual([]);
    expect(notes).toEqual([]);
    expect(manifest.apiVersion).toBe(PACK_API_VERSION);
    expect(manifest).toMatchObject({ name: '@c4mp/lang-php', main: 'dist/index.js', languages: ['php'] });
  });

  it('package.json agrees with the manifest and ships only what the loader needs', () => {
    const pkg = JSON.parse(read('package.json'));
    expect([pkg.name, pkg.version, pkg.main, pkg.license]).toEqual([manifest.name, manifest.version, manifest.main, manifest.license]);
    expect(pkg.files.sort()).toEqual(['LICENSE', 'README.md', 'c4mp-pack.json', 'dist', 'grammars'].sort());
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.devDependencies).toBeUndefined();
  });

  it('the grammar is the built-in php.wasm, byte for byte, with the sha256 the manifest pins', () => {
    const wasm = path.join(PACK, 'grammars', 'php.wasm');
    expect(manifest.grammars).toEqual([{ name: 'php', file: 'grammars/php.wasm', sha256: sha256(wasm) }]);
    expect(sha256(wasm)).toBe(sha256(path.join(PROJECT, 'grammars', 'php.wasm')));
    expect(fs.readFileSync(path.join(PROJECT, 'grammars', 'SHA256SUMS'), 'utf8')).toContain(`${sha256(wasm)}  php.wasm`);
    expect(fs.existsSync(path.join(PACK, 'grammars', 'LICENSE.tree-sitter-php'))).toBe(true);
  });

  it('create(host) returns one spec, `php`, that defineLanguage accepts', () => {
    const pack = require(path.join(PACK, manifest.main)) as LanguagePack;
    expect(pack.apiVersion).toBe(PACK_API_VERSION);
    const specs = pack.create(createPackHost({ php: () => ({}) }));
    expect(specs.map((s) => s.id)).toEqual(['php']);
    expect(specs[0].extensions).toEqual(phpHandler.extensions);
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
    expect(files.sort()).toEqual(['builtins.js', 'calls.js', 'imports.js', 'index.js', 'kit.js', 'outline.js', 'resolve.js', 'stubs.js']);
    const required = new Set<string>();
    for (const f of files) for (const m of read('dist', f).matchAll(/\brequire\((["'])([^"']+)\1\)/g)) required.add(m[2]);
    expect([...required].filter((s) => !s.startsWith('./')).sort()).toEqual(['fs', 'path']);
  });

  it('loads through the loader: the descriptor carries the pack name and version', () => {
    const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
    if ('problems' in res) throw new Error(res.problems.join('\n'));
    expect(res.pack).toMatchObject({ name: '@c4mp/lang-php', version: '0.1.0', languages: ['php'], source: 'path' });
    expect(res.descriptors.map((d) => [d.id, d.pack])).toEqual([['php', '@c4mp/lang-php@0.1.0']]);
  });
});

describe('trees', () => {
  it('the only parse is the resolver\'s own, through host.parseWithGrammar, and each such tree is freed through host.releaseTree', () => {
    const src = fs.readdirSync(path.join(PACK, 'src')).map((f) => read('src', f)).join('\n');
    expect(src.replace(/JSON\.parse\(/g, '')).not.toMatch(/\.parse\(|new Parser|\.delete\(\)/);   // JSON.parse reads composer.json
    expect(src.match(/host\.parseWithGrammar\(/g)).toHaveLength(1);
    expect(src.match(/host\.releaseTree\(/g)).toHaveLength(1);
  });

  it('the resolver frees the tree it parsed; the hooks free nothing (c4mp frees the trees it hands over)', () => {
    const parsed: unknown[] = [];
    const freed: unknown[] = [];
    const real = createPackHost({ php: () => ({}) });
    const host = {
      ...real,
      parseWithGrammar: (id: string, _g: () => unknown, code: string, file?: string) => { const t = phpHandler.parse(code, file ?? ''); parsed.push(t); return t; },
      releaseTree: (t: unknown) => { freed.push(t); },
    };
    const spec = (require(path.join(PACK, 'dist', 'index.js')) as LanguagePack).create(host as never)[0];
    const code = '<?php\nnamespace App;\nuse Lib\\Tool;\nrequire "util.php";\nclass A {\n  function f() { Tool::run(); return $this->g(); }\n  function g() {}\n}\n';
    const tree = phpHandler.parse(code, 'src/A.php');
    const outline = spec.outline!(tree, 'src/A.php', code);
    expect(spec.imports!(tree).map((i) => i.spec)).toEqual(['Lib\\Tool', 'util.php']);
    expect(spec.calls!(tree, outline).calls.map((c) => c.callee)).toEqual(['Tool.run', 'this.g']);
    expect([parsed.length, freed.length]).toEqual([0, 0]);
    // a name no PSR-4 rule maps: the resolver scans the files for it and parses the one candidate to be sure it is a top-level declaration
    const repo = fs.mkdtempSync(path.join(tmp, 'repo-'));
    fs.mkdirSync(path.join(repo, 'lib'));
    fs.writeFileSync(path.join(repo, 'lib', 'a.php'), '<?php\nnamespace Lib;\nfunction helper() {}\nclass Tool {}\n');
    fs.writeFileSync(path.join(repo, 'lib', 'b.php'), '<?php\nnamespace Lib;\nclass Other { function helper() {} }\n');   // `function helper(` here is a method
    const resolve = spec.resolver!(repo, ['lib/a.php', 'lib/b.php']);
    expect(resolve('lib/b.php', 'function Lib\\helper')).toMatchObject({ status: 'internal', target: 'lib/a.php' });
    expect(parsed).toHaveLength(2);   // both files mention `function helper(` in namespace Lib: both are parsed, and only a.php declares it at the top level
    expect(freed).toEqual(parsed);
    expect(resolve('lib/b.php', 'class Lib\\Tool')).toMatchObject({ status: 'internal', target: 'lib/a.php' });
    resolve('lib/b.php', 'function Lib\\helper');
    expect(parsed).toHaveLength(2);   // the declarations of a file are read once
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
    expect(r).toMatchObject({ name: '@c4mp/lang-php', version: '0.1.0' });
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
    fs.appendFileSync(path.join(dir, 'grammars', 'php.wasm'), 'x');
    expect(() => builder.buildPack(dir)).toThrow(/grammar grammars\/php.wasm: sha256 is [0-9a-f]{64}, c4mp-pack.json says bd0880d9/);
    const dir2 = copy('pack2');
    const pkg = JSON.parse(fs.readFileSync(path.join(dir2, 'package.json'), 'utf8'));
    pkg.version = '9.9.9';
    fs.writeFileSync(path.join(dir2, 'package.json'), JSON.stringify(pkg));
    expect(() => builder.buildPack(dir2)).toThrow('package.json (@c4mp/lang-php 9.9.9) and c4mp-pack.json (@c4mp/lang-php 0.1.0) must agree');
  });
});

describe('npm pack', () => {
  it('the tarball holds the files the loader needs and nothing else; unpacked it loads', () => {
    const out = execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', tmp], { cwd: PACK, encoding: 'utf8' });
    const [info] = JSON.parse(out) as { filename: string; size: number; unpackedSize: number; files: { path: string }[] }[];
    expect(info.files.map((f) => f.path).sort()).toEqual([
      'LICENSE', 'README.md', 'c4mp-pack.json', 'dist/builtins.js', 'dist/calls.js', 'dist/imports.js', 'dist/index.js', 'dist/kit.js', 'dist/outline.js',
      'dist/resolve.js', 'dist/stubs.js', 'grammars/LICENSE.tree-sitter-php', 'grammars/SOURCE.txt', 'grammars/php.wasm', 'package.json',
    ]);
    expect(info.size).toBeLessThan(125 * 1024);          // packed: 113284 bytes at 0.1.0 (the 0.8 MB wasm compresses to about an eighth)
    expect(info.unpackedSize).toBeLessThan(980 * 1024);  // unpacked: 890492 bytes, the wasm is 811364 of them
    const unpacked = path.join(tmp, 'unpacked');
    fs.mkdirSync(unpacked);
    execFileSync('tar', ['-xzf', path.join(tmp, info.filename), '-C', unpacked]);
    const res = loadPackFromDir(path.join(unpacked, 'package'), [{ entry: 'path:unpacked' }], null);
    if ('problems' in res) throw new Error(res.problems.join('\n'));
    expect(res.descriptors.map((d) => d.id)).toEqual(['php']);
  });
});
