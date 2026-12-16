import * as fs from 'fs';
import * as path from 'path';
import { checkVersion, findC4mp, MIN_C4MP, RELEASE_URL, BinaryEnv } from '../editors/vscode/src/c4mpBinary';

it('RELEASE_URL is the releases page of the repo in scripts/names.sh, named in one place', () => {
  const read = (rel: string): string => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
  const repo = /^C4MP_RELEASES_REPO=(\S+)$/m.exec(read('scripts/names.sh'))?.[1];
  expect(RELEASE_URL).toBe(`https://github.com/${repo}/releases`);
  for (const f of ['extension.ts', 'side/sideViews.ts']) expect(read(`editors/vscode/src/${f}`)).not.toMatch(/github\.com\/\S*\/releases/);
});

const env = (over: Partial<BinaryEnv>, files: string[]): BinaryEnv => ({
  setting: '',
  platform: 'linux',
  home: '/home/user',
  pathVar: '/usr/bin:/opt/bin',
  exists: (p) => files.includes(p),
  ...over,
});

describe('findC4mp', () => {
  it('linux: PATH first, then ~/.local/bin, then /usr/local/bin', () => {
    expect(findC4mp(env({}, ['/opt/bin/c4mp', '/home/user/.local/bin/c4mp']))).toEqual({ command: '/opt/bin/c4mp', args: [] });
    expect(findC4mp(env({}, ['/home/user/.local/bin/c4mp', '/usr/local/bin/c4mp']))).toEqual({ command: '/home/user/.local/bin/c4mp', args: [] });
    expect(findC4mp(env({}, ['/usr/local/bin/c4mp']))).toEqual({ command: '/usr/local/bin/c4mp', args: [] });
  });
  it('darwin behaves like linux', () => {
    expect(findC4mp(env({ platform: 'darwin' }, ['/home/user/.local/bin/c4mp']))).toEqual({ command: '/home/user/.local/bin/c4mp', args: [] });
  });
  it('win32: c4mp.exe, ; separated PATH, then LOCALAPPDATA Programs c4mp', () => {
    const w = { platform: 'win32' as const, home: 'C:\\Users\\user', pathVar: 'C:\\bin;C:\\tools', localAppData: 'C:\\Users\\user\\AppData\\Local' };
    expect(findC4mp(env(w, ['C:\\tools\\c4mp.exe']))).toEqual({ command: 'C:\\tools\\c4mp.exe', args: [] });
    expect(findC4mp(env(w, ['C:\\Users\\user\\AppData\\Local\\Programs\\c4mp\\c4mp.exe']))).toEqual({
      command: 'C:\\Users\\user\\AppData\\Local\\Programs\\c4mp\\c4mp.exe',
      args: [],
    });
  });
  it('a .js setting runs with node; the setting wins over PATH', () => {
    expect(findC4mp(env({ setting: '/x/cli.js' }, ['/x/cli.js', '/opt/bin/c4mp']))).toEqual({ command: 'node', args: ['/x/cli.js'] });
    expect(findC4mp(env({ setting: '/x/c4mp' }, ['/x/c4mp', '/opt/bin/c4mp']))).toEqual({ command: '/x/c4mp', args: [] });
  });
  it('nothing -> null', () => {
    expect(findC4mp(env({}, []))).toBeNull();
  });
});

describe('checkVersion', () => {
  it('compares', () => {
    expect(checkVersion('0.11.0', '0.11.0')).toEqual({ ok: true, version: '0.11.0' });
    expect(checkVersion('0.10.2', '0.11.0').ok).toBe(false);
    expect(checkVersion('c4mp@0.12.1', '0.12.0')).toEqual({ ok: true, version: '0.12.1' });
    expect(checkVersion('', '0.11.0')).toEqual({ ok: false, version: null });
    expect(checkVersion('0.11.0-rc1', '0.11.0').ok).toBe(false);
  });
});

describe('MIN_C4MP', () => {
  it('is x.y.z, accepts itself, and is not above the extension version', () => {
    expect(MIN_C4MP).toMatch(/^\d+\.\d+\.\d+$/);
    expect(checkVersion(MIN_C4MP, MIN_C4MP).ok).toBe(true);
    const ext = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'editors', 'vscode', 'package.json'), 'utf8'));
    expect(checkVersion(ext.version, MIN_C4MP).ok).toBe(true);
  });
});
