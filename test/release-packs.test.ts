import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

// LP-10 (b1067): scripts/release-packs.js on copies of two small packs (go, python) in a temporary packs folder: the
// real packs' dist/ is built by jest's global setup only, so tests never build inside Project/packs.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const rp = require('../scripts/release-packs.js');

const PROJECT = path.join(__dirname, '..');
const SCRIPT = path.join(PROJECT, 'scripts', 'release-packs.js');

const copyPack = (id: string, root: string): string => {
  const dest = path.join(root, id);
  for (const item of ['package.json', 'c4mp-pack.json', 'LICENSE', 'README.md', 'src', 'grammars']) {
    fs.cpSync(path.join(PROJECT, 'packs', id, item), path.join(dest, item), { recursive: true });
  }
  return dest;
};

describe('release-packs.js', () => {
  let tmp: string;
  let packsRoot: string;
  const tested: string[] = [];
  const base = () => ({ packsRoot, offline: true, runTests: (p: { id: string }) => { tested.push(p.id); } });

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-release-packs-test-'));
    packsRoot = path.join(tmp, 'packs');
    copyPack('go', packsRoot);
    copyPack('python', packsRoot);
    tested.length = 0;
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('writes integrity as npm does (sha512 base64) and the sha1 shasum', () => {
    expect(rp.integrityOf(Buffer.from('abc'))).toEqual({
      integrity: 'sha512-3a81oZNherrMQXNJriBBMRLm+k6JqX6iCp7u5ktV05ohkpkqJ0/BqDa6PCOj/uu9RU1EI2Q86A4qmslPpUyknw==',
      shasum: 'a9993e364706816aba3e25717850c26c9cd0d89d',
    });
  });

  it('finds every pack folder with a package.json (no fixed list) and --only picks by folder or package name', () => {
    fs.mkdirSync(path.join(packsRoot, 'not-a-pack'));
    expect(rp.discoverPacks(packsRoot).map((p: { id: string }) => p.id)).toEqual(['go', 'python']);
    const packs = rp.discoverPacks(packsRoot);
    expect(rp.selectPacks(packs, ['@c4mp/lang-python']).map((p: { id: string }) => p.id)).toEqual(['python']);
    expect(() => rp.selectPacks(packs, ['cobol'])).toThrow('--only cobol: no such pack (packs: go, python)');
  });

  it('dry run: tests, builds and packs each pack, sizes and integrity equal npm\'s own report, writes nothing', () => {
    const out = path.join(tmp, 'out');
    const r = rp.releasePacks({ ...base(), outDir: out });
    expect(r.dryRun).toBe(true);
    expect(tested).toEqual(['go', 'python']);
    expect(fs.existsSync(out)).toBe(false);
    expect(r.entries.map((e: { name: string }) => e.name)).toEqual(['@c4mp/lang-go', '@c4mp/lang-python']);
    for (const e of r.entries) {
      // npm's own numbers for the same (deterministic) tarball, computed independently of the script.
      const npm = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: path.join(packsRoot, e.pack), encoding: 'utf8' });
      const [report] = JSON.parse(npm.stdout.slice(npm.stdout.indexOf('[')));
      expect(e.integrity).toBe(report.integrity);
      expect(e.shasum).toBe(report.shasum);
      expect(e.packedSize).toBe(report.size);
      expect(e.unpackedSize).toBe(report.unpackedSize);
      expect(e.fileCount).toBe(report.entryCount);
      expect(e.tarball).toBe(report.filename);
      const manifest = JSON.parse(fs.readFileSync(path.join(packsRoot, e.pack, 'c4mp-pack.json'), 'utf8'));
      expect(e.grammars.map((g: { sha256: string }) => g.sha256)).toEqual(manifest.grammars.map((g: { sha256: string }) => g.sha256));
      expect(e.tests).toBe('passed');
    }
  });

  it('--yes writes the tarballs and the release manifest, prints publish commands; a second run refuses the same version', () => {
    const out = path.join(tmp, 'out');
    const r = rp.releasePacks({ ...base(), outDir: out, only: ['go'], yes: true });
    const tgz = path.join(out, 'c4mp-lang-go-0.1.1.tgz');
    expect(fs.existsSync(tgz)).toBe(true);
    const manifest = rp.readReleaseManifest(out);
    expect(manifest.releases).toHaveLength(1);
    const entry = manifest.releases[0];
    expect(entry).toMatchObject({ name: '@c4mp/lang-go', version: '0.1.1', pack: 'go', tarball: 'c4mp-lang-go-0.1.1.tgz', tests: 'passed' });
    const t = rp.describeTarball(tgz);
    expect(entry.integrity).toBe(t.integrity);
    expect(entry.packedSize).toBe(fs.statSync(tgz).size);
    expect(entry.unpackedSize).toBe(t.files.reduce((s: number, f: { size: number }) => s + f.size, 0));
    expect(r.commands).toEqual([`npm publish ${tgz} --access public`]);

    tested.length = 0;
    expect(() => rp.releasePacks({ ...base(), outDir: out, yes: true }))
      .toThrow(/refused, nothing was packed:\n {2}pack go: @c4mp\/lang-go@0\.1\.1 was already released/);
    expect(tested).toEqual([]);
    expect(rp.readReleaseManifest(out).releases).toHaveLength(1);

    // After a version bump the pack goes again, and the manifest keeps the history.
    for (const file of ['package.json', 'c4mp-pack.json']) {
      const p = path.join(packsRoot, 'go', file);
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('"version": "0.1.1"', '"version": "0.1.2"'));
    }
    rp.releasePacks({ ...base(), outDir: out, only: ['go'], yes: true });
    expect(rp.readReleaseManifest(out).releases.map((e: { version: string }) => e.version)).toEqual(['0.1.1', '0.1.2']);
  });

  it('refuses a version the registry already has, before any test or tarball', () => {
    const asked: string[] = [];
    const checkRegistry = (name: string, version: string) => { asked.push(`${name}@${version}`); return name === '@c4mp/lang-python'; };
    expect(() => rp.releasePacks({ ...base(), offline: false, checkRegistry, outDir: path.join(tmp, 'out') }))
      .toThrow('pack python: @c4mp/lang-python@0.1.0 is already on the npm registry');
    expect(asked).toEqual(['@c4mp/lang-go@0.1.1', '@c4mp/lang-python@0.1.0']);
    expect(tested).toEqual([]);
  });

  it('refuses a grammar whose sha256 differs from c4mp-pack.json, and a pack whose files disagree on the version', () => {
    fs.appendFileSync(path.join(packsRoot, 'go', 'grammars', 'go.wasm'), Buffer.from([0]));
    const pkg = path.join(packsRoot, 'python', 'package.json');
    fs.writeFileSync(pkg, fs.readFileSync(pkg, 'utf8').replace('"version": "0.1.0"', '"version": "0.2.0"'));
    let message = '';
    try { rp.releasePacks({ ...base(), outDir: path.join(tmp, 'out') }); } catch (err) { message = (err as Error).message; }
    expect(message).toMatch(/pack go: grammar grammars\/go\.wasm: sha256 is [0-9a-f]{64}, c4mp-pack\.json says f76c2684/);
    expect(message).toContain('pack python: package.json (@c4mp/lang-python 0.2.0) and c4mp-pack.json (@c4mp/lang-python 0.1.0) disagree');
    expect(tested).toEqual([]);
  });

  it('refuses a tarball without the grammar licence notice, and never overwrites a tarball in the release folder', () => {
    fs.rmSync(path.join(packsRoot, 'go', 'grammars', 'LICENSE.tree-sitter-go'));
    expect(() => rp.releasePacks({ ...base(), only: ['go'], outDir: path.join(tmp, 'out') }))
      .toThrow('pack go: c4mp-lang-go-0.1.1.tgz: no grammars/LICENSE.* (the grammar\'s licence notice)');

    const out = path.join(tmp, 'out2');
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'c4mp-lang-python-0.1.0.tgz'), 'old');
    expect(() => rp.releasePacks({ ...base(), only: ['python'], outDir: out, yes: true })).toThrow(/c4mp-lang-python-0\.1\.0\.tgz exists; a released tarball is never overwritten/);
    expect(fs.readFileSync(path.join(out, 'c4mp-lang-python-0.1.0.tgz'), 'utf8')).toBe('old');
    expect(fs.existsSync(path.join(out, rp.MANIFEST_FILE))).toBe(false);
  });

  it('b1325: packs and releases from a folder whose path holds "#" (npm reads it as a URL fragment); the publish command still works', () => {
    const hashRoot = path.join(tmp, 'a#b');
    const hashPacks = path.join(hashRoot, 'packs');
    copyPack('go', hashPacks);
    const out = path.join(hashRoot, 'out');
    const r = rp.releasePacks({ packsRoot: hashPacks, offline: true, runTests: () => undefined, outDir: out, only: ['go'], yes: true });
    expect(r.entries[0].tarball).toBe('c4mp-lang-go-0.1.1.tgz');
    expect(fs.existsSync(path.join(out, 'c4mp-lang-go-0.1.1.tgz'))).toBe(true);
    expect(r.commands[0]).toContain('/a%23b/out/c4mp-lang-go-0.1.1.tgz');
    const cmd = r.commands[0].replace(/^npm publish /, '').replace(/ --access public$/, '').replace(/^"|"$/g, '');
    expect(fileURLToPath(cmd)).toBe(path.join(out, 'c4mp-lang-go-0.1.1.tgz'));
    // a path without '#' keeps the plain form
    expect(rp.publishCommand('/tmp/x/packs', { tarball: 'a-1.0.0.tgz' })).toBe('npm publish /tmp/x/packs/a-1.0.0.tgz --access public');
  });

  it('CLI: --skip-tests is refused with --yes, unknown options and --only without a value are errors', () => {
    const run = (args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, C4MP_RELEASE_DIR: tmp } });
    const skip = run(['--only', 'go', '--skip-tests', '--yes', '--offline']);
    expect(skip.status).toBe(1);
    expect(skip.stderr).toContain('--skip-tests is for dry runs only');
    expect(fs.existsSync(path.join(tmp, 'packs', rp.MANIFEST_FILE))).toBe(false);
    expect(run(['--publish']).stderr).toContain('unknown option --publish');
    expect(run(['--only']).stderr).toContain('--only needs a value');
    expect(rp.parseArgs(['--only', 'go,python', '--only', 'rust', '--yes'])).toEqual({ only: ['go', 'python', 'rust'], yes: true });
  });
});
