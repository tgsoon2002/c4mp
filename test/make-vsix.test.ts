import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';

// E13 (b824): scripts/make-vsix.sh writes <Release>/<version>/c4mp-vscode-<version>.vsix (a hand-made zip).

const project = path.join(__dirname, '..');
const script = path.join(project, 'scripts/make-vsix.sh');
const ext = path.join(project, 'editors/vscode');
const have = (tool: string): boolean => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0;
const hasZip = have('zip') && have('unzip');
if (!hasZip) console.warn('make-vsix.test: zip or unzip is missing, tests skipped');
const d = hasZip ? describe : describe.skip;

describe('make-release.sh and the vsix', () => {
  const text = fs.readFileSync(path.join(project, 'scripts/make-release.sh'), 'utf8');

  it('stray() accepts the vsix name, the header lists it, and the pre-check refuses an existing one', () => {
    expect(text).toMatch(/stray\(\) \{[\s\S]*c4mp_vsix_name "\$VERSION"[\s\S]*\n\}/);
    expect(text).toContain('c4mp-vscode-<version>.vsix');
    expect(text).toMatch(/\[ ! -e "\$OUT\/\$\(c4mp_vsix_name "\$VERSION"\)" \] \|\| die/);
  });

  it('runs make-vsix.sh as step 2c, after the Rosetta test and before the notices and the checksums', () => {
    const at = (s: string): number => text.indexOf(s);
    expect(at('# 2b.')).toBeGreaterThan(0);
    expect(at('# 2c.')).toBeGreaterThan(at('# 2b.'));
    expect(at('"$SCRIPT_DIR/make-vsix.sh"')).toBeGreaterThan(at('# 2c.'));
    expect(at('# 3. Notices')).toBeGreaterThan(at('"$SCRIPT_DIR/make-vsix.sh"'));
    expect(at('sha256sums.sh" "$OUT"')).toBeGreaterThan(at('# 2c.'));
    expect(text).toContain('C4MP_RELEASE_DIR="$REL" "$SCRIPT_DIR/make-vsix.sh"');
  });

  it('names.sh builds the vsix name', () => {
    const r = spawnSync('sh', ['-c', `. "${path.join(project, 'scripts/names.sh')}"; c4mp_vsix_name 1.2.3`], { encoding: 'utf8' });
    expect(r.stdout).toBe('c4mp-vscode-1.2.3.vsix');
  });
});

d('make-vsix.sh', () => {
  let rel: string;
  let vsix: string;
  let list: string[];
  let version: string;
  let extVersion: string;
  let first: { status: number | null; stderr: string };
  const unzipText = (name: string): string => spawnSync('unzip', ['-p', vsix, name], { encoding: 'utf8' }).stdout;

  beforeAll(() => {
    version = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf8')).version;
    rel = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-vsix-'));
    const build = spawnSync('npm', ['run', 'build'], { cwd: ext, encoding: 'utf8' });
    expect(build.status).toBe(0);
    first = spawnSync('bash', [script], { env: { ...process.env, C4MP_RELEASE_DIR: rel }, encoding: 'utf8' });
    extVersion = JSON.parse(fs.readFileSync(path.join(ext, 'package.json'), 'utf8')).version;
    vsix = path.join(rel, version, `c4mp-vscode-${extVersion}.vsix`);
    list = fs.existsSync(vsix) ? spawnSync('unzip', ['-Z1', vsix], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean) : [];
  }, 180000);

  afterAll(() => fs.rmSync(rel, { recursive: true, force: true }));

  it('writes the file with the exact name and exits 0', () => {
    expect(first.status).toBe(0);
    expect(fs.existsSync(vsix)).toBe(true);
    expect(fs.statSync(vsix).size).toBeLessThan(2 * 1024 * 1024);
  });

  it('lists [Content_Types].xml first, then the manifest, package.json, README and LICENSE', () => {
    expect(list[0]).toBe('[Content_Types].xml');
    expect(list[1]).toBe('extension.vsixmanifest');
    for (const f of ['extension/package.json', 'extension/README.md', 'extension/LICENSE']) expect(list).toContain(f);
  });

  it('holds only extension/out, extension/media and the top files; no node_modules, .ts source or .map', () => {
    const top = ['[Content_Types].xml', 'extension.vsixmanifest', 'extension/package.json', 'extension/README.md', 'extension/LICENSE', 'extension/changelog.md'];
    for (const f of list) expect(top.includes(f) || /^extension\/(out|media)\//.test(f)).toBe(true);
    expect(list.some((f) => /node_modules/.test(f))).toBe(false);
    expect(list.some((f) => /\.ts$/.test(f))).toBe(false);
    expect(list.some((f) => /\.map$/.test(f))).toBe(false);
  });

  it('packs the main file, and the compiled lsp client E11 imports', () => {
    const main = JSON.parse(unzipText('extension/package.json')).main as string;
    expect(list).toContain('extension/' + main.replace(/^\.\//, ''));
    expect(list).toContain('extension/out/src/lsp/client.js');
  });

  it('manifest Identity matches package.json and is well-formed XML', () => {
    const pkg = JSON.parse(unzipText('extension/package.json'));
    const m = unzipText('extension.vsixmanifest');
    expect(m).toContain(`Id="${pkg.name}"`);
    expect(m).toContain('Publisher="tgsoon2002"');
    expect(m).toContain(`Version="${pkg.version}"`);
    expect(pkg.version).toBe(extVersion);
    expect(m).not.toMatch(/@@/);
    for (const name of ['[Content_Types].xml', 'extension.vsixmanifest']) {
      const x = unzipText(name);
      // tiny well-formedness check: tags nest and close, no stray angle brackets
      const stack: string[] = [];
      for (const t of x.replace(/<\?[\s\S]*?\?>/g, '').match(/<[^>]+>/g) ?? []) {
        if (t.endsWith('/>')) continue;
        if (t.startsWith('</')) expect(stack.pop()).toBe(t.slice(2, -1).trim());
        else stack.push(t.slice(1).split(/[\s>]/)[0]);
      }
      expect(stack).toEqual([]);
    }
  });

  it('carries the Public flag (without it the Marketplace keeps the extension private) and the links of its page', () => {
    const m = unzipText('extension.vsixmanifest');
    expect(m).toContain('<GalleryFlags>Public</GalleryFlags>');
    expect(m).toContain('Links.GitHub" Value="https://github.com/tgsoon2002/c4mp.git"');
    expect(m).toContain('Links.Support" Value="https://github.com/tgsoon2002/c4mp/issues"');
  });

  it('a second run refuses and leaves the file alone', () => {
    const before = fs.readFileSync(vsix);
    const r = spawnSync('bash', [script], { env: { ...process.env, C4MP_RELEASE_DIR: rel }, encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('already exists (not overwritten)');
    expect(fs.readFileSync(vsix).equals(before)).toBe(true);
  });
});
