import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';

const script = path.join(__dirname, '../scripts/third-party-notices.js');
const PROJECT = path.join(__dirname, '..');
const GRAMMARS = path.join(PROJECT, 'grammars');
const LICENSES = path.join(GRAMMARS, 'licenses');
const RULE = '-'.repeat(72);

const run = (args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

/** The `.wasm` files a grammars folder's SHA256SUMS lists. */
const listedWasm = (dir: string): string[] =>
  fs.readFileSync(path.join(dir, 'SHA256SUMS'), 'utf8').split('\n')
    .map((line) => /^[0-9a-f]{64} {2}(\S+\.wasm)$/.exec(line.trim())?.[1])
    .filter((name): name is string => Boolean(name))
    .sort();

/** package@version per wasm file, from SOURCE.txt. */
const sourceOf = (dir: string): Map<string, string> => new Map(
  fs.readFileSync(path.join(dir, 'SOURCE.txt'), 'utf8').split('\n')
    .filter((line) => line.trim() !== '' && !line.startsWith('#'))
    .map((line) => line.trim().split(/\s+/).slice(0, 2) as [string, string]),
);

/** The wasm files named in the `Built into:` lines of a notices text. */
const builtInto = (text: string): string[] => text.split('\n')
  .filter((line) => line.startsWith('Built into: '))
  .flatMap((line) => [...line.matchAll(/grammars\/(\S+?\.wasm)/g)].map((m) => m[1]))
  .sort();

/** The block heads (`name version (licence)`) after the `WebAssembly grammars` heading. */
const grammarHeads = (text: string): string[] => text.slice(text.indexOf('WebAssembly grammars')).split('\n')
  .filter((l, i, all) => all[i - 1] === RULE && all[i + 1] === RULE);

describe('third-party-notices.js', () => {
  let root: string;
  let modules: string;

  const pkg = (rel: string, json: object, files: Record<string, string> = {}): void => {
    const dir = path.join(modules, rel);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(json));
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  };

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-notices-'));
    modules = path.join(root, 'node_modules');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'c4mp', version: '7.7.7' }));
    pkg('a-pkg', { name: 'a-pkg', version: '1.0.0', license: 'MIT' }, { LICENSE: 'MIT text of a-pkg' });
    pkg('@scope/b', { name: '@scope/b', version: '2.0.0', license: 'Apache-2.0' },
      { 'LICENSE.txt': 'Apache text of b', NOTICE: 'Notice text of b' });
    pkg('a-pkg/node_modules/c', { name: 'c', version: '0.1.0', license: 'ISC' });
    pkg('d', { name: 'd', version: '3.0.0' });
    fs.mkdirSync(path.join(modules, '.bin'));
    fs.writeFileSync(path.join(modules, '.bin', 'package.json'), JSON.stringify({ name: 'bin-ghost', version: '1.0.0' }));
    fs.mkdirSync(path.join(modules, 'no-manifest'));
  });

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('prints one block per package, sorted, with licence and notice texts', () => {
    const out = execFileSync(process.execPath, [script, modules], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    expect(out.startsWith('c4mp third-party notices\n========================\nc4mp 7.7.7 includes these packages.')).toBe(true);
    const heads = out.split('\n').filter((l) => /^\S+ \S+ \(.*\)$/.test(l));
    expect(heads).toEqual([
      '@scope/b 2.0.0 (Apache-2.0)',
      'a-pkg 1.0.0 (MIT)',
      'c 0.1.0 (ISC)',
      'd 3.0.0 (license: UNKNOWN)',
    ]);
    expect(out).toContain('MIT text of a-pkg');
    expect(out).toContain('Apache text of b');
    expect(out).toContain('--- NOTICE (NOTICE) ---\nNotice text of b');
    expect(out).toContain('c 0.1.0 (ISC)\n' + '-'.repeat(72) + '\n(no licence file in the package; package.json license: ISC)');
    expect(out).toContain('(no licence file in the package; package.json license: UNKNOWN)');
    expect(out).not.toContain('bin-ghost');
    expect(out).not.toContain('no-manifest');
  });

  it('warns on stderr for a package with no licence, and still exits 0', () => {
    const r = spawnSync(process.execPath, [script, modules], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('WARNING: d@3.0.0 has no license field and no licence file');
    expect(r.stderr).not.toContain('a-pkg');
  });

  it('--bun-section prints only the Bun runtime section', () => {
    const out = execFileSync(process.execPath, [script, '--bun-section', '9.9.9'], { encoding: 'utf8' });
    expect(out).toContain('Bun runtime 9.9.9 (MIT)');
    expect(out).toContain('https://bun.sh/docs/project/licensing');
    expect(out).not.toContain('c4mp third-party notices');
  });

  it('--grammars adds the licences of exactly the grammars the folder lists, grouped by package, with patches', () => {
    const g = path.join(root, 'grammars');
    const lic = path.join(root, 'lic');
    fs.mkdirSync(g);
    const sum = (f: string) => `${'0'.repeat(64)}  ${f}`;
    fs.writeFileSync(path.join(g, 'SHA256SUMS'), [sum('SOURCE.txt'), sum('x.wasm'), sum('y.wasm'), sum('z.wasm')].join('\n') + '\n');
    fs.writeFileSync(path.join(g, 'SOURCE.txt'), [
      '# patched: z.wasm: src/scanner.c fixed',
      'x.wasm  tree-sitter-x@1.0.0  x  abi=14  bytes=1  shipped=none',
      'y.wasm  tree-sitter-x@1.0.0  y  abi=14  bytes=1  shipped=none',
      'z.wasm  tree-sitter-z@2.0.0  .  abi=14  bytes=1  shipped=none',
      'unshipped.wasm  tree-sitter-u@3.0.0  .  abi=14  bytes=1  shipped=none',
    ].join('\n') + '\n');
    const licence = (spec: string, license: string, text: string) => {
      const at = spec.lastIndexOf('@');
      fs.mkdirSync(path.join(lic, spec), { recursive: true });
      fs.writeFileSync(path.join(lic, spec, 'package.json'), JSON.stringify({ name: spec.slice(0, at), version: spec.slice(at + 1), license }));
      fs.writeFileSync(path.join(lic, spec, 'LICENSE'), text);
    };
    licence('tree-sitter-x@1.0.0', 'MIT', 'MIT text of x');
    licence('tree-sitter-z@2.0.0', 'Apache-2.0', 'Apache text of z');

    const r = run([modules, '--grammars', g, '--grammar-licenses', lic]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('a-pkg 1.0.0 (MIT)');
    expect(grammarHeads(r.stdout)).toEqual(['tree-sitter-x 1.0.0 (MIT)', 'tree-sitter-z 2.0.0 (Apache-2.0)']);
    expect(r.stdout).toContain('Built into: grammars/x.wasm, grammars/y.wasm (');
    expect(r.stdout).toContain('MIT text of x');
    expect(r.stdout).toContain('Modified: z.wasm: src/scanner.c fixed\n\nApache text of z');
    expect(r.stdout).not.toContain('tree-sitter-u');

    // A shipped grammar without its licences folder stops the run.
    fs.writeFileSync(path.join(g, 'SHA256SUMS'), [sum('x.wasm'), sum('unshipped.wasm')].join('\n') + '\n');
    const missing = run([modules, '--grammars', g, '--grammar-licenses', lic]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('no licences of tree-sitter-u@3.0.0');

    // A shipped grammar SOURCE.txt does not name stops the run.
    fs.writeFileSync(path.join(g, 'SHA256SUMS'), [sum('x.wasm'), sum('w.wasm')].join('\n') + '\n');
    const unknown = run([modules, '--grammars', g, '--grammar-licenses', lic]);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('w.wasm is in');
  });

  it('rejects unknown options', () => {
    expect(run([modules, '--grammar']).status).toBe(2);
    expect(run([modules, '--grammar-licenses', 'x']).status).toBe(2);
  });
});

// b1073: the grammars are built from npm-packed packages (b800), not installed, so their licences live in
// grammars/licenses (scripts/build-grammars.sh) and every channel's notices list exactly the grammars it ships.
describe('grammar licences in the notices of each channel', () => {
  it('grammars/licenses holds, for every package SOURCE.txt names, its package.json licence and licence text', () => {
    const specs = new Set(sourceOf(GRAMMARS).values());
    expect(fs.readdirSync(LICENSES).sort()).toEqual([...specs].sort());
    for (const spec of specs) {
      const at = spec.lastIndexOf('@');
      const pkg = JSON.parse(fs.readFileSync(path.join(LICENSES, spec, 'package.json'), 'utf8'));
      expect({ spec, name: pkg.name, version: pkg.version }).toEqual({ spec, name: spec.slice(0, at), version: spec.slice(at + 1) });
      expect({ spec, license: pkg.license }).toEqual({ spec, license: expect.stringMatching(/\S/) });
      expect({ spec, text: fs.readFileSync(path.join(LICENSES, spec, 'LICENSE'), 'utf8') }).toEqual({ spec, text: expect.stringContaining('Permission') });
    }
  });

  it('npm: the committed THIRD-PARTY-NOTICES.txt is what --npm writes, and has an entry for every file in grammars/SHA256SUMS', () => {
    const committed = fs.readFileSync(path.join(PROJECT, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
    const r = run(['--npm', PROJECT]);
    expect(r.status).toBe(0);
    expect(committed).toBe(r.stdout); // stale: run scripts/build-grammars.sh --licenses-only
    expect(listedWasm(GRAMMARS)).toHaveLength(9);
    expect(builtInto(committed)).toEqual(listedWasm(GRAMMARS));
    const src = sourceOf(GRAMMARS);
    const heads = [...new Set(listedWasm(GRAMMARS).map((f) => src.get(f) as string))].sort()
      .map((spec) => {
        const pkg = JSON.parse(fs.readFileSync(path.join(LICENSES, spec, 'package.json'), 'utf8'));
        return `${pkg.name} ${pkg.version} (${pkg.license})`;
      });
    expect(grammarHeads(committed)).toEqual(heads);
    for (const spec of new Set(src.values())) {
      expect(committed).toContain(fs.readFileSync(path.join(LICENSES, spec, 'LICENSE'), 'utf8').trimEnd());
    }
    const wts = JSON.parse(fs.readFileSync(path.join(PROJECT, 'node_modules', 'web-tree-sitter', 'package.json'), 'utf8'));
    expect(committed).toContain(`${RULE}\nweb-tree-sitter ${wts.version} (MIT)\n${RULE}`);
    expect(committed).toContain('Modified: swift.wasm: ');
    const pkgJson = JSON.parse(fs.readFileSync(path.join(PROJECT, 'package.json'), 'utf8'));
    expect(pkgJson.files).toEqual(expect.arrayContaining(['grammars', 'THIRD-PARTY-NOTICES.txt']));
  });

  it('zip and binaries: carried-grammars.sh stages every carried grammar, and the check wants a licence for each', () => {
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-notices-carried-'));
    const bash = (body: string) => spawnSync('bash', ['-c',
      `set -euo pipefail\ndie() { echo "ERROR: $*" >&2; exit 1; }\n. "$1/scripts/carried-grammars.sh"\n${body}`, '_', PROJECT, stage], { encoding: 'utf8' });
    try {
      fs.mkdirSync(path.join(stage, 'node_modules'));
      const staged = bash('c4mp_stage_grammars "$1" "$2/grammars"; echo "$C4MP_GRAMMARS"');
      expect(staged.stderr).toBe('');
      const g = path.join(stage, 'grammars');
      const carried = staged.stdout.trim().split(' ').map((name) => `${name}.wasm`).sort();
      expect(listedWasm(g)).toEqual(carried);
      expect(fs.readdirSync(g).sort()).toEqual([...carried, 'SHA256SUMS', 'SOURCE.txt'].sort());
      const r = run([path.join(stage, 'node_modules'), '--grammars', g, '--grammar-licenses', LICENSES]);
      expect(r.status).toBe(0);
      expect(builtInto(r.stdout)).toEqual(carried);
      const notices = path.join(stage, 'notices.txt');
      fs.writeFileSync(notices, r.stdout);
      expect(bash('c4mp_check_grammar_notices "$2/notices.txt"').status).toBe(0);
      fs.writeFileSync(notices, r.stdout.replace('grammars/swift.wasm', ''));
      const lacking = bash('c4mp_check_grammar_notices "$2/notices.txt"');
      expect(lacking.status).toBe(1);
      expect(lacking.stderr).toContain('no licence entry for swift.wasm');
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  });

  it('a grammars folder that lists only typescript and tsx gives only tree-sitter-typescript', () => {
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-notices-stage-'));
    try {
      const g = path.join(stage, 'grammars');
      fs.mkdirSync(g);
      fs.copyFileSync(path.join(GRAMMARS, 'SOURCE.txt'), path.join(g, 'SOURCE.txt'));
      fs.writeFileSync(path.join(g, 'SHA256SUMS'), fs.readFileSync(path.join(GRAMMARS, 'SHA256SUMS'), 'utf8').split('\n')
        .filter((line) => /  (SOURCE\.txt|typescript\.wasm|tsx\.wasm)$/.test(line)).join('\n') + '\n');
      fs.mkdirSync(path.join(stage, 'node_modules'));
      const r = run([path.join(stage, 'node_modules'), '--grammars', g, '--grammar-licenses', LICENSES]);
      expect(r.status).toBe(0);
      expect(builtInto(r.stdout)).toEqual(listedWasm(g));
      expect(builtInto(r.stdout)).toEqual(['tsx.wasm', 'typescript.wasm']);
      expect(grammarHeads(r.stdout)).toEqual(['tree-sitter-typescript 0.21.2 (MIT)']);
      expect(r.stdout).toContain(fs.readFileSync(path.join(LICENSES, 'tree-sitter-typescript@0.21.2', 'LICENSE'), 'utf8').trimEnd());
      expect(r.stdout).not.toContain('Modified:');
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  });

  it('build-portable.sh writes the zip notices with the staged grammars and grammars/licenses; the binaries take them', () => {
    const portable = fs.readFileSync(path.join(PROJECT, 'scripts', 'build-portable.sh'), 'utf8');
    expect(portable).toContain('--grammars "$STAGING_DIR/grammars"');
    expect(portable).toContain('--grammar-licenses "$PROJECT_DIR/grammars/licenses"');
    const release = fs.readFileSync(path.join(PROJECT, 'scripts', 'make-release.sh'), 'utf8');
    expect(release).toContain('unzip -p "$OUT/$NAME" THIRD-PARTY-NOTICES.txt');
  });
});
