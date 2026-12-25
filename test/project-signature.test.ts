import * as os from 'os';
import * as path from 'path';
import { dataDirVerdict, DataDirIo, isSystemFolder, unsafeRepoReason, userDirCandidates } from '../src/util/projectSignature';
import { userDir } from '../src/util/userFiles';

/** A fake fs: every entry is a path; entries ending in "/" are folders, others are files. */
function fakeIo(entries: string[]): DataDirIo {
  const dirs = new Set<string>();
  const all = new Set<string>();
  for (const e of entries) {
    const p = e.replace(/\/$/, '');
    all.add(p);
    if (e.endsWith('/')) dirs.add(p);
    for (let d = path.dirname(p); d !== '/' && d !== '.'; d = path.dirname(d)) {
      all.add(d);
      dirs.add(d);
    }
  }
  return {
    exists: (p) => all.has(p),
    isDir: (p) => dirs.has(p),
    listDirs: (p) => [...dirs].filter((d) => path.dirname(d) === p).map((d) => path.basename(d)),
  };
}

const HOME = '/h';
const USER = [path.join(HOME, '.c4mp'), path.join(HOME, '.c4pm')];
const verdict = (dataDir: string, entries: string[], userDirs: string[] = USER) => dataDirVerdict(dataDir, fakeIo(entries), userDirs);

describe('dataDirVerdict', () => {
  it('the real shape of a stray user folder is refused (user files, then without them, no .git)', () => {
    const stray = ['/h/.c4pm/me.json', '/h/.c4pm/serve-keys.json', '/h/.c4pm/config.json', '/h/.c4pm/.gitignore', '/h/.c4pm/projects/'];
    expect(verdict('/h/.c4pm', stray, [])).toEqual({ ok: false, reason: 'user-files' });
    expect(verdict('/h/.c4pm', stray)).toEqual({ ok: false, reason: 'user-folder' });
    expect(verdict('/w/.c4mp', ['/w/.c4mp/config.json', '/w/.c4mp/.gitignore', '/w/.c4mp/projects/'])).toEqual({ ok: false, reason: 'stray' });
    expect(verdict('/w/.c4mp', ['/w/.c4mp/config.json'])).toEqual({ ok: false, reason: 'stray' });
  });
  it.each(['me.json', 'serve-keys.json', 'settings.json', 'packs/'])('holding %s means not a project', (name) => {
    expect(verdict('/w/.c4mp', [`/w/.c4mp/${name}`, '/w/.c4mp/projects/x/'])).toEqual({ ok: false, reason: 'user-files' });
  });
  it('a user folder set by env is refused by path, even when empty', () => {
    expect(verdict('/tmp/u', ['/tmp/u/'], ['/tmp/u'])).toEqual({ ok: false, reason: 'user-folder' });
  });
  it('the same stray shape inside a git repo is accepted (clone committed before the first plan)', () => {
    expect(verdict('/w/.c4mp', ['/w/.git/', '/w/.c4mp/config.json', '/w/.c4mp/.gitignore', '/w/.c4mp/projects/'])).toEqual({ ok: true });
  });
  it('real shapes are accepted: this repo, a fresh init, an empty .c4mp, the sim fixtures, legacy .c4pm', () => {
    expect(verdict('/r/.c4mp', ['/r/.c4mp/config.json', '/r/.c4mp/projects/c4mp/plan/', '/r/.c4mp/projects/c4mp/data/'])).toEqual({ ok: true });
    expect(verdict('/r/.c4mp', ['/r/.c4mp/config.json', '/r/.c4mp/.gitignore', '/r/.c4mp/projects/abc/data/', '/r/.c4mp/projects/abc/history/', '/r/.c4mp/projects/abc/plan/'])).toEqual({ ok: true });
    expect(verdict('/r/.c4mp', ['/r/.c4mp/'])).toEqual({ ok: true });
    expect(verdict('/r/test/fixtures/sim-shop/.c4mp', ['/r/test/fixtures/sim-shop/.c4mp/projects/shop/'])).toEqual({ ok: true });
    expect(verdict('/r/test/fixtures/sim-demo-shop/.c4pm', ['/r/test/fixtures/sim-demo-shop/.c4pm/projects/demo/'])).toEqual({ ok: true });
  });
});

describe('userDirCandidates', () => {
  it('lists env overrides (resolved), then both home names; skips off and empty', () => {
    expect(userDirCandidates({ C4MP_USER_DIR: '/a/../b', C4PM_USER_DIR: 'off' }, HOME)).toEqual(['/b', '/h/.c4mp', '/h/.c4pm']);
    expect(userDirCandidates({ C4PM_USER_DIR: '', C4MP_USER_DIR: undefined }, HOME)).toEqual(['/h/.c4mp', '/h/.c4pm']);
  });
  it('always contains what userDir() resolves', () => {
    const home = os.tmpdir();
    const envs: Record<string, string | undefined>[] = [{}, { C4MP_USER_DIR: '/x/y' }, { C4PM_USER_DIR: '/x/z' }, { C4MP_USER_DIR: '/x/y', C4PM_USER_DIR: '/q' }, { C4MP_USER_DIR: 'off' }];
    for (const env of envs) {
      const real = userDir(env as NodeJS.ProcessEnv, home);
      if (real !== null) expect(userDirCandidates(env, home)).toContain(real);
    }
  });
});

describe('unsafeRepoReason / isSystemFolder', () => {
  it('refuses home, the root and system folders; accepts projects', () => {
    expect(unsafeRepoReason('/h', '/h')).toBe('the home folder');
    expect(unsafeRepoReason('/h/', '/h')).toBe('the home folder');
    expect(unsafeRepoReason('/', '/h')).toBe('the file system root');
    expect(unsafeRepoReason('/h/Library', '/h')).toBe('a system folder (Library)');
    expect(unsafeRepoReason('/h/dev/x', '/h')).toBeNull();
    expect(unsafeRepoReason('/hx', '/h')).toBeNull();
  });
  it('isSystemFolder: Library and inside it, not other folders', () => {
    expect(isSystemFolder('/h/Library', '/h')).toBe(true);
    expect(isSystemFolder('/h/Library/Caches/x', '/h')).toBe(true);
    expect(isSystemFolder('/h/Applications', '/h')).toBe(true);
    expect(isSystemFolder('/h/dev/Library', '/h')).toBe(false);
    expect(isSystemFolder('/h', '/h')).toBe(false);
    expect(isSystemFolder('/other/Library', '/h')).toBe(false);
  });
});
