import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { packCacheDir, packCachePath, PACK_CACHE_OFF } from '../src/languages/packs/cache';
import { missingLanguageProblem } from '../src/languages/packs/loader';
import { formatPackLock, packLockFile, readPackLock, writePackLock, type PackLock } from '../src/languages/packs/lock';
import { decidePackTrust, type PackTrustRequest } from '../src/languages/packs/trust';
import { CLI_JS, PROJECT_ROOT, runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';
import { projectRepo } from './helpers/tmp';

// Phase 39 LP-4a (b1056): the pack loader. The toy pack (test/fixtures/packs/toy) declares the language 'toy' (.toy)
// with the python grammar and python's outline rules: a language c4mp does not have, loaded from a folder.

const TOY = path.join(PROJECT_ROOT, 'test', 'fixtures', 'packs', 'toy');
const TOY_PROJECT = path.join(PROJECT_ROOT, 'test', 'fixtures', 'packs', 'toy-project');
const PY_SHA = 'c9e846584468ad3cc35cd69629df32b77c896b27df562c0a7dbb31165a78e50d';

type Loader = typeof import('../src/languages/packs/loader');
type Registry = typeof import('../src/languages/registry');
type Index = typeof import('../src/languages/index');
type Config = typeof import('../src/config');

/** Fresh loader, registry and handler modules (empty state), as one new process sees them. */
function fresh(): { loader: Loader; registry: Registry; index: Index; config: Config } {
  jest.resetModules();
  return {
    loader: require('../src/languages/packs/loader'),
    registry: require('../src/languages/registry'),
    index: require('../src/languages/index'),
    config: require('../src/config'),
  };
}

let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-packs-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

/** A copy of the toy pack at <tmp>/<name> (the grammar link becomes a file); `edit` changes its manifest. */
function toyCopy(name: string, edit?: (m: Record<string, any>) => void): string {
  const dir = path.join(tmp, name);
  fs.cpSync(TOY, dir, { recursive: true, dereference: true });
  if (edit) {
    const file = path.join(dir, 'c4mp-pack.json');
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    edit(m);
    fs.writeFileSync(file, JSON.stringify(m, null, 2));
  }
  return dir;
}

function lockOf(languages: PackLock['languages']): PackLock {
  return { lockVersion: 1, languages };
}

describe('prepareLanguages: a local path pack', () => {
  it('loads the toy pack; each .toy file gives the outline the built-in python gives the same code', async () => {
    toyCopy('packs/toy');
    const { loader, registry, index } = fresh();
    const res = await loader.prepareLanguages(['typescript', 'path:./packs/toy'], { anchor: tmp });
    expect(res.languages).toEqual(['typescript', 'toy']);
    expect(res.packs.map((p) => [p.name, p.version, p.languages])).toEqual([['@c4mp/lang-toy', '0.1.0', ['toy']]]);
    expect(registry.loadedLanguageIds()).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift', 'toy']);

    const [toy, python] = index.getHandlers(['toy', 'python']);
    expect(toy.extensions).toEqual(['.toy']);
    expect(toy.pack).toBe('@c4mp/lang-toy@0.1.0');
    expect(python.pack).toBeUndefined();
    const files = fs.readdirSync(TOY_PROJECT).sort();
    expect(files).toEqual(['main.toy', 'shapes.toy', 'util.toy']);
    for (const f of files) {
      const code = fs.readFileSync(path.join(TOY_PROJECT, f), 'utf8');
      const a = toy.outline(toy.parse(code, f), f, code);
      const b = python.outline(python.parse(code, f), f, code);
      expect(a).toEqual(b);
      expect(a.parseError).toBe(false);
    }
    const util = fs.readFileSync(path.join(TOY_PROJECT, 'util.toy'), 'utf8');
    const o = toy.outline(toy.parse(util, 'util.toy'), 'util.toy', util);
    expect(o.elements.map((e) => `${e.kind} ${e.name}`)).toEqual(['function clamp', 'function total']);
    expect(o.nested?.map((e) => e.name)).toEqual(['clamp.inner']);
    expect(o.values?.map((e) => e.name)).toEqual(['LIMIT']);
  });

  it('a second call with the same entries loads nothing again; config entries become the pack ids', async () => {
    toyCopy('packs/toy');
    const { loader, registry, config } = fresh();
    await loader.prepareLanguages(['path:packs/toy'], { anchor: tmp });
    const again = await loader.prepareLanguages(['path:packs/toy', 'files'], { anchor: tmp });
    expect(again).toEqual({ languages: ['toy', 'files'], packs: [], skipped: [] });
    expect(registry.languageIdsOf(['path:packs/toy', 'typescript', 'files', 'path:packs/toy'])).toEqual(['toy', 'typescript', 'files']);
    expect(registry.languageIdsOf(['path:never-prepared'])).toEqual(['path:never-prepared']);
    expect(config.loadConfig(tmp, { languages: ['typescript', 'path:packs/toy'] }).languages).toEqual(['typescript', 'toy']);
  });

  it('built-in ids, `<id>@<range>` of a built-in and files need no pack and no lock', async () => {
    const { loader } = fresh();
    const res = await loader.prepareLanguages(['typescript', 'python@^1.2', 'files'], { anchor: tmp, lockFile: path.join(tmp, 'broken.json') });
    expect(res).toEqual({ languages: ['typescript', 'python', 'files'], packs: [], skipped: [] });
  });
});

describe('LP-9a (b1200): a pack for a built-in language that moves to a pack replaces the built-in copy', () => {
  /** A toy copy that declares `id` (python's grammar and rules, so it reads like the built-in python). */
  function packFor(name: string, id: string): string {
    const dir = toyCopy(name, (m) => { m.languages = [id]; });
    fs.writeFileSync(path.join(dir, 'index.js'), fs.readFileSync(path.join(dir, 'index.js'), 'utf8').replace("id: 'toy'", `id: '${id}'`));
    return dir;
  }
  const SIX = ['python', 'rust', 'csharp', 'php', 'cpp', 'swift'];

  it('the six ids are the ones that move; typescript stays', () => {
    const builtin = require('../src/languages/builtin') as typeof import('../src/languages/builtin');
    expect(builtin.MOVING_TO_PACKS).toEqual(SIX);
    expect(builtin.movesToPack('typescript')).toBe(false);
    expect(builtin.movingToPackNote('php')).toBe('php works as before in this release and moves to a language pack in a later release: nothing to do now');
  });

  it('--lang path: (a path entry) wins over the built-in copy, in the built-in list place', async () => {
    packFor('py', 'python');
    const { loader, registry, index } = fresh();
    const res = await loader.prepareLanguages(['typescript', 'python', 'path:py'], { anchor: tmp });
    expect(res.languages).toEqual(['typescript', 'python']);
    expect(res.packs.map((p) => p.languages)).toEqual([['python']]);
    expect(registry.loadedLanguageIds()).toEqual(['typescript', ...SIX]);
    expect(index.getHandlers(['python'])[0].pack).toBe('@c4mp/lang-toy@0.1.0');
    expect(index.getHandlers(['rust'])[0].pack).toBeUndefined();
  });

  it('a bare built-in id the lock pins to a pack loads the pack (what `languages add` writes); without the lock the built-in', async () => {
    packFor('packs/rs', 'rust');
    const lockFile = path.join(tmp, 'languages.lock.json');
    writePackLock(lockFile, lockOf({ rust: { pack: '@c4mp/lang-toy', version: '0.1.0', source: 'path:packs/rs', grammars: { python: PY_SHA } } }));
    let { loader, index } = fresh();
    expect(loader.resolvePackSource('rust', tmp, readPackLock(lockFile))).toMatchObject({ kind: 'path', wantId: 'rust' });
    await loader.prepareLanguages(['typescript', 'rust'], { anchor: tmp, lockFile });
    expect(index.getHandlers(['rust'])[0].pack).toBe('@c4mp/lang-toy@0.1.0');
    ({ loader, index } = fresh());
    await loader.prepareLanguages(['typescript', 'rust'], { anchor: tmp });
    expect(index.getHandlers(['rust'])[0].pack).toBeUndefined();
    // typescript is never replaced by the lock: it stays built in.
    expect(loader.resolvePackSource('typescript', tmp, lockOf({ typescript: { pack: 'x', version: '1.0.0', source: 'path:packs/rs', grammars: {} } })))
      .toEqual({ kind: 'builtin', entry: 'typescript', id: 'typescript' });
  });

  describe('the note of a built-in copy (getHandlers)', () => {
    let spy: jest.SpyInstance;
    const saved = { notes: process.env.C4MP_NO_NOTES, argv: process.argv };
    beforeEach(() => {
      delete process.env.C4MP_NO_NOTES;
      spy = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    });
    afterEach(() => {
      spy.mockRestore();
      process.argv = saved.argv;
      if (saved.notes === undefined) delete process.env.C4MP_NO_NOTES;
      else process.env.C4MP_NO_NOTES = saved.notes;
    });
    const notes = (): string[] => spy.mock.calls.map((c) => String(c[0])).filter((t) => t.includes('moves to a language pack'));

    it('one line per moving language per process, none for typescript or a language a pack gives', async () => {
      packFor('cs', 'csharp');
      const { loader, index } = fresh();
      await loader.prepareLanguages(['typescript', 'python', 'path:cs', 'swift'], { anchor: tmp });
      index.getHandlers(['typescript', 'python', 'csharp', 'swift']);
      index.getHandlers(['python', 'swift']);
      index.getHandlers(['python']);
      expect(notes()).toEqual([
        'python works as before in this release and moves to a language pack in a later release: nothing to do now\n',
        'swift works as before in this release and moves to a language pack in a later release: nothing to do now\n',
      ]);
    });

    it('silent with --json and with C4MP_NO_NOTES=1', async () => {
      let { loader, index } = fresh();
      await loader.prepareLanguages(['python'], { anchor: tmp });
      process.argv = [...saved.argv, '--json'];
      index.getHandlers(['python']);
      process.argv = saved.argv;
      ({ loader, index } = fresh());
      await loader.prepareLanguages(['php'], { anchor: tmp });
      process.env.C4MP_NO_NOTES = '1';
      index.getHandlers(['php']);
      expect(notes()).toEqual([]);
    });
  });
});

describe('prepareLanguages: refusals (one error listing every problem; nothing registered)', () => {
  async function refusal(entries: string[], opts: { lockFile?: string } = {}): Promise<{ problems: string[]; registry: Registry }> {
    const { loader, registry } = fresh();
    try {
      await loader.prepareLanguages(entries, { anchor: tmp, ...opts });
    } catch (err) {
      expect(err).toBeInstanceOf(loader.PackLoadError);
      expect((err as Error).message).toBe((err as InstanceType<Loader['PackLoadError']>).problems.join('\n'));
      return { problems: (err as InstanceType<Loader['PackLoadError']>).problems, registry };
    }
    throw new Error('prepareLanguages did not refuse');
  }

  it('an unknown language id fails clearly (b1054 left it to the loader), with the next step', async () => {
    const { problems, registry } = await refusal(['typescript', 'go']);
    expect(problems).toEqual(["language 'go' is not installed: add its pack with c4mp languages add path:<folder> (the c4mp packs are not on npm yet)"]);
    // The built-in languages are registered, nothing else.
    expect(registry.loadedLanguageIds()).not.toContain('go');
  });

  it('every problem of every entry at once', async () => {
    toyCopy('api2', (m) => { m.apiVersion = 2; });
    toyCopy('badsha', (m) => { m.grammars[0].sha256 = '0'.repeat(64); });
    const { problems, registry } = await refusal(['go', 'path:api2', 'path:badsha', 'path:nowhere', 'path:.', 'npm:@c4mp/lang-python', 'cobol@^1']);
    expect(problems).toEqual([
      missingLanguageProblem('go'),
      'pack @c4mp/lang-toy 0.1.0 needs pack API 2, this c4mp has 1 (update c4mp)',
      'pack @c4mp/lang-toy 0.1.0 grammar python.wasm: sha256 differs from c4mp-pack.json',
      `path:nowhere: pack folder not found: ${path.join(tmp, 'nowhere')}`,
      `path:.: no c4mp-pack.json in ${fs.realpathSync(tmp)}: not a language pack`,
      'pack @c4mp/lang-python: npm packs load only when pinned in the lock file languages.lock.json, and this project has none: run c4mp languages add npm:@c4mp/lang-python',
      missingLanguageProblem('cobol'),
    ]);
    expect(registry.loadedLanguageIds()).not.toContain('toy');
  });

  it('engines.c4mp not met, a missing grammar file and a bad entry module', async () => {
    toyCopy('future', (m) => { m.engines.c4mp = '>=99.0.0'; });
    const nogrammar = toyCopy('nogrammar');
    fs.rmSync(path.join(nogrammar, 'grammars', 'python.wasm'));
    const noentry = toyCopy('noentry');
    fs.writeFileSync(path.join(noentry, 'index.js'), 'module.exports = { apiVersion: 2, create() { return []; } };');
    const { problems } = await refusal(['path:future', 'path:nogrammar', 'path:noentry']);
    expect(problems[0]).toMatch(/c4mp-pack\.json: engines\.c4mp needs c4mp >=99\.0\.0, this is /);
    expect(problems[1]).toMatch(/^pack @c4mp\/lang-toy 0\.1\.0 grammar grammars\/python\.wasm: cannot read .*ENOENT/);
    expect(problems[2]).toBe('pack @c4mp/lang-toy 0.1.0: its entry index.js says pack API 2, c4mp-pack.json says 1');
  });

  it('create() must return exactly the declared languages', async () => {
    const two = toyCopy('two', (m) => { m.languages = ['toy', 'toy2']; });
    expect(fs.existsSync(two)).toBe(true);
    const { problems } = await refusal(['path:two']);
    expect(problems).toEqual(['pack @c4mp/lang-toy 0.1.0: create() returned ["toy"] but c4mp-pack.json declares ["toy","toy2"]']);
  });

  it('two packs declaring one id; a pack declaring a built-in id that stays built in (typescript)', async () => {
    toyCopy('a');
    toyCopy('b', (m) => { m.name = '@someone/lang-toy'; });
    const ts = toyCopy('ts', (m) => { m.languages = ['typescript']; });
    fs.writeFileSync(path.join(ts, 'index.js'), fs.readFileSync(path.join(ts, 'index.js'), 'utf8').replace("id: 'toy'", "id: 'typescript'"));
    const { problems } = await refusal(['path:a', 'path:b', 'path:ts']);
    expect(problems).toEqual([
      "two packs declare 'toy': path:b and path:a",
      "two packs declare 'typescript': path:ts and the built-in language",
    ]);
  });

  it('LP-9a: two packs for one moving built-in id are still refused', async () => {
    for (const name of ['py1', 'py2']) {
      const dir = toyCopy(name, (m) => { m.languages = ['python']; if (name === 'py2') m.name = '@someone/lang-python'; });
      fs.writeFileSync(path.join(dir, 'index.js'), fs.readFileSync(path.join(dir, 'index.js'), 'utf8').replace("id: 'toy'", "id: 'python'"));
    }
    const { problems } = await refusal(['path:py1', 'path:py2']);
    expect(problems).toEqual(["two packs declare 'python': path:py2 and path:py1"]);
  });

  it('a bare id the lock maps to a pack that declares another id', async () => {
    toyCopy('packs/toy');
    const lockFile = path.join(tmp, 'languages.lock.json');
    writePackLock(lockFile, lockOf({ rusty: { pack: '@c4mp/lang-toy', version: '0.1.0', source: 'path:packs/toy', grammars: { python: PY_SHA } } }));
    const { problems } = await refusal(['rusty'], { lockFile });
    expect(problems).toEqual(["pack @c4mp/lang-toy 0.1.0 declares 'toy' but config asks for 'rusty'"]);
  });

  it('a broken lock is an error, never "no lock"', async () => {
    const lockFile = path.join(tmp, 'languages.lock.json');
    fs.writeFileSync(lockFile, '{"lockVersion": 2, "languages": {}}');
    const { problems } = await refusal(['path:x'], { lockFile });
    expect(problems).toEqual([`${lockFile}: lockVersion must be 1, got 2 (update c4mp)`]);
  });
});

describe('prepareLanguages: skipUnavailable (b1223, `c4mp lsp`)', () => {
  it('leaves out a missing id and a pack that does not load, lists them, loads the rest; the scan ignores them', async () => {
    toyCopy('packs/toy');
    toyCopy('api2', (m) => { m.apiVersion = 2; });
    const { loader, registry, config } = fresh();
    const res = await loader.prepareLanguages(['typescript', 'nosuchlang', 'path:api2', 'path:packs/toy', 'files'], { anchor: tmp, skipUnavailable: true });
    expect(res.languages).toEqual(['typescript', 'toy', 'files']);
    expect(res.packs.map((p) => p.name)).toEqual(['@c4mp/lang-toy']);
    expect(res.skipped).toEqual([
      { entry: 'nosuchlang', problem: missingLanguageProblem('nosuchlang') },
      { entry: 'path:api2', problem: 'pack @c4mp/lang-toy 0.1.0 needs pack API 2, this c4mp has 1 (update c4mp)' },
    ]);
    expect(loader.skippedLanguages()).toEqual(res.skipped);
    expect(registry.loadedLanguageIds()).toEqual(expect.arrayContaining(['typescript', 'toy']));
    // A skipped entry stands for no language: the config hands the scan only what loaded (no "not registered" later).
    expect(config.loadConfig(tmp, { languages: ['typescript', 'nosuchlang', 'path:api2', 'files'] }).languages).toEqual(['typescript', 'files']);
  });

  it('nothing to skip: skipped is empty (and a later call resets it)', async () => {
    const { loader } = fresh();
    await loader.prepareLanguages(['nosuchlang'], { anchor: tmp, skipUnavailable: true });
    expect(loader.skippedLanguages()).toHaveLength(1);
    const res = await loader.prepareLanguages(['typescript', 'files'], { anchor: tmp, skipUnavailable: true });
    expect(res.skipped).toEqual([]);
    expect(loader.skippedLanguages()).toEqual([]);
  });

  it('a broken lock still throws; without the option a missing id still throws', async () => {
    const lockFile = path.join(tmp, 'languages.lock.json');
    fs.writeFileSync(lockFile, '{"lockVersion": 2, "languages": {}}');
    const { loader } = fresh();
    await expect(loader.prepareLanguages(['nosuchlang'], { anchor: tmp, lockFile, skipUnavailable: true })).rejects.toThrow(loader.PackLoadError);
    await expect(loader.prepareLanguages(['typescript', 'nosuchlang'], { anchor: tmp })).rejects.toThrow(
      missingLanguageProblem('nosuchlang'),
    );
  });
});

describe('the lock', () => {
  it('a bare id loads the path pack the lock names; the grammars must match the lock', async () => {
    toyCopy('packs/toy');
    const lockFile = path.join(tmp, 'languages.lock.json');
    writePackLock(lockFile, lockOf({ toy: { pack: '@c4mp/lang-toy', version: '0.1.0', source: 'path:packs/toy', grammars: { python: PY_SHA } } }));
    const { loader } = fresh();
    const res = await loader.prepareLanguages(['typescript', 'toy'], { anchor: tmp, lockFile });
    expect(res.languages).toEqual(['typescript', 'toy']);
    expect(res.packs.map((p) => p.name)).toEqual(['@c4mp/lang-toy']);
  });

  it('once a lock exists, a pack missing from it or with other grammar bytes is refused', async () => {
    toyCopy('packs/toy');
    const lockFile = path.join(tmp, 'languages.lock.json');
    writePackLock(lockFile, lockOf({ other: { pack: 'x', version: '1.0.0', source: 'npm', grammars: {} } }));
    let { loader } = fresh();
    await expect(loader.prepareLanguages(['path:packs/toy'], { anchor: tmp, lockFile })).rejects.toThrow(
      'pack @c4mp/lang-toy 0.1.0: language \'toy\' is not in the lock file languages.lock.json: run c4mp languages add path:packs/toy');
    writePackLock(lockFile, lockOf({ toy: { pack: '@c4mp/lang-toy', version: '0.1.0', source: 'path:packs/toy', grammars: { python: 'a'.repeat(64) } } }));
    ({ loader } = fresh());
    await expect(loader.prepareLanguages(['path:packs/toy'], { anchor: tmp, lockFile })).rejects.toThrow(
      'pack @c4mp/lang-toy 0.1.0 grammar python: sha256 differs from the lock file languages.lock.json: run c4mp languages add path:packs/toy if the change is wanted');
  });

  it('a lock that maps a bare id to npm without a usable cache or network is refused with a clear error (LP-4b)', async () => {
    const lockFile = path.join(tmp, 'languages.lock.json');
    writePackLock(lockFile, lockOf({ toy: { pack: '@c4mp/lang-toy', version: '0.1.0', source: 'npm', integrity: 'sha512-x', grammars: {} } }));
    const { loader } = fresh();
    await expect(loader.prepareLanguages(['toy'], { anchor: tmp, lockFile, offline: true, npm: { cacheDir: path.join(tmp, 'cache') } })).rejects.toThrow(
      `toy: pack @c4mp/lang-toy 0.1.0 is not in the cache (${path.join(tmp, 'cache', '@c4mp', 'lang-toy')}) and the network is off`);
  });

  it('round trip: written sorted by id and grammar name, atomically; read back equal; packLockFile', () => {
    const file = packLockFile(path.join(tmp, '.c4mp'));
    expect(file).toBe(path.join(tmp, '.c4mp', 'languages.lock.json'));
    fs.mkdirSync(path.dirname(file));
    const lock = lockOf({
      zeta: { pack: '@c4mp/lang-zeta', version: '2.0.0', source: 'npm', integrity: 'sha512-abc', grammars: { b: 'b'.repeat(64), a: 'a'.repeat(64) } },
      alpha: { pack: 'local-alpha', version: '0.1.0', source: 'path:packs/alpha', grammars: { alpha: 'c'.repeat(64) } },
    });
    writePackLock(file, lock);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toBe(formatPackLock(lock));
    expect(Object.keys(JSON.parse(text).languages)).toEqual(['alpha', 'zeta']);
    expect(Object.keys(JSON.parse(text).languages.zeta.grammars)).toEqual(['a', 'b']);
    expect(text.endsWith('}\n')).toBe(true);
    expect(readPackLock(file)).toEqual(lock);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['languages.lock.json']);   // no temp file left
    expect(readPackLock(path.join(tmp, 'none.json'))).toBeNull();
  });

  it('an invalid lock is never written', () => {
    const file = path.join(tmp, 'languages.lock.json');
    const bad = lockOf({ x: { pack: '', version: '1.0.0', source: 'ftp:x', grammars: { g: 'nothex' } } });
    expect(() => writePackLock(file, bad)).toThrow([
      `${file}: languages.x.pack must be a non-empty string, got ""`,
      `${file}: languages.x.source must be "npm" or "path:<folder>", got "ftp:x"`,
      `${file}: languages.x.grammars.g must be 64 lowercase hex characters, got "nothex"`,
    ].join('\n'));
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe('the cache folder', () => {
  const home = (): string => path.join(tmp, 'home');

  it('C4MP_PACK_CACHE wins; else <userDir>/packs; C4MP_USER_DIR moves it; off without an override is an error', () => {
    expect(packCacheDir({ C4MP_PACK_CACHE: path.join(tmp, 'cache') }, home())).toBe(path.join(tmp, 'cache'));
    expect(packCacheDir({ C4MP_PACK_CACHE: path.join(tmp, 'cache'), C4MP_USER_DIR: 'off' }, home())).toBe(path.join(tmp, 'cache'));
    expect(packCacheDir({}, home())).toBe(path.join(home(), '.c4mp', 'packs'));
    expect(packCacheDir({ C4MP_USER_DIR: path.join(tmp, 'u') }, home())).toBe(path.join(tmp, 'u', 'packs'));
    expect(() => packCacheDir({ C4MP_USER_DIR: 'off' }, home())).toThrow(PACK_CACHE_OFF);
    expect(PACK_CACHE_OFF).toBe('no pack cache folder: C4MP_USER_DIR is off; set C4MP_PACK_CACHE=<folder> to keep language packs somewhere else');
  });

  it('one folder per pack version; a scoped name keeps its scope folder', () => {
    const cache = path.join(tmp, 'cache');
    expect(packCachePath(cache, '@c4mp/lang-python', '1.2.0')).toBe(path.join(cache, '@c4mp', 'lang-python', '1.2.0'));
    expect(packCachePath(cache, 'lang-x', '0.1.0')).toBe(path.join(cache, 'lang-x', '0.1.0'));
  });
});

describe('decidePackTrust (path packs; the npm rules are in test/pack-npm.test.ts)', () => {
  const req = (over: Partial<PackTrustRequest> = {}): PackTrustRequest => ({
    entry: 'path:packs/toy', source: 'path', named: 'config', pack: '@c4mp/lang-toy', version: '0.1.0',
    languages: ['toy'], grammars: { python: PY_SHA }, lock: null, ...over,
  });
  const locked = { pack: '@c4mp/lang-toy', version: '0.1.0', source: 'path:packs/toy', grammars: { python: PY_SHA } };

  it('a named local pack loads without a lock, and with a lock that pins its bytes', () => {
    expect(decidePackTrust(req())).toBeNull();
    expect(decidePackTrust(req({ lock: lockOf({ toy: locked }) }))).toBeNull();
  });

  it('with a lock: missing, other version, other bytes, a grammar the pack lacks are refused', () => {
    expect(decidePackTrust(req({ lock: lockOf({}) }))).toMatch(/language 'toy' is not in the lock file/);
    expect(decidePackTrust(req({ lock: lockOf({ toy: { ...locked, version: '0.2.0' } }) }))).toBe(
      "pack @c4mp/lang-toy 0.1.0: the lock file pins 'toy' to @c4mp/lang-toy 0.2.0: run c4mp languages add path:packs/toy to change it");
    expect(decidePackTrust(req({ grammars: { python: 'f'.repeat(64) }, lock: lockOf({ toy: locked }) }))).toMatch(/grammar python: sha256 differs from the lock file/);
    expect(decidePackTrust(req({ lock: lockOf({ toy: { ...locked, grammars: { python: PY_SHA, extra: PY_SHA } } }) }))).toBe(
      'pack @c4mp/lang-toy 0.1.0: the lock file lists grammar extra, the pack has none by that name');
  });
});

describe('the fixture', () => {
  it('the toy grammar is the built-in python.wasm, with the sha256 the manifest names', () => {
    const bytes = fs.readFileSync(path.join(TOY, 'grammars', 'python.wasm'));
    expect(crypto.createHash('sha256').update(bytes).digest('hex')).toBe(PY_SHA);
    expect(JSON.parse(fs.readFileSync(path.join(TOY, 'c4mp-pack.json'), 'utf8')).grammars[0].sha256).toBe(PY_SHA);
  });
});

describe('CLI (dist): every command prepares the languages first', () => {
  function project(): string {
    const repo = path.join(tmp, 'repo');
    fs.cpSync(TOY_PROJECT, repo, { recursive: true });
    projectRepo(repo);
    return repo;
  }
  const env = { ...process.env, C4MP_NO_NOTES: '1' };

  it('outline of a .toy file with --lang path:<the toy pack>', () => {
    expect(fs.existsSync(CLI_JS)).toBe(true);
    const repo = project();
    const r = runCli(['outline', 'shapes.toy', '--repo', repo, '--lang', `path:${TOY}`, '--json'], { env, timeout: SPAWN_TIMEOUT_MS });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const names = JSON.stringify(JSON.parse(r.stdout));
    for (const n of ['Shape', 'Shape.__init__', 'Shape.area', 'Circle', 'Circle.area']) expect(names).toContain(`"${n}"`);
  });

  it('--lang go stops the command with the not-installed error (exit 1); --json gives the error object', () => {
    const repo = project();
    const r = runCli(['outline', 'shapes.toy', '--repo', repo, '--lang', 'typescript,go'], { env, timeout: SPAWN_TIMEOUT_MS });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(missingLanguageProblem('go'));
    const j = runCli(['outline', 'shapes.toy', '--repo', repo, '--lang', 'go', '--json'], { env, timeout: SPAWN_TIMEOUT_MS });
    expect(j.status).toBe(1);
    expect(JSON.stringify(JSON.parse(j.stdout || j.stderr))).toContain("language 'go' is not installed");
  });

  it('the project config names the pack: a scan reads it without --lang', () => {
    const repo = project();
    fs.writeFileSync(path.join(repo, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', `path:${TOY}`] }));
    const r = runCli(['find', 'clamp', '--repo', repo, '--json'], { env, timeout: SPAWN_TIMEOUT_MS });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('util.toy');
  });
});
