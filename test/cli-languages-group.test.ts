import { spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { lockEntryFor, verifyCachedPack } from '../src/languages/packs/npm';
import { missingLanguageProblem } from '../src/languages/packs/loader';
import { readPackLock } from '../src/languages/packs/lock';
import {
  applyLanguageChange, LanguagePackError, planAddLanguage, planRemoveLanguage, setConfigLanguages, textDiff, TRUST_NOTICE,
} from '../src/services/languagePacks';
import { FakeRegistry, sri, toyTgz } from './helpers/fakeNpmRegistry';
import { projectRepo } from './helpers/tmp';
import { CLI_JS, PROJECT_ROOT, SPAWN_TIMEOUT_MS } from './helpers/runCli';

// Phase 39 LP-5 (b1058): `c4mp languages list | add | remove | check` and the bare self-test, through the built CLI
// (async child processes: the fake npm registry lives in this process, port 0 on 127.0.0.1) and, for the rollback and
// the size cap, through the service. Everything under a temp folder of its own: C4MP_USER_DIR, HOME and C4MP_PACK_CACHE
// point there, never at the real home folder.

const NAME = '@c4mp/lang-toy';
const TOY = path.join(PROJECT_ROOT, 'test', 'fixtures', 'packs', 'toy');
const TOY_PROJECT = path.join(PROJECT_ROOT, 'test', 'fixtures', 'packs', 'toy-project');
const PACK_PYTHON = path.join(PROJECT_ROOT, 'packs', 'python');
const TOKEN = 'SECRET-TOKEN-4711';
const PASSWORD = 'hunter2-password';

let reg: FakeRegistry;
let tmp: string;
let repo: string;
let cache: string;
let home: string;

beforeAll(async () => { reg = new FakeRegistry(); await reg.start(); });
afterAll(async () => { await reg.stop(); });
beforeEach(() => {
  reg.reset();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-lp5-'));
  repo = path.join(tmp, 'repo');
  cache = path.join(tmp, 'cache');
  home = path.join(tmp, 'home');
  projectRepo(repo);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(repo, '.c4mp', '.gitignore'), '# as c4mp init writes it\n');
  fs.writeFileSync(path.join(repo, '.c4mp', 'config.json'), '{\n  "languages": ["typescript"],\n  "ignore": ["dist"],\n  "failOn": "none"\n}\n');
  fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
  reg.addVersion(NAME, '0.1.0', toyTgz());
  reg.setTag(NAME, 'latest', '0.1.0');
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

interface Ran { status: number | null; stdout: string; stderr: string }

function run(args: string[], env: Record<string, string | undefined> = {}, cwd: string = repo): Promise<Ran> {
  const full: NodeJS.ProcessEnv = {
    ...process.env, C4MP_USER_DIR: home, HOME: home, C4MP_PACK_CACHE: cache, C4MP_REGISTRY: reg.base, C4MP_NO_NOTES: '1',
    C4MP_OFFLINE: undefined, C4MP_REGISTRY_TOKEN: undefined, C4MP_BUILTIN_LANGUAGES: undefined, C4MP_LANGUAGES: undefined, ...env,
  };
  for (const k of Object.keys(full)) if (full[k] === undefined) delete full[k];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_JS, ...args], { cwd, env: full });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

/** Relative path -> sha256 of every file under `root`. */
function hashTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else out[r] = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, r))).digest('hex');
    }
  };
  walk('');
  return out;
}
const changedFiles = (a: Record<string, string>, b: Record<string, string>): string[] =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();

const cfgFile = (): string => path.join(repo, '.c4mp', 'config.json');
const lockFile = (): string => path.join(repo, '.c4mp', 'languages.lock.json');
const config = (): any => JSON.parse(fs.readFileSync(cfgFile(), 'utf8'));
const lock = (): any => JSON.parse(fs.readFileSync(lockFile(), 'utf8'));
const json = (r: Ran): any => JSON.parse(r.stdout);
const packDir = (v = '0.1.0'): string => path.join(cache, '@c4mp', 'lang-toy', v);
const T = SPAWN_TIMEOUT_MS;

async function addToy(extra: string[] = []): Promise<Ran> {
  const r = await run(['languages', 'add', 'toy', '--repo', repo, '--yes', ...extra]);
  expect(r.status).toBe(0);
  return r;
}

describe('bare `c4mp languages` stays the self-test', () => {
  it('prints the machine lines and ALL PASS; --json is the check object; extra words are a usage error', async () => {
    const r = await run(['languages']);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^platform: /m);
    expect(r.stdout.trimEnd().split('\n').pop()).toBe('ALL PASS');
    const j = await run(['languages', '--json']);
    expect(Object.keys(json(j))).toEqual(['node', 'platform', 'arch', 'abi', 'treeSitter', 'languages', 'grammars', 'ok']);
    const x = await run(['languages', 'extra']);
    expect(x.status).toBe(1);
    expect(x.stdout).toBe('');
    expect(x.stderr).toContain("unknown command 'extra' for 'c4mp languages'");
    const two = await run(['languages', 'a', 'b', '--json']);
    expect(two.status).toBe(1);
    expect(json(two)).toMatchObject({ ok: false, command: 'languages', error: { code: 'invalid' } });
    expect(json(two).error.message).toContain('too many arguments');
  }, T);

  it('--help lists the four subcommands', async () => {
    const r = await run(['languages', '--help']);
    expect(r.status).toBe(0);
    for (const sub of ['list', 'add', 'remove', 'check']) expect(r.stdout).toMatch(new RegExp(`^  ${sub}[ \\[]`, 'm'));
  }, T);
});

describe('languages add', () => {
  it('dry run: prints the pack and the diff, writes nothing in the project (hash before and after)', async () => {
    const before = hashTree(repo);
    const r = await run(['languages', 'add', 'toy', '--repo', repo]);
    expect(r.status).toBe(0);
    expect(hashTree(repo)).toEqual(before);
    expect(fs.existsSync(lockFile())).toBe(false);
    for (const want of [
      `pack:      ${NAME} 0.1.0  (npm)`, 'integrity: sha512-', 'languages: toy', 'grammar:   python  sha256 c9e846584468', 'engines:   c4mp >=0.11.0',
      'config entry: toy', '+   "languages": ["typescript", "toy"],', '+++ .c4mp/languages.lock.json', 'dry run: nothing written. Add --yes to apply.',
    ]) expect(r.stdout).toContain(want);
    expect(r.stdout).toContain(TRUST_NOTICE[0]);
    expect(r.stdout).toContain('runs with your user rights');
    expect(r.stdout).toMatch(/size:\s+\d+ KB unpacked/);
    expect(r.stdout).toContain(`downloaded from ${reg.base} into the cache`);
    expect(fs.existsSync(packDir())).toBe(true);   // the cache (outside the project) is filled so the pack can be shown
  }, T);

  it('dry run --json: the write envelope with dryRun true and written false', async () => {
    const r = await run(['languages', 'add', 'toy', '--repo', repo, '--json']);
    expect(r.status).toBe(0);
    const j = json(r);
    expect(j).toMatchObject({ ok: true, command: 'languages add', dryRun: true, written: false, file: '.c4mp/config.json', error: null, entry: 'toy', update: null });
    expect(j.files).toEqual(['.c4mp/config.json', '.c4mp/languages.lock.json']);
    expect(j.pack).toMatchObject({ name: NAME, version: '0.1.0', source: 'npm', languages: ['toy'], engines: { c4mp: '>=0.11.0' }, fromCache: false });
    expect(j.pack.integrity).toBe(sri(toyTgz()));
    expect(j.pack.grammars).toEqual([{ name: 'python', sha256: 'c9e846584468ad3cc35cd69629df32b77c896b27df562c0a7dbb31165a78e50d' }]);
    expect(j.trust).toContain('runs with your user rights');
    expect(j.changes.join('\n')).toContain('"languages": ["typescript", "toy"]');
  }, T);

  it('--yes writes exactly the config and the lock; other config keys keep their order and layout', async () => {
    const before = hashTree(repo);
    const r = await addToy();
    expect(changedFiles(before, hashTree(repo))).toEqual(['.c4mp/config.json', '.c4mp/languages.lock.json']);
    expect(r.stdout).toContain('written: .c4mp/config.json, .c4mp/languages.lock.json');
    expect(fs.readFileSync(cfgFile(), 'utf8')).toBe('{\n  "languages": ["typescript", "toy"],\n  "ignore": ["dist"],\n  "failOn": "none"\n}\n');
    const fetched = verifyCachedPack(packDir());
    expect(lock()).toEqual({ lockVersion: 1, languages: { toy: lockEntryFor(fetched) } });
    expect(lock().languages.toy).toEqual({
      pack: NAME, version: '0.1.0', source: 'npm', integrity: sri(toyTgz()),
      grammars: { python: 'c9e846584468ad3cc35cd69629df32b77c896b27df562c0a7dbb31165a78e50d' },
    });
    expect(readPackLock(lockFile())).not.toBeNull();
  }, T);

  it('--yes --json: written true; a scan then loads the pack from the cache under the lock', async () => {
    const j = json(await run(['languages', 'add', 'toy', '--repo', repo, '--yes', '--json']));
    expect(j).toMatchObject({ ok: true, dryRun: false, written: true, error: null });
    fs.cpSync(TOY_PROJECT, path.join(repo, 'src'), { recursive: true });
    const out = await run(['outline', 'src/shapes.toy', '--repo', repo, '--json']);
    expect(out.status).toBe(0);
    expect(out.stdout).toContain('"Shape.area"');
  }, T);

  it('is idempotent: adding the same pack again changes nothing', async () => {
    await addToy();
    const before = hashTree(repo);
    const again = await run(['languages', 'add', 'toy', '--repo', repo, '--yes']);
    expect(again.status).toBe(0);
    expect(again.stdout).toContain('nothing to change');
    expect(again.stdout).not.toContain('written:');
    expect(hashTree(repo)).toEqual(before);
    const j = json(await run(['languages', 'add', 'toy', '--repo', repo, '--yes', '--json']));
    expect(j).toMatchObject({ ok: true, written: false, dryRun: false });
    expect(hashTree(repo)).toEqual(before);
  }, T);

  it('an already locked pack whose config entry is gone: only the config is written', async () => {
    await addToy();
    fs.writeFileSync(cfgFile(), '{\n  "languages": ["typescript"],\n  "ignore": ["dist"],\n  "failOn": "none"\n}\n');
    const before = hashTree(repo);
    await addToy();
    expect(changedFiles(before, hashTree(repo))).toEqual(['.c4mp/config.json']);
    expect(config().languages).toEqual(['typescript', 'toy']);
  }, T);

  it('a changed version: shows old -> new, the lock moves, the config entry stays', async () => {
    await addToy();
    reg.addVersion(NAME, '0.2.0', toyTgz({ version: '0.2.0' }));
    reg.setTag(NAME, 'latest', '0.2.0');
    const before = hashTree(repo);
    const dry = await run(['languages', 'add', 'toy', '--repo', repo]);
    expect(dry.stdout).toContain(`update:    ${NAME} 0.1.0 (npm) -> 0.2.0 (npm)`);
    expect(dry.stdout).toContain('-       "version": "0.1.0"');
    expect(dry.stdout).toContain('+       "version": "0.2.0"');
    expect(hashTree(repo)).toEqual(before);
    const j = json(await run(['languages', 'add', 'toy', '--repo', repo, '--yes', '--json']));
    expect(j.update).toEqual({ from: '0.1.0 (npm)', to: '0.2.0 (npm)' });
    expect(changedFiles(before, hashTree(repo))).toEqual(['.c4mp/languages.lock.json']);
    expect(lock().languages.toy.version).toBe('0.2.0');
    expect(lock().languages.toy.integrity).toBe(sri(toyTgz({ version: '0.2.0' })));
  }, T);

  it('a range in the spec is kept in the config entry and picks the highest match', async () => {
    reg.addVersion(NAME, '0.1.5', toyTgz({ version: '0.1.5' }));
    reg.addVersion(NAME, '0.3.0', toyTgz({ version: '0.3.0' }));
    await run(['languages', 'add', 'toy@^0.1.0', '--repo', repo, '--yes']);
    expect(config().languages).toEqual(['typescript', 'toy@^0.1.0']);
    expect(lock().languages.toy.version).toBe('0.1.5');
    // an npm: spec for the same pack replaces that entry, in place
    await run(['languages', 'add', `npm:${NAME}@0.1.0`, '--repo', repo, '--yes']);
    expect(config().languages).toEqual(['typescript', `npm:${NAME}@0.1.0`]);
    expect(lock().languages.toy.version).toBe('0.1.0');
  }, T);

  it('a path pack: lock source path:<folder>, no integrity, no code run; remove undoes it', async () => {
    fs.cpSync(TOY, path.join(repo, 'packs', 'toy'), { recursive: true, dereference: true });
    const r = await run(['languages', 'add', 'path:packs/toy', '--repo', repo, '--yes']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('fetch:     nothing (local folder');
    expect(config().languages).toEqual(['typescript', 'path:packs/toy']);
    expect(lock().languages.toy).toEqual({
      pack: NAME, version: '0.1.0', source: 'path:packs/toy', grammars: { python: 'c9e846584468ad3cc35cd69629df32b77c896b27df562c0a7dbb31165a78e50d' },
    });
    expect(reg.requests).toEqual([]);
    const rm = await run(['languages', 'remove', 'toy', '--repo', repo, '--yes']);
    expect(rm.status).toBe(0);
    expect(config().languages).toEqual(['typescript']);
    expect(fs.existsSync(lockFile())).toBe(false);
    expect(fs.existsSync(path.join(repo, 'packs', 'toy'))).toBe(true);   // the pack folder itself is the user's: kept
  }, T);

  it('the real python pack by path: LP-9a accepted while python is built in, and it replaces the built-in copy', async () => {
    fs.writeFileSync(cfgFile(), '{\n  "languages": ["typescript", "python"]\n}\n');
    fs.writeFileSync(path.join(repo, 'app.py'), 'def main():\n    return 1\n');
    const ok = await run(['languages', 'add', `path:${PACK_PYTHON}`, '--repo', repo, '--yes', '--json']);
    expect(json(ok)).toMatchObject({ ok: true, written: true, warnings: [expect.stringContaining('outside the project')] });
    // The bare `python` entry is replaced in place by the pack entry; the lock pins the pack.
    expect(config().languages).toEqual(['typescript', expect.stringMatching(/^path:.*packs\/python$/)]);
    expect(lock().languages.python).toMatchObject({ pack: '@c4mp/lang-python', source: expect.stringMatching(/^path:/) });
    const list = json(await run(['languages', 'list', '--repo', repo, '--json']));
    expect(list.languages.filter((l: any) => l.id === 'python')).toEqual([
      expect.objectContaining({ source: 'path', pack: '@c4mp/lang-python', status: 'loaded' }),
    ]);
    // A scan reads python with the pack: no transition note for it (notes on).
    const scan = await run(['outline', 'app.py', '--repo', repo], { C4MP_NO_NOTES: '' });
    expect(scan.status).toBe(0);
    expect(scan.stdout).toContain('main');
    expect(scan.stderr).not.toContain('moves to a language pack');
    const check = await run(['languages', 'check', '--repo', repo]);
    expect(check.stdout).toContain('PASS @c4mp/lang-python 0.1.0 (path; python)');
    expect(check.status).toBe(0);
  }, T);

  it('the real python pack by path is still added when the parity env leaves the built-in out', async () => {
    const ok = await run(['languages', 'add', `path:${PACK_PYTHON}`, '--repo', repo, '--yes', '--json'], { C4MP_BUILTIN_LANGUAGES: 'typescript' });
    expect(json(ok)).toMatchObject({ ok: true, written: true, warnings: [expect.stringContaining('outside the project')] });
    expect(lock().languages.python.pack).toBe('@c4mp/lang-python');
    const check = await run(['languages', 'check', '--repo', repo], { C4MP_BUILTIN_LANGUAGES: 'typescript' });
    expect(check.stdout).toContain('PASS @c4mp/lang-python 0.1.0 (path; python)');
    expect(check.status).toBe(0);
  }, T);
});

describe('LP-9a (b1200) transition release: the six built-in languages move to packs', () => {
  it('`languages add python` (a built-in id that moves) is not refused: it plans the @c4mp/lang-python pack', async () => {
    reg.addVersion('@c4mp/lang-python', '0.1.0', toyTgz({ edit: (m) => { m.name = '@c4mp/lang-python'; m.languages = ['python']; } }));
    reg.setTag('@c4mp/lang-python', 'latest', '0.1.0');
    fs.writeFileSync(cfgFile(), '{\n  "languages": ["typescript", "python"]\n}\n');
    const r = await run(['languages', 'add', 'python', '--repo', repo, '--json']);
    expect(r.status).toBe(0);
    expect(json(r)).toMatchObject({ ok: true, dryRun: true, written: false });
    expect(r.stdout).toContain('@c4mp/lang-python');
  }, T);

  it('languages list marks each moving built-in language "built-in (moving to a pack)"; typescript stays "built in"', async () => {
    const r = await run(['languages', 'list', '--repo', repo]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^typescript {2}builtin {2}built in\s+loaded {2}\.ts /m);
    for (const id of ['python', 'rust', 'csharp', 'php', 'cpp', 'swift']) {
      expect(r.stdout).toMatch(new RegExp(`^${id}\\s+builtin\\s+built-in \\(moving to a pack\\)\\s+loaded`, 'm'));
    }
    const j = json(await run(['languages', 'list', '--repo', repo, '--json']));
    expect(j.languages.filter((l: any) => l.movesToPack).map((l: any) => l.id)).toEqual(['python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
    expect(j.languages.find((l: any) => l.id === 'typescript').movesToPack).toBeUndefined();
  }, T);

  it('a scan with built-in python and rust prints one note per language on stderr; silent with --json and C4MP_NO_NOTES=1', async () => {
    fs.writeFileSync(cfgFile(), '{\n  "languages": ["typescript", "python", "rust"]\n}\n');
    fs.writeFileSync(path.join(repo, 'app.py'), 'def main():\n    return 1\n');
    fs.writeFileSync(path.join(repo, 'lib.rs'), 'pub fn run() {}\n');
    const r = await run(['outline', 'app.py', '--repo', repo], { C4MP_NO_NOTES: '' });
    expect(r.status).toBe(0);
    const notes = r.stderr.split('\n').filter((l) => l.includes('moves to a language pack'));
    expect(notes).toEqual([
      'python works as before in this release and moves to a language pack in a later release: nothing to do now',
      'rust works as before in this release and moves to a language pack in a later release: nothing to do now',
    ]);
    expect(r.stdout).not.toContain('moves to a language pack');
    const quiet = await run(['outline', 'app.py', '--repo', repo, '--json'], { C4MP_NO_NOTES: '' });
    expect(quiet.status).toBe(0);
    expect(quiet.stderr).not.toContain('moves to a language pack');
    const off = await run(['outline', 'app.py', '--repo', repo], { C4MP_NO_NOTES: '1' });
    expect(off.stderr).not.toContain('moves to a language pack');
  }, T);
});

describe('languages add: refusals leave config and lock as they were', () => {
  async function refused(args: string[], env: Record<string, string | undefined> = {}): Promise<any> {
    const before = hashTree(repo);
    const r = await run(['languages', 'add', ...args, '--repo', repo, '--yes', '--json'], env);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe('');
    expect(hashTree(repo)).toEqual(before);
    const j = json(r);
    expect(j).toMatchObject({ ok: false, command: 'languages add', dryRun: false, written: false });
    return j;
  }

  it('a pack whose integrity differs from the registry (fails midway: nothing stored, nothing written)', async () => {
    reg.reset();
    reg.addVersion(NAME, '0.1.0', toyTgz(), { integrity: sri(Buffer.from('something else')) });
    reg.setTag(NAME, 'latest', '0.1.0');
    const j = await refused(['toy']);
    expect(j.error.message).toContain('does not match the integrity');
    expect(fs.existsSync(packDir())).toBe(false);
  }, T);

  it('a pack that declares a built-in id that stays built in (the package is fetched, nothing is written)', async () => {
    reg.addVersion(NAME, '0.2.0', toyTgz({ version: '0.2.0', edit: (m) => { m.languages = ['typescript']; } }));
    const j = await refused([`npm:${NAME}@0.2.0`]);
    expect(j.error.message).toContain(`pack ${NAME} 0.2.0 refused`);
    expect(j.error.reasons).toEqual(["it declares 'typescript', which is a built-in language of this c4mp"]);
  }, T);

  it('a built-in id that stays built in as the spec is refused before any request', async () => {
    const j = await refused(['typescript']);
    expect(j.error.message).toBe("'typescript' is built in: nothing to add");
    expect(reg.requests).toEqual([]);
  }, T);

  it('an id another pack already has in the lock', async () => {
    fs.writeFileSync(lockFile(), JSON.stringify({
      lockVersion: 1,
      languages: { toy: { pack: '@acme/lang-toy', version: '1.0.0', source: 'npm', integrity: sri(Buffer.from('x')), grammars: {} } },
    }));
    const j = await refused(['toy']);
    expect(j.error.reasons[0]).toContain("two packs declare 'toy': @acme/lang-toy 1.0.0 (npm) is locked for it and @c4mp/lang-toy 0.1.0 (toy) would be too");
  }, T);

  it('an engines.c4mp this version does not satisfy', async () => {
    reg.reset();
    reg.addVersion(NAME, '0.1.0', toyTgz({ edit: (m) => { m.engines = { c4mp: '>=99.0.0' }; } }));
    reg.setTag(NAME, 'latest', '0.1.0');
    const j = await refused(['toy']);
    expect(j.error.message).toContain('needs c4mp >=99.0.0');
    expect(fs.existsSync(packDir())).toBe(false);
  }, T);

  it('a package the registry does not have, and a bad spec', async () => {
    expect((await refused(['nosuch'])).error.message).toContain('cannot add nosuch:');
    expect((await refused(['Not Valid!'])).error.message).toContain("'Not Valid!' is not a pack spec");
    expect((await refused(['path:nowhere'])).error.message).toContain('pack folder not found');
  }, T);

  it('offline with the pack not in the cache: refused naming the pack and the cache, no request made', async () => {
    const j = await refused(['toy', '--offline']);
    expect(j.error.message).toContain(`cannot add toy: pack ${NAME} is not in the cache (${path.join(cache, '@c4mp', 'lang-toy')}) and the network is off`);
    expect(j.error.reasons).toContain('code: offline-missing');
    expect(reg.requests).toEqual([]);
    const env = await refused(['toy'], { C4MP_OFFLINE: '1' });
    expect(env.error.message).toContain('the network is off');
    expect(reg.requests).toEqual([]);
  }, T);

  it('offline with the pack in the cache works (a dry run online filled it)', async () => {
    await run(['languages', 'add', 'toy', '--repo', repo]);
    const n = reg.requests.length;
    const r = await run(['languages', 'add', 'toy', '--repo', repo, '--yes', '--offline']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('from the cache (no download)');
    expect(reg.requests.length).toBe(n);
    expect(lock().languages.toy.pack).toBe(NAME);
  }, T);

  it('a missing spec, extra arguments, no project and an unreadable config', async () => {
    const none = await run(['languages', 'add', '--repo', repo, '--json']);
    expect(json(none)).toMatchObject({ ok: false, command: 'languages add', error: { code: 'invalid' } });
    expect(none.status).toBe(1);
    const extra = await run(['languages', 'add', 'toy', 'go', '--repo', repo, '--yes', '--json']);
    expect(extra.status).toBe(1);
    expect(json(extra).error.message).toContain("too many arguments for 'c4mp languages add': 'go'");
    expect(hashTree(repo)).not.toHaveProperty(['.c4mp/languages.lock.json']);
    const bare = path.join(tmp, 'bare');
    fs.mkdirSync(bare);
    const noProj = await run(['languages', 'add', 'toy', '--repo', bare, '--json']);
    expect(noProj.status).toBe(1);
    expect(json(noProj)).toMatchObject({ ok: false, error: { code: 'not-found' } });
    expect(json(noProj).error.message).toContain('no project here');
    fs.writeFileSync(cfgFile(), '{ "languages": [');
    const bad = await run(['languages', 'add', 'toy', '--repo', repo, '--yes', '--json']);
    expect(json(bad).error.message).toContain('.c4mp/config.json is not valid JSON');
    expect(fs.readFileSync(cfgFile(), 'utf8')).toBe('{ "languages": [');
  }, T);
});

describe('languages add: rollback and caps (service level)', () => {
  const npm = (): any => ({ registry: reg.base, cacheDir: cache, env: {}, note: () => undefined, timeoutMs: 5000 });

  it('a write that fails after the config was written puts the config back; the lock stays as it was', async () => {
    await run(['languages', 'add', 'toy', '--repo', repo, '--yes']);
    reg.addVersion(NAME, '0.2.0', toyTgz({ version: '0.2.0' }));
    reg.setTag(NAME, 'latest', '0.2.0');
    fs.writeFileSync(cfgFile(), '{\n  "languages": ["typescript"],\n  "failOn": "none"\n}\n');
    const before = hashTree(repo);
    const plan = await planAddLanguage(repo, 'toy', { npm: npm() });
    expect(plan.files.map((f) => path.basename(f.path))).toEqual(['config.json', 'languages.lock.json']);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const realFs = require('fs');
    const orig = realFs.renameSync;
    const spy = jest.spyOn(realFs, 'renameSync').mockImplementation(((from: string, to: string) => {
      if (String(to).endsWith('languages.lock.json')) throw Object.assign(new Error('disk says no'), { code: 'EIO' });
      return orig(from, to);
    }) as typeof realFs.renameSync);
    try {
      expect(() => applyLanguageChange(plan.project, plan.files)).toThrow(LanguagePackError);
      let message = '';
      try { applyLanguageChange(plan.project, plan.files); } catch (err) { message = (err as Error).message; }
      expect(message).toMatch(/^rolled back, config and lock are as they were/);
    } finally {
      spy.mockRestore();
    }
    expect(hashTree(repo)).toEqual(before);
  }, T);

  it('a file that changed between the dry run and the write: refused, nothing written', async () => {
    const plan = await planAddLanguage(repo, 'toy', { npm: npm() });
    fs.writeFileSync(cfgFile(), '{"languages":["typescript","rust"]}');
    const before = hashTree(repo);
    expect(() => applyLanguageChange(plan.project, plan.files)).toThrow(/changed while it was being prepared, nothing written/);
    expect(hashTree(repo)).toEqual(before);
  }, T);

  it('a tarball over the size cap is refused and nothing is stored', async () => {
    await expect(planAddLanguage(repo, 'toy', { npm: { ...npm(), maxTarballBytes: 100 } })).rejects.toThrow(/cannot add toy: .*the limit is 100/);
    expect(fs.existsSync(packDir())).toBe(false);
  }, T);

  it('remove plans: the last language and a built-in are refused', () => {
    fs.writeFileSync(cfgFile(), '{"languages":["toy"]}');
    fs.writeFileSync(lockFile(), JSON.stringify({ lockVersion: 1, languages: { toy: { pack: NAME, version: '0.1.0', source: 'npm', integrity: sri(Buffer.from('x')), grammars: {} } } }));
    expect(() => planRemoveLanguage(repo, 'toy')).toThrow("cannot remove 'toy': it is the last language in the config");
    expect(() => planRemoveLanguage(repo, 'typescript')).toThrow("'typescript' is built in");
  });
});

describe('languages list, check and remove', () => {
  it('list: built-in rows, then the pack with its source, version, grammars, extensions and status', async () => {
    await addToy();
    const r = await run(['languages', 'list', '--repo', repo]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^typescript {2}builtin {2}built in\s+loaded {2}\.ts /m);
    expect(r.stdout).toMatch(new RegExp(`^toy\\s+npm\\s+${NAME} 0\\.1\\.0\\s+loaded\\s+\\.toy$`, 'm'));
    expect(r.stdout).toContain('    grammar python sha256 c9e846584468');
    const j = json(await run(['languages', 'list', '--repo', repo, '--json']));
    expect(j).toMatchObject({ ok: true, command: 'languages list', configFile: '.c4mp/config.json', lockFile: '.c4mp/languages.lock.json' });
    const toy = j.languages.find((l: any) => l.id === 'toy');
    expect(toy).toMatchObject({
      source: 'npm', pack: NAME, version: '0.1.0', entry: 'toy', configured: true, locked: true, status: 'loaded', extensions: ['.toy'], integrity: sri(toyTgz()),
      grammars: [{ name: 'python', sha256: 'c9e846584468ad3cc35cd69629df32b77c896b27df562c0a7dbb31165a78e50d' }],
    });
    expect(j.languages.find((l: any) => l.id === 'typescript')).toMatchObject({ source: 'builtin', pack: null, status: 'loaded', configured: true });
  }, T);

  it('list statuses: not locked, missing from cache, failed; list never writes or downloads', async () => {
    fs.writeFileSync(cfgFile(), '{"languages":["typescript","toy","go"]}');
    let j = json(await run(['languages', 'list', '--repo', repo, '--json']));
    expect(j.languages.filter((l: any) => l.source !== 'builtin').map((l: any) => [l.id, l.status])).toEqual([['toy', 'not locked'], ['go', 'not locked']]);
    expect(j.languages.find((l: any) => l.id === 'go').reason).toBe(missingLanguageProblem('go'));
    await addToy();
    fs.rmSync(packDir(), { recursive: true, force: true });
    const n = reg.requests.length;
    j = json(await run(['languages', 'list', '--repo', repo, '--json']));
    const toy = j.languages.find((l: any) => l.id === 'toy');
    expect(toy.status).toBe('missing from cache');
    expect(toy.reason).toContain(`pack ${NAME} 0.1.0 is not in the cache`);
    expect(reg.requests.length).toBe(n);
    expect(fs.existsSync(packDir())).toBe(false);
  }, T);

  it('check passes, then fails on a tampered cache with the reason per pack (exit 1, one JSON object)', async () => {
    await addToy();
    const ok = await run(['languages', 'check', '--repo', repo]);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain(`PASS ${NAME} 0.1.0 (npm; toy)`);
    expect(ok.stdout.trimEnd().split('\n').pop()).toBe('ALL PASS');
    const index = path.join(packDir(), 'index.js');
    fs.chmodSync(index, 0o644);
    fs.appendFileSync(index, '\n// tampered\n');
    for (const args of [[], ['--offline']]) {
      const bad = await run(['languages', 'check', '--repo', repo, ...args]);
      expect(bad.status).toBe(1);
      expect(bad.stdout).toContain(`FAIL ${NAME} 0.1.0 (npm; toy): failed`);
      expect(bad.stdout).toContain('index.js was changed after it was unpacked');
      expect(bad.stdout.trimEnd().split('\n').pop()).toBe('1 pack(s) FAILED');
    }
    const j = await run(['languages', 'check', '--repo', repo, '--offline', '--json']);
    expect(j.status).toBe(1);
    expect(json(j)).toMatchObject({ ok: false, command: 'languages check', offline: true, packs: [{ pack: NAME, ok: false, status: 'failed' }] });
    expect(json(j).packs[0].problems[0]).toContain('was changed after it was unpacked');
    const list = json(await run(['languages', 'list', '--repo', repo, '--json']));
    expect(list.languages.find((l: any) => l.id === 'toy').status).toBe('failed');
  }, T);

  it('check: a grammar changed in the cache; a pack missing from the cache (offline: problem, online: downloaded again)', async () => {
    await addToy();
    const wasm = path.join(packDir(), 'grammars', 'python.wasm');
    fs.chmodSync(wasm, 0o644);
    fs.appendFileSync(wasm, 'x');
    const bad = json(await run(['languages', 'check', '--repo', repo, '--json']));
    expect(bad.packs[0].problems[0]).toContain('python.wasm was changed after it was unpacked');
    fs.rmSync(packDir(), { recursive: true, force: true });
    const off = await run(['languages', 'check', '--repo', repo, '--offline']);
    expect(off.status).toBe(1);
    expect(off.stdout).toContain('missing from cache');
    expect(off.stdout).toContain(`pack ${NAME} 0.1.0 is not in the cache`);
    expect(reg.tarballRequests).toBe(1);
    const on = await run(['languages', 'check', '--repo', repo]);
    expect(on.status).toBe(0);
    expect(reg.tarballRequests).toBe(2);
  }, T);

  it('check: a lock that no longer matches the pack in the cache, and a config entry that is not locked', async () => {
    await addToy();
    const l = lock();
    l.languages.toy.integrity = sri(Buffer.from('another package'));
    fs.writeFileSync(lockFile(), JSON.stringify(l, null, 2));
    const bad = await run(['languages', 'check', '--repo', repo, '--offline']);
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain("the cached copy's integrity differs from the lock file");
    fs.rmSync(lockFile());
    const unlocked = await run(['languages', 'check', '--repo', repo, '--offline', '--json']);
    expect(unlocked.status).toBe(1);
    expect(json(unlocked).packs[0]).toMatchObject({ ok: false, status: 'not locked' });
  }, T);

  it('check with no packs: ALL PASS; a locked pack the config no longer names is reported but not a failure', async () => {
    const none = await run(['languages', 'check', '--repo', repo]);
    expect(none.status).toBe(0);
    expect(none.stdout).toContain('no language packs in this project');
    await addToy();
    fs.writeFileSync(cfgFile(), '{"languages":["typescript"]}');
    const r = await run(['languages', 'check', '--repo', repo]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`PASS ${NAME} 0.1.0 (npm; toy) - locked, not in the config languages`);
  }, T);

  it('remove: dry run first, then --yes drops the config entry and the lock entry and keeps the cache; list no longer shows it', async () => {
    await addToy();
    const before = hashTree(repo);
    const dry = await run(['languages', 'remove', 'toy', '--repo', repo]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain('dry run: nothing written. Add --yes to apply.');
    expect(dry.stdout).toContain('cache:     kept');
    expect(hashTree(repo)).toEqual(before);
    const j = json(await run(['languages', 'remove', 'toy', '--repo', repo, '--yes', '--json']));
    expect(j).toMatchObject({ ok: true, command: 'languages remove', dryRun: false, written: true, pack: NAME, languages: ['toy'], entries: ['toy'], error: null });
    expect(changedFiles(before, hashTree(repo))).toEqual(['.c4mp/config.json', '.c4mp/languages.lock.json']);
    expect(config()).toEqual({ languages: ['typescript'], ignore: ['dist'], failOn: 'none' });
    expect(fs.existsSync(lockFile())).toBe(false);
    expect(fs.existsSync(packDir())).toBe(true);
    const list = json(await run(['languages', 'list', '--repo', repo, '--json']));
    expect(list.languages.map((l: any) => l.id)).not.toContain('toy');
    const again = await run(['languages', 'remove', 'toy', '--repo', repo, '--yes', '--json']);
    expect(again.status).toBe(1);
    expect(json(again).error).toMatchObject({ code: 'not-found', message: "no language pack 'toy' in this project's config or lock" });
  }, T);

  it('remove keeps the other packs of the lock', async () => {
    await addToy();
    const l = lock();
    l.languages.other = { pack: '@acme/lang-other', version: '1.0.0', source: 'npm', integrity: sri(Buffer.from('o')), grammars: {} };
    fs.writeFileSync(lockFile(), JSON.stringify(l, null, 2));
    fs.writeFileSync(cfgFile(), '{"languages":["typescript","toy","other"]}');
    await run(['languages', 'remove', 'toy', '--repo', repo, '--yes']);
    expect(config().languages).toEqual(['typescript', 'other']);
    expect(Object.keys(lock().languages)).toEqual(['other']);
  }, T);

  it('remove refuses a built-in language (even one the config names) and the last language', async () => {
    const ts = await run(['languages', 'remove', 'typescript', '--repo', repo, '--yes', '--json']);
    expect(ts.status).toBe(1);
    expect(json(ts).error.message).toBe("'typescript' is built in: it is not a pack and cannot be removed");
    fs.writeFileSync(cfgFile(), '{"languages":["toy"]}');
    await run(['languages', 'add', 'toy', '--repo', repo, '--yes']);
    const last = await run(['languages', 'remove', 'toy', '--repo', repo, '--yes', '--json']);
    expect(last.status).toBe(1);
    expect(json(last).error.message).toBe("cannot remove 'toy': it is the last language in the config");
    expect(config().languages).toEqual(['toy']);
  }, T);
});

describe('--json prints exactly one object on every error path; no secret reaches any output', () => {
  it('every failing call: one JSON object on stdout, nothing on stderr, exit 1, ok false', async () => {
    const calls: string[][] = [
      ['languages', 'add', '--json'],
      ['languages', 'add', 'toy', 'extra', '--json'],
      ['languages', 'add', 'Not Valid!', '--json'],
      ['languages', 'add', 'nosuch', '--yes', '--json'],
      ['languages', 'add', 'python', '--yes', '--json'],
      ['languages', 'add', 'toy', '--offline', '--yes', '--json'],
      ['languages', 'add', 'path:missing', '--yes', '--json'],
      ['languages', 'remove', '--json'],
      ['languages', 'remove', 'typescript', '--json'],
      ['languages', 'remove', 'nosuch', '--yes', '--json'],
      ['languages', 'remove', 'a', 'b', '--json'],
      ['languages', 'list', 'extra', '--json'],
      ['languages', 'check', 'extra', '--json'],
      ['languages', 'list', '--repo', path.join(tmp, 'no-such-folder'), '--json'],
      ['languages', 'add', 'toy', '--repo', path.join(tmp, 'no-such-folder'), '--json'],
    ];
    for (const args of calls) {
      const r = await run(args.includes('--repo') ? args : [...args, '--repo', repo]);
      const label = args.join(' ');
      expect({ label, status: r.status, stderr: r.stderr }).toEqual({ label, status: 1, stderr: '' });
      const j = JSON.parse(r.stdout);
      expect({ label, ok: j.ok, hasError: typeof j.error === 'object' && j.error !== null && typeof j.error.message === 'string' }).toEqual({ label, ok: false, hasError: true });
    }
    const bogus = await run(['languages', 'bogus', '--json']);
    expect(bogus.status).toBe(1);
    expect(bogus.stderr).toBe('');
    expect(json(bogus)).toMatchObject({ ok: false, command: 'languages' });
    // a list and a check over a config that cannot be read are errors too
    fs.writeFileSync(cfgFile(), '{ nope');
    for (const sub of ['list', 'check']) {
      const r = await run(['languages', sub, '--repo', repo, '--json']);
      expect(r.status).toBe(1);
      expect(json(r)).toMatchObject({ ok: false, command: `languages ${sub}` });
    }
  }, 4 * T);

  it('the registry token and a password in the registry URL appear in no output, config, lock or cache', async () => {
    const outputs: string[] = [];
    const env = { C4MP_REGISTRY_TOKEN: TOKEN };
    const take = (r: Ran): void => { outputs.push(r.stdout, r.stderr); };
    take(await run(['languages', 'add', 'toy', '--repo', repo, '--json'], env));
    take(await run(['languages', 'add', 'toy', '--repo', repo, '--yes'], env));
    take(await run(['languages', 'add', 'nosuch', '--repo', repo, '--yes', '--json'], env));
    take(await run(['languages', 'list', '--repo', repo, '--json'], env));
    take(await run(['languages', 'check', '--repo', repo, '--json'], env));
    take(await run(['languages', 'add', 'toy', '--repo', repo, '--yes', '--offline'], env));
    const withPassword = reg.base.replace('http://', `http://user:${PASSWORD}@`);
    const creds = await run(['languages', 'add', 'toy', '--repo', repo, '--yes', '--json'], { C4MP_REGISTRY: withPassword, C4MP_REGISTRY_TOKEN: TOKEN });
    take(creds);
    expect(creds.status).toBe(1);
    expect(json(creds).ok).toBe(false);
    expect(reg.requests.some((q) => q.authorization === `Bearer ${TOKEN}`)).toBe(true);   // the token was used...
    const all = outputs.join('\n') + fs.readFileSync(cfgFile(), 'utf8') + fs.readFileSync(lockFile(), 'utf8')
      + Object.values(hashTreeText(cache)).join('\n');
    expect(all).not.toContain(TOKEN);   // ...and shown nowhere
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain('Bearer');
  }, 3 * T);
});

/** The text of every small file under `root` (cache markers and manifests). */
function hashTreeText(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (!r.endsWith('.wasm')) out[r] = fs.readFileSync(path.join(root, r), 'utf8');
    }
  };
  if (fs.existsSync(root)) walk('');
  return out;
}

describe('config text and diff helpers', () => {
  it('setConfigLanguages keeps the layout, other keys and their order', () => {
    expect(setConfigLanguages('{"languages":["typescript"],"store":null}', ['typescript', 'go'])).toBe('{"languages":["typescript", "go"],"store":null}');
    expect(setConfigLanguages('{\n  "languages": [\n    "typescript",\n    "rust"\n  ],\n  "x": 1\n}\n', ['typescript', 'go']))
      .toBe('{\n  "languages": [\n    "typescript",\n    "go"\n  ],\n  "x": 1\n}\n');
    expect(setConfigLanguages('{\n  "x": 1\n}\n', ['typescript', 'go'])).toBe('{\n  "x": 1,\n  "languages": [\n    "typescript",\n    "go"\n  ]\n}\n');
    expect(setConfigLanguages(null, ['typescript', 'go'])).toBe('{\n  "languages": [\n    "typescript",\n    "go"\n  ]\n}\n');
  });

  it('textDiff shows only the changed lines with context; equal text gives no lines', () => {
    expect(textDiff('f', 'a\nb\nc\n', 'a\nb\nc\n')).toEqual([]);
    expect(textDiff('f', 'a\nb\nc\nd\ne\n', 'a\nb\nX\nd\ne\n')).toEqual(['--- f', '+++ f', '  a', '  b', '- c', '+ X', '  d', '  e']);
    expect(textDiff('f', null, 'a\n')).toEqual(['--- /dev/null', '+++ f', '+ a']);
    expect(textDiff('f', 'a\n', null)).toEqual(['--- f', '+++ /dev/null', '- a']);
  });
});
