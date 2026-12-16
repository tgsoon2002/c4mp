import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { listSourceFiles } from '../src/importer/walk';
import { builtinTypescriptExtensions } from '../src/languages/builtin';

const SOURCE_EXTENSIONS = builtinTypescriptExtensions();
import { scanCore } from '../src/pipeline';
import { DEFAULT_CONFIG } from '../src/config';

const fixtureRoot = path.join(__dirname, 'fixtures', 'sample');
const walkTs = (root: string) => listSourceFiles(root, { extensions: SOURCE_EXTENSIONS });

describe('walk', () => {
  it('lists source files from fixture in correct order', () => {
    const files = walkTs(fixtureRoot);
    expect(files).toEqual([
      'api/src/lib/log.ts',
      'api/src/lib/missing-user.ts',
      'api/src/models/order.ts',
      'api/src/routes/orders.ts',
      'api/src/server.ts',
      'api/src/services/orderService.ts',
      'web/src/App.tsx',
      'web/src/components/Cart.jsx',
    ]);
  });

  it('skips ignored directories and extensions', () => {
    const files = walkTs(fixtureRoot);
    // Should not include node_modules, dist, or .d.ts files
    expect(files).not.toContain('node_modules/ignored/index.js');
    expect(files).not.toContain('dist/bundle.js');
    expect(files).not.toContain('api/src/types.d.ts');
    expect(files).not.toContain('worker/main.py');
  });

  it('throws error for nonexistent path', () => {
    expect(() => {
      walkTs('/nonexistent/path/that/does/not/exist');
    }).toThrow(/Not a directory/);
  });

  it('throws error for non-directory path', () => {
    const filePath = path.join(fixtureRoot, 'package.json');
    expect(() => {
      walkTs(filePath);
    }).toThrow(/Not a directory/);
  });

  it('skips the C4PM export folder at an anchor but not a nested C4PM folder', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-walk-'));
    try {
      fs.mkdirSync(path.join(tmp, '.c4pm'));
      for (const d of ['src', 'C4PM', 'src/C4PM']) fs.mkdirSync(path.join(tmp, d), { recursive: true });
      for (const f of ['src/a.ts', 'C4PM/x.ts', 'src/C4PM/y.ts']) fs.writeFileSync(path.join(tmp, f), 'export {};');
      expect(walkTs(tmp)).toEqual(['src/C4PM/y.ts', 'src/a.ts']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  // b746: an unreadable folder and a symlink were skipped without a word; now one warning line each, same file list.
  const asRoot = process.platform === 'win32' || (process.getuid && process.getuid() === 0);
  (asRoot ? it.skip : it)('reports an unreadable folder and a skipped symlink once each; the file list is unchanged', () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-walk-')));
    const locked = path.join(tmp, 'src', 'locked');
    try {
      for (const d of ['src/locked/deep', 'lib']) fs.mkdirSync(path.join(tmp, d), { recursive: true });
      for (const f of ['src/a.ts', 'src/locked/b.ts', 'src/locked/deep/c.ts', 'lib/d.ts']) fs.writeFileSync(path.join(tmp, f), 'export {};');
      fs.symlinkSync(path.join(tmp, 'lib'), path.join(tmp, 'src', 'linked'));             // folder link: reported
      fs.symlinkSync(path.join(tmp, 'lib', 'd.ts'), path.join(tmp, 'src', 'e.ts'));       // file link: reported
      fs.symlinkSync(path.join(tmp, 'lib'), path.join(tmp, 'src', '.hidden'));            // dot name: skipped anyway, silent
      fs.symlinkSync(path.join(tmp, 'lib', 'd.ts'), path.join(tmp, 'src', 'logo.png'));   // extension not listed: silent
      fs.symlinkSync(path.join(tmp, 'lib'), path.join(tmp, 'src', 'gone'));               // ignore pattern: silent
      const skips: { path: string; kind: string; code?: string }[] = [];
      const before = listSourceFiles(tmp, { extensions: SOURCE_EXTENSIONS, ignore: ['src/gone'] });
      fs.chmodSync(locked, 0o000);
      const files = listSourceFiles(tmp, { extensions: SOURCE_EXTENSIONS, ignore: ['src/gone'], onSkip: (s) => skips.push(s) });
      expect(files).toEqual(['lib/d.ts', 'src/a.ts']);
      expect(before).toEqual(['lib/d.ts', 'src/a.ts', 'src/locked/b.ts', 'src/locked/deep/c.ts']);
      expect(skips.sort((x, y) => x.path.localeCompare(y.path))).toEqual([
        { path: 'src/e.ts', kind: 'symlink' },
        { path: 'src/linked', kind: 'symlink' },
        { path: 'src/locked', kind: 'unreadable-folder', code: 'EACCES' },
      ]);
    } finally {
      fs.chmodSync(locked, 0o755);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  (asRoot ? it.skip : it)('the scan puts them in its warnings: cannot read folder <path>: <code>, skipped symlink <path>', () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-walk-')));
    const locked = path.join(tmp, 'locked');
    try {
      fs.mkdirSync(locked);
      fs.writeFileSync(path.join(tmp, 'a.ts'), 'export const a = 1;');
      fs.writeFileSync(path.join(locked, 'b.ts'), 'export const b = 1;');
      fs.symlinkSync(path.join(tmp, 'a.ts'), path.join(tmp, 'link.ts'));
      fs.chmodSync(locked, 0o000);
      const core = scanCore(tmp, { ...DEFAULT_CONFIG, ignore: [] }, { readGit: false });
      expect(core.warnings).toEqual(expect.arrayContaining(['cannot read folder locked: EACCES', 'skipped symlink link.ts']));
      expect(core.outlines.map((o) => o.file)).toEqual(['a.ts']);
    } finally {
      fs.chmodSync(locked, 0o755);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
