import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { runCli } from './helpers/runCli';
import { tmpDir } from './helpers/tmp';

// Phase 35 A: C4MP names, the data-folder rule, the per-user folder, migrate. Notes are once per process: each test
// loads fresh copies of the modules (jest.isolateModules) and spies on stderr.

type Paths = typeof import('../src/paths');
type Env = typeof import('../src/env');

let tmp: string;
let errs: string[];
let spy: jest.SpyInstance;
const mk = (...p: string[]) => { const d = path.join(tmp, ...p); fs.mkdirSync(d, { recursive: true }); return d; };

const savedNoNotes = process.env.C4MP_NO_NOTES;
beforeEach(() => {
  delete process.env.C4MP_NO_NOTES;   // the suite turns notes off (globalSetup); these tests check them
  tmp = tmpDir('c4mp-a-');
  errs = [];
  spy = jest.spyOn(process.stderr, 'write').mockImplementation((s: string | Uint8Array) => { errs.push(String(s)); return true; });
});
afterEach(() => { if (savedNoNotes !== undefined) process.env.C4MP_NO_NOTES = savedNoNotes; spy.mockRestore(); });

function fresh(): { paths: Paths; env: Env } {
  let r!: { paths: Paths; env: Env };
  jest.isolateModules(() => {
    r = { paths: require('../src/paths'), env: require('../src/env') };
  });
  return r;
}

describe('readEnv', () => {
  it.each([
    [{ C4MP_X: 'new', C4PM_X: 'old' }, 'new'],
    [{ C4PM_X: 'old' }, 'old'],
    [{}, undefined],
  ])('%j -> %s', (env, want) => {
    expect(fresh().env.readEnv('X', env)).toBe(want);
  });
});

describe('readEnv / readEnvNamed conflict (b1109)', () => {
  const savedLegacy = process.env.C4PM_NO_NOTES;
  beforeEach(() => { delete process.env.C4PM_NO_NOTES; });
  afterEach(() => { if (savedLegacy !== undefined) process.env.C4PM_NO_NOTES = savedLegacy; });

  it('names the variable actually read', () => {
    const { env } = fresh();
    expect(env.readEnvNamed('X', { C4MP_X: 'a' })).toEqual({ value: 'a', name: 'C4MP_X' });
    expect(env.readEnvNamed('X', { C4PM_X: 'b' })).toEqual({ value: 'b', name: 'C4PM_X' });
    expect(env.readEnvNamed('X', {})).toBeUndefined();
  });
  it('differing values: C4MP_ wins, one note per variable per process', () => {
    const { env } = fresh();
    const e = { C4MP_X: 'new', C4PM_X: 'old', C4MP_Y: 'n', C4PM_Y: 'o' };
    expect(env.readEnv('X', e)).toBe('new');
    env.readEnv('X', e);
    env.readEnvNamed('X', e);
    expect(errs).toEqual(['note: C4MP_X and C4PM_X differ; using C4MP_X\n']);
    env.readEnv('Y', e);
    expect(errs).toHaveLength(2);
    expect(errs[1]).toBe('note: C4MP_Y and C4PM_Y differ; using C4MP_Y\n');
  });
  it('same value or one variable only: silent', () => {
    const { env } = fresh();
    env.readEnv('X', { C4MP_X: 's', C4PM_X: 's' });
    env.readEnv('X', { C4PM_X: 'old' });
    env.readEnv('X', { C4MP_X: 'new' });
    expect(errs).toEqual([]);
  });
  it('JSON run stays clean', () => {
    const { env } = fresh();
    process.argv.push('--json');
    try { env.readEnv('X', { C4MP_X: 'a', C4PM_X: 'b' }); } finally { process.argv.pop(); }
    expect(errs).toEqual([]);
  });
});

describe('dataDirAt', () => {
  it('none -> .c4mp, no note', () => {
    expect(fresh().paths.dataDirAt(tmp)).toBe(path.join(tmp, '.c4mp'));
    expect(errs).toEqual([]);
  });
  it('only .c4mp -> .c4mp, no note', () => {
    mk('.c4mp');
    expect(fresh().paths.dataDirAt(tmp)).toBe(path.join(tmp, '.c4mp'));
    expect(errs).toEqual([]);
  });
  it('only .c4pm -> .c4pm, one migrate note however often it is asked', () => {
    mk('.c4pm');
    const { paths } = fresh();
    expect(paths.dataDirAt(tmp)).toBe(path.join(tmp, '.c4pm'));
    paths.dataDirAt(tmp);
    paths.resolvePaths(tmp);
    expect(errs).toEqual(['note: this repo still uses .c4pm; run `c4mp migrate` to move it\n']);
  });
  it('both -> .c4mp wins, one warning naming both', () => {
    mk('.c4mp'); mk('.c4pm');
    const { paths } = fresh();
    expect(paths.dataDirAt(tmp)).toBe(path.join(tmp, '.c4mp'));
    paths.dataDirAt(tmp);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/both \.c4mp and \.c4pm/);
  });
  it('the note never appears with --json on the command line', () => {
    mk('.c4pm');
    const argv = process.argv;
    process.argv = [...argv, '--json'];
    try { fresh().paths.dataDirAt(tmp); } finally { process.argv = argv; }
    expect(errs).toEqual([]);
  });
});

describe('anchor walk', () => {
  it('finds a .c4mp repo and an old .c4pm repo from a subfolder', () => {
    mk('new', '.c4mp'); mk('new', 'a', 'b'); mk('old', '.c4pm'); mk('old', 'a', 'b');
    const { paths } = fresh();
    expect(paths.findAnchor(path.join(tmp, 'new', 'a', 'b'))).toBe(path.join(tmp, 'new'));
    expect(paths.findAnchor(path.join(tmp, 'old', 'a', 'b'))).toBe(path.join(tmp, 'old'));
    expect(paths.resolvePaths(path.join(tmp, 'new', 'a')).internalDir).toBe(path.join(tmp, 'new', '.c4mp'));
    expect(paths.resolvePaths(path.join(tmp, 'old', 'a')).internalDir).toBe(path.join(tmp, 'old', '.c4pm'));
  });
});

describe('isCurrentTool', () => {
  it('accepts both names for this version only', () => {
    const { TOOL_VERSION, isCurrentTool } = require('../src/constants');
    const v = TOOL_VERSION.split('@')[1];
    expect(TOOL_VERSION.startsWith('c4mp@')).toBe(true);
    expect(isCurrentTool(`c4mp@${v}`)).toBe(true);
    expect(isCurrentTool(`c4pm@${v}`)).toBe(true);
    expect(isCurrentTool('c4pm@0.0.0')).toBe(false);
    expect(isCurrentTool('other@' + v)).toBe(false);
  });
});

describe('per-user folder', () => {
  const { userDir } = require('../src/util/userFiles');
  const { userCacheRoot } = require('../src/util/userCache');
  const { legacyStoreDir } = require('../src/util/userFiles');
  it('~/.c4mp by default; ~/.c4pm only when that alone exists', () => {
    expect(userDir({}, tmp)).toBe(path.join(tmp, '.c4mp'));
    mk('.c4pm');
    expect(userDir({}, tmp)).toBe(path.join(tmp, '.c4pm'));
    mk('.c4mp');
    expect(userDir({}, tmp)).toBe(path.join(tmp, '.c4mp'));
  });
  it('env: C4MP_USER_DIR first, then C4PM_USER_DIR; off in both names', () => {
    expect(userDir({ C4MP_USER_DIR: '/a', C4PM_USER_DIR: '/b' }, tmp)).toBe('/a');
    expect(userDir({ C4PM_USER_DIR: '/b' }, tmp)).toBe('/b');
    expect(userDir({ C4MP_USER_DIR: 'off' }, tmp)).toBeNull();
    expect(userDir({ C4PM_USER_DIR: 'off' }, tmp)).toBeNull();
  });
  it('cache dir env: both names', () => {
    expect(userCacheRoot({ C4MP_CACHE_DIR: '/a', C4PM_CACHE_DIR: '/b' })).toBe('/a');
    expect(userCacheRoot({ C4PM_CACHE_DIR: '/b' })).toBe('/b');
    expect(userCacheRoot({ C4PM_CACHE_DIR: 'off' })).toBeNull();
  });
  it('legacy store: ~/.c4mp/store, else ~/.c4pm/store when only that exists', () => {
    expect(legacyStoreDir(tmp)).toBe(path.join(tmp, '.c4mp', 'store'));
    mk('.c4pm', 'store');
    expect(legacyStoreDir(tmp)).toBe(path.join(tmp, '.c4pm', 'store'));
    mk('.c4mp', 'store');
    expect(legacyStoreDir(tmp)).toBe(path.join(tmp, '.c4mp', 'store'));
  });
});

describe('init', () => {
  it('creates .c4mp in a new repo and keeps .c4pm in an old one', () => {
    mk('new', '.git'); mk('old', '.c4pm');
    const { initProject } = require('../src/init');
    expect(initProject(path.join(tmp, 'new')).created.every((p: string) => p.includes('.c4mp'))).toBe(true);
    expect(fs.existsSync(path.join(tmp, 'new', '.c4mp', 'config.json'))).toBe(true);
    expect(fs.existsSync(path.join(tmp, 'new', '.c4pm'))).toBe(false);
    initProject(path.join(tmp, 'old'));
    expect(fs.existsSync(path.join(tmp, 'old', '.c4pm', 'config.json'))).toBe(true);
    expect(fs.existsSync(path.join(tmp, 'old', '.c4mp'))).toBe(false);
  });
});

describe('migrateDataDir', () => {
  const { migrateDataDir } = require('../src/services/migrateDataDir');
  const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' });
  const oldRepo = (name: string) => {
    const r = mk(name);
    fs.mkdirSync(path.join(r, '.c4pm', 'projects', 'p'), { recursive: true });
    fs.writeFileSync(path.join(r, '.c4pm', 'config.json'), '{}\n');
    fs.writeFileSync(path.join(r, '.c4pm', '.gitignore'), '# c4pm regenerable data (x)\nprojects/*/data/\n');
    return r;
  };

  it('dry run changes nothing', () => {
    const r = oldRepo('r');
    const res = migrateDataDir(r, { yes: false });
    expect(res.status).toBe('would-move');
    expect(res.gitignoreFixed).toBe(true);
    expect(fs.existsSync(path.join(r, '.c4pm'))).toBe(true);
    expect(fs.existsSync(path.join(r, '.c4mp'))).toBe(false);
  });
  it('--yes in a non-git folder renames and fixes the .gitignore comment', () => {
    const r = oldRepo('r');
    const res = migrateDataDir(r, { yes: true });
    expect(res).toMatchObject({ status: 'moved', method: 'rename' });
    expect(fs.existsSync(path.join(r, '.c4pm'))).toBe(false);
    expect(fs.readFileSync(path.join(r, '.c4mp', '.gitignore'), 'utf8')).toMatch(/^# c4mp regenerable data/);
    expect(migrateDataDir(r, { yes: true }).status).toBe('nothing');
  });
  it('--yes in a git repo with tracked data uses git mv (a rename in the index)', () => {
    const r = oldRepo('g');
    git(r, 'init', '-q');
    git(r, 'add', '.');
    git(r, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x');
    const res = migrateDataDir(r, { yes: true });
    expect(res).toMatchObject({ status: 'moved', method: 'git mv' });
    expect(git(r, 'status', '--porcelain')).toMatch(/^R .*\.c4pm\/config\.json -> \.c4mp\/config\.json/m);
  });
  it('refuses when both exist, naming both; nothing to migrate when neither', () => {
    const r = oldRepo('b'); mk('b', '.c4mp');
    const res = migrateDataDir(r, { yes: true });
    expect(res.status).toBe('refused');
    expect(res.message).toMatch(/\.c4pm and \.c4mp/);
    expect(fs.existsSync(path.join(r, '.c4pm'))).toBe(true);
    expect(migrateDataDir(mk('empty'), { yes: false })).toMatchObject({ status: 'nothing', message: 'nothing to migrate' });
  });
  it('b1186: moving an old .c4pm also adds projects/*/write.lock to its .gitignore (dry run says so, changes nothing)', () => {
    const r = oldRepo('wl');
    const dry = migrateDataDir(r, { yes: false });
    expect(dry).toMatchObject({ status: 'would-move', writeLockIgnoreAdded: true });
    expect(dry.message).toMatch(/add projects\/\*\/write\.lock to its \.gitignore/);
    expect(fs.readFileSync(path.join(r, '.c4pm', '.gitignore'), 'utf8')).not.toContain('write.lock');
    const res = migrateDataDir(r, { yes: true });
    expect(res).toMatchObject({ status: 'moved', writeLockIgnoreAdded: true });
    const gi = fs.readFileSync(path.join(r, '.c4mp', '.gitignore'), 'utf8');
    expect(gi.startsWith('# c4mp regenerable data (x)\nprojects/*/data/\n# the project write lock')).toBe(true);
    expect(gi.split('\n').filter((l) => l === 'projects/*/write.lock')).toHaveLength(1);
  });
  it('b1186: a .c4mp whose .gitignore lacks the write.lock line gets it once (would-update, updated, then nothing)', () => {
    const r = mk('newer');
    fs.mkdirSync(path.join(r, '.c4mp', 'projects', 'p'), { recursive: true });
    const ignore = path.join(r, '.c4mp', '.gitignore');
    fs.writeFileSync(ignore, '# c4mp regenerable data\nprojects/*/data/\nprojects/*/history/');   // no trailing newline
    expect(migrateDataDir(r, { yes: false })).toMatchObject({ status: 'would-update', writeLockIgnoreAdded: true });
    expect(fs.readFileSync(ignore, 'utf8')).not.toContain('write.lock');
    const res = migrateDataDir(r, { yes: true });
    expect(res).toMatchObject({ status: 'updated', writeLockIgnoreAdded: true, message: 'added projects/*/write.lock to .c4mp/.gitignore' });
    const gi = fs.readFileSync(ignore, 'utf8');
    expect(gi).toMatch(/^projects\/\*\/history\/\n# the project write lock[^\n]*\nprojects\/\*\/write\.lock\n$/m);
    expect(migrateDataDir(r, { yes: true })).toMatchObject({ status: 'nothing', writeLockIgnoreAdded: false });
    expect(fs.readFileSync(ignore, 'utf8')).toBe(gi);
    // a .c4mp without a .gitignore is left alone (the next write makes the full one)
    const bare = mk('bare');
    fs.mkdirSync(path.join(bare, '.c4mp'));
    expect(migrateDataDir(bare, { yes: true }).status).toBe('nothing');
    expect(fs.existsSync(path.join(bare, '.c4mp', '.gitignore'))).toBe(false);
  });
  it('b1186: the command prints the update and exits 0', () => {
    const r = mk('cmd');
    fs.mkdirSync(path.join(r, '.c4mp', 'projects', 'p'), { recursive: true });
    fs.writeFileSync(path.join(r, '.c4mp', '.gitignore'), 'projects/*/data/\n');
    const env = { ...process.env, C4MP_USER_DIR: 'off', C4PM_USER_DIR: 'off' };
    const t = runCli(['migrate', '--repo', r, '--yes'], { env });
    expect(t.status).toBe(0);
    expect(t.stdout).toMatch(/added projects\/\*\/write\.lock to \.c4mp\/\.gitignore/);
  });
  it('the command: --json is clean on stdout and stderr, text mode prints the plan', () => {
    const r = oldRepo('c');
    const env = { ...process.env, C4MP_USER_DIR: 'off', C4PM_USER_DIR: 'off', C4MP_NO_NOTES: '' };
    const j = runCli(['migrate', '--repo', r, '--json'], { env });
    expect(j.status).toBe(0);
    expect(JSON.parse(j.stdout)).toMatchObject({ status: 'would-move' });
    expect(j.stderr).toBe('');
    const t = runCli(['migrate', '--repo', r, '--yes'], { env });
    expect(t.stdout).toMatch(/moved \.c4pm to \.c4mp/);
    expect(fs.existsSync(path.join(r, '.c4mp'))).toBe(true);
  });
  it('b1031: migrate (dry run and --yes, text) prints no "still uses .c4pm" note; status still does', () => {
    const r = oldRepo('n');
    const env = { ...process.env, C4MP_USER_DIR: 'off', C4PM_USER_DIR: 'off', C4MP_NO_NOTES: '' };
    const st = runCli(['status', '--repo', r], { env });
    expect(st.stderr).toMatch(/still uses \.c4pm/);
    const dry = runCli(['migrate', '--repo', r], { env });
    expect(dry.status).toBe(0);
    expect(dry.stderr).not.toMatch(/still uses \.c4pm/);
    expect(dry.stdout).toMatch(/would move/);
    const yes = runCli(['migrate', '--repo', r, '--yes'], { env });
    expect(yes.status).toBe(0);
    expect(yes.stderr).not.toMatch(/still uses \.c4pm/);
    expect(yes.stdout).toMatch(/moved \.c4pm to \.c4mp/);
  });
  it('end to end in a git repo: status works on the old .c4pm, migrate --yes moves it, status works from .c4mp', () => {
    const r = oldRepo('e2e');
    git(r, 'init', '-q');
    fs.writeFileSync(path.join(r, 'package.json'), JSON.stringify({ name: 'e2e-app' }));
    fs.mkdirSync(path.join(r, 'src'));
    fs.writeFileSync(path.join(r, 'src', 'a.ts'), 'export const a = 1;\n');
    const env = { ...process.env, C4MP_USER_DIR: 'off', C4PM_USER_DIR: 'off' };
    const before = runCli(['status', '--repo', r], { env });
    expect(before.status).toBe(0);
    expect(fs.existsSync(path.join(r, '.c4mp'))).toBe(false);
    const mig = runCli(['migrate', '--repo', r, '--yes'], { env });
    expect(mig.status).toBe(0);
    expect(fs.existsSync(path.join(r, '.c4pm'))).toBe(false);
    const after = runCli(['status', '--repo', r], { env });
    expect(after.status).toBe(0);
    expect(after.stderr).not.toMatch(/still uses \.c4pm/);
    expect(fs.existsSync(path.join(r, '.c4pm'))).toBe(false);
  });
});
