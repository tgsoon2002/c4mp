import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import {
  cleanStaleTemps, fetchPackToCache, lockEntryFor, maxSatisfying, PackFetchError, parsePackSpec, redactUrl, redirectAllowed,
  registryUrl, resetNpmWarnings, resolvePackSpec, verifyCachedPack, type NpmOptions,
} from '../src/languages/packs/npm';
import { CACHE_MARKER_FILE, extractTarball, safeEntryPath, TarballError } from '../src/languages/packs/tarball';
import { packLockFile, writePackLock, type PackLock } from '../src/languages/packs/lock';
import { decidePackTrust, type PackTrustRequest } from '../src/languages/packs/trust';
import { buildTar, buildTgz, FakeRegistry, sri, toyTgz, type TarEntry } from './helpers/fakeNpmRegistry';

// Phase 39 LP-4b (b1057): the npm source, tested only against a fake registry on 127.0.0.1 (port 0).

const NAME = '@c4mp/lang-toy';
const PY_SHA = 'c9e846584468ad3cc35cd69629df32b77c896b27df562c0a7dbb31165a78e50d';
const TOKEN = 'SECRET-TOKEN-4711';

let reg: FakeRegistry;
let tmp: string;
let cache: string;
let notes: string[];
const downloads = (): string[] => notes.filter((n) => n.startsWith('downloading '));

beforeAll(async () => { reg = new FakeRegistry(); await reg.start(); });
afterAll(async () => { await reg.stop(); });
beforeEach(() => {
  reg.reset();
  resetNpmWarnings();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-npm-'));
  cache = path.join(tmp, 'cache');
  notes = [];
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const opts = (extra: NpmOptions = {}): NpmOptions => ({ registry: reg.base, cacheDir: cache, env: {}, note: (l) => notes.push(l), timeoutMs: 5000, ...extra });
const packDir = (v: string): string => path.join(cache, '@c4mp', 'lang-toy', v);

async function failure(p: Promise<unknown>): Promise<PackFetchError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(PackFetchError);
    return err as PackFetchError;
  }
  throw new Error('did not fail');
}

/** Every path under `root`, relative. */
function tree(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      out.push(r);
      if (e.isDirectory()) walk(r);
    }
  };
  walk('');
  return out.sort();
}

/** The cache holds no pack and no temp folder (a refusal leaves nothing behind). */
function expectCacheClean(): void {
  const left = fs.existsSync(cache) ? tree(cache).filter((p) => /(^|\/)\.tmp-|\/\d+\.\d+\.\d+/.test(p)) : [];
  expect(left).toEqual([]);
}

describe('specs, ranges, URLs', () => {
  it('parsePackSpec: <id>, <id>@<range>, npm:<pkg>@<range>, scoped names; bad ones refused', () => {
    expect(parsePackSpec('python')).toEqual({ name: '@c4mp/lang-python', range: null, id: 'python' });
    expect(parsePackSpec('python@^1.2.0')).toEqual({ name: '@c4mp/lang-python', range: '^1.2.0', id: 'python' });
    expect(parsePackSpec('npm:@acme/lang-x@1.0.0')).toEqual({ name: '@acme/lang-x', range: '1.0.0', id: null });
    expect(parsePackSpec('npm:plain')).toEqual({ name: 'plain', range: null, id: null });
    expect(parsePackSpec('@acme/y@latest')).toEqual({ name: '@acme/y', range: 'latest', id: null });
    for (const bad of ['', 'Py Thon', 'npm:../x', 'npm:@a/../b', 'npm:UPPER', 'python@', '/etc/passwd']) {
      expect(() => parsePackSpec(bad)).toThrow(PackFetchError);
    }
  });

  it('maxSatisfying: exact, ^, ~, >=, partial and * ranges; prereleases only when asked for', () => {
    const v = ['0.1.0', '0.1.5', '0.2.0', '1.0.0-beta.1', '1.0.0', '1.4.2', '2.0.0'];
    expect(maxSatisfying(v, '^0.1.0')).toBe('0.1.5');
    expect(maxSatisfying(v, '~0.1.0')).toBe('0.1.5');
    expect(maxSatisfying(v, '^1.0.0')).toBe('1.4.2');
    expect(maxSatisfying(v, '1.x')).toBe('1.4.2');
    expect(maxSatisfying(v, '1')).toBe('1.4.2');
    expect(maxSatisfying(v, '1.4')).toBe('1.4.2');
    expect(maxSatisfying(v, '>=0.2.0')).toBe('2.0.0');
    expect(maxSatisfying(v, '*')).toBe('2.0.0');
    expect(maxSatisfying(v, '0.2.0')).toBe('0.2.0');
    expect(maxSatisfying(v, '1.0.0-beta.1')).toBe('1.0.0-beta.1');
    expect(maxSatisfying(v, '^3.0.0')).toBeNull();
    expect(maxSatisfying(['1.0.0-beta.1'], '*')).toBeNull();
    expect(() => maxSatisfying(v, '^1 || ^2')).toThrow(/not supported/);
  });

  it('registryUrl: option, C4MP_REGISTRY, npm_config_registry, default; credentials and non-URLs refused', () => {
    expect(registryUrl({ env: {} })).toBe('https://registry.npmjs.org/');
    expect(registryUrl({ env: { npm_config_registry: 'https://mirror.example/npm' } })).toBe('https://mirror.example/npm/');
    expect(registryUrl({ env: { npm_config_registry: 'https://a.example/', C4MP_REGISTRY: 'https://b.example/' } })).toBe('https://b.example/');
    expect(registryUrl({ registry: 'https://c.example/', env: { C4MP_REGISTRY: 'https://b.example/' } })).toBe('https://c.example/');
    const withPw = (): string => registryUrl({ env: { C4MP_REGISTRY: 'https://user:hunter2@mirror.example/' } });
    expect(withPw).toThrow(/must not contain a user name or password/);
    try { withPw(); } catch (err) { expect((err as Error).message).not.toContain('hunter2'); }
    expect(() => registryUrl({ env: { C4MP_REGISTRY: 'ftp://x/' } })).toThrow(/https/);
    expect(() => registryUrl({ env: { C4MP_REGISTRY: 'not a url' } })).toThrow(/not a URL/);
  });

  it('redactUrl drops credentials, query and fragment; redirectAllowed never goes from https to http', () => {
    expect(redactUrl('https://u:p@host.example:8443/a/b.tgz?token=abc#x')).toBe('https://host.example:8443/a/b.tgz');
    expect(redactUrl('nonsense')).toBe('<invalid url>');
    expect(redirectAllowed('https://a/x', 'https://b/y')).toBe(true);
    expect(redirectAllowed('https://a/x', 'http://b/y')).toBe(false);
    expect(redirectAllowed('http://a/x', 'https://b/y')).toBe(true);
    expect(redirectAllowed('https://a/x', 'file:///etc/passwd')).toBe(false);
  });
});

describe('resolvePackSpec and fetchPackToCache: the happy path', () => {
  beforeEach(() => {
    reg.addVersion(NAME, '0.1.0', toyTgz({ version: '0.1.0' }));
    reg.addVersion(NAME, '0.1.5', toyTgz({ version: '0.1.5' }));
    reg.addVersion(NAME, '0.2.0', toyTgz({ version: '0.2.0' }));
    reg.addVersion(NAME, '1.0.0-beta.1', toyTgz({ version: '1.0.0-beta.1' }));
    reg.addVersion(NAME, '1.0.0', toyTgz({ version: '1.0.0' }));
    reg.setTag(NAME, 'latest', '0.2.0');
    reg.setTag(NAME, 'next', '1.0.0-beta.1');
  });

  it('range selection: ^, ~, >=, exact, dist-tag, no range (latest tag), prerelease only by exact or tag; no match is an error', async () => {
    const pick = async (spec: string): Promise<string> => (await resolvePackSpec(spec, opts())).version;
    expect(await pick(`npm:${NAME}@^0.1.0`)).toBe('0.1.5');
    expect(await pick(`npm:${NAME}@~0.1.0`)).toBe('0.1.5');
    expect(await pick(`npm:${NAME}@>=0.2.0`)).toBe('1.0.0');
    expect(await pick(`npm:${NAME}@0.1.0`)).toBe('0.1.0');
    expect(await pick(`npm:${NAME}@1.0.0-beta.1`)).toBe('1.0.0-beta.1');
    expect(await pick(`npm:${NAME}@next`)).toBe('1.0.0-beta.1');
    expect(await pick(`npm:${NAME}`)).toBe('0.2.0');   // the latest tag wins over the highest version
    expect(await pick(`npm:${NAME}@latest`)).toBe('0.2.0');
    const none = await failure(resolvePackSpec(`npm:${NAME}@^3.0.0`, opts()));
    expect(none.code).toBe('no-version');
    expect(none.message).toContain(`pack ${NAME}: no version matches ^3.0.0`);
    expect((await failure(resolvePackSpec(`npm:${NAME}@nosuchtag`, opts()))).code).toBe('no-version');
    const r = await resolvePackSpec(`npm:${NAME}@^0.1.0`, opts());
    expect(r.integrity).toMatch(/^sha512-/);
    expect(r.tarball).toBe(reg.base.replace(/\/$/, '') + reg.tarballPath(NAME, '0.1.5'));
    expect(fs.existsSync(cache)).toBe(false);   // resolving downloads nothing
    expect(reg.tarballRequests).toBe(0);
  });

  it('fetchPackToCache: downloads, verifies, unpacks into <cache>/<name>/<version>, writes the marker, notes one line', async () => {
    const got = await fetchPackToCache(`npm:${NAME}@^0.1.0`, opts());
    expect(got).toMatchObject({ name: NAME, version: '0.1.5', dir: packDir('0.1.5'), languages: ['toy'], grammars: { python: PY_SHA }, fromCache: false });
    expect(got.integrity).toBe(sri(toyTgz({ version: '0.1.5' })));
    expect(tree(packDir('0.1.5'))).toEqual([CACHE_MARKER_FILE, 'c4mp-pack.json', 'grammars', 'grammars/python.wasm', 'index.js']);
    expect(fs.statSync(path.join(packDir('0.1.5'), 'index.js')).mode & 0o222).toBe(0);   // read-only after unpack
    expect(tree(path.join(cache, '@c4mp', 'lang-toy'))).toEqual(['0.1.5', ...tree(packDir('0.1.5')).map((p) => `0.1.5/${p}`)].sort());   // no temp left
    expect(downloads()).toHaveLength(1);
    expect(downloads()[0]).toMatch(new RegExp(`^downloading ${NAME} 0\\.1\\.5 \\(\\d+ KB\\)$`));
    expect(verifyCachedPack(got.dir, { name: NAME, version: '0.1.5', integrity: got.integrity })).toMatchObject({ integrity: got.integrity });
  });

  it('a second fetch is served from the cache with no request; lockEntryFor gives the lock entry', async () => {
    const first = await fetchPackToCache(`npm:${NAME}@0.1.0`, opts());
    const before = reg.requests.length;
    const again = await fetchPackToCache({ name: NAME, version: '0.1.0', integrity: first.integrity }, opts());
    expect(again).toMatchObject({ dir: first.dir, fromCache: true });
    expect(reg.requests.length).toBe(before);
    expect(lockEntryFor(first)).toEqual({ pack: NAME, version: '0.1.0', source: 'npm', integrity: first.integrity, grammars: { python: PY_SHA } });
  });

  it('a redirect from the tarball URL to another path on the registry is followed', async () => {
    const tgz = toyTgz({ version: '0.1.0' });
    reg.addVersion('@c4mp/lang-redir', '0.1.0', toyTgz({ version: '0.1.0', edit: (m) => { m.name = '@c4mp/lang-redir'; } }), {
      handler: (_req, res) => { res.statusCode = 302; res.setHeader('location', '/cdn/real.tgz'); res.end(); },
    });
    const real = toyTgz({ version: '0.1.0', edit: (m) => { m.name = '@c4mp/lang-redir'; } });
    reg.route('/cdn/real.tgz', (_req, res) => { res.end(real); });
    const got = await fetchPackToCache('npm:@c4mp/lang-redir@0.1.0', opts());
    expect(got.version).toBe('0.1.0');
    expect(tgz.length).toBeGreaterThan(0);
  });

  it('the token goes to the registry origin only, never into a message; a non-HTTPS registry is warned about once', async () => {
    const seen: string[] = [];
    const env = { C4MP_REGISTRY_TOKEN: TOKEN };
    // The packument names the tarball on `localhost`: another origin than 127.0.0.1, so no token goes there.
    const port = new URL(reg.base).port;
    reg.addVersion(NAME, '0.1.0', toyTgz({ version: '0.1.0' }), { tarballUrl: `http://localhost:${port}/tarball-elsewhere.tgz` });
    reg.route('/tarball-elsewhere.tgz', (req, res) => { seen.push(String(req.headers.authorization)); res.end(toyTgz({ version: '0.1.0' })); });
    await fetchPackToCache(`npm:${NAME}@0.1.0`, opts({ env }));
    expect(reg.requests.find((r) => r.path === `/${NAME}`)?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen).toEqual(['undefined']);
    expect(notes.filter((n) => n.startsWith('warning:'))).toHaveLength(1);
    expect(notes.join('\n')).toContain('is not HTTPS');
    expect(notes.join('\n')).not.toContain(TOKEN);
  });
});

describe('integrity and size', () => {
  it('wrong integrity (the registry lies, or the bytes changed): refused, nothing stored', async () => {
    const tgz = toyTgz({ version: '0.1.0' });
    reg.addVersion(NAME, '0.1.0', tgz, { integrity: sri(Buffer.from('something else')) });
    const err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts()));
    expect(err.code).toBe('integrity');
    expect(err.message).toContain('does not match the integrity the registry gave');
    expectCacheClean();
    expect(fs.existsSync(packDir('0.1.0'))).toBe(false);
  });

  it('the lock\'s integrity wins over the registry\'s: a registry that changed the package after it was locked is refused', async () => {
    const original = toyTgz({ version: '0.1.0' });
    const changed = toyTgz({ version: '0.1.0', extra: [{ name: 'package/extra.txt', data: 'x' }] });
    reg.addVersion(NAME, '0.1.0', changed);   // consistent with itself, but not what the lock pinned
    const err = await failure(fetchPackToCache({ name: NAME, version: '0.1.0', integrity: sri(original), id: 'toy' }, opts()));
    expect(err.code).toBe('integrity');
    expect(err.message).toContain('differs from the lock file');
    expect(reg.tarballRequests).toBe(0);   // refused before the download
    expectCacheClean();
  });

  it('a packument without a sha512 (only sha1) is refused', async () => {
    reg.addVersion(NAME, '0.1.0', toyTgz({ version: '0.1.0' }), { integrity: 'sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=' });
    expect((await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts()))).code).toBe('bad-registry-data');
  });

  it('a truncated tarball: cut with a matching integrity, cut by the connection, cut under the claimed integrity', async () => {
    const tgz = toyTgz({ version: '0.1.0' });
    const cut = tgz.subarray(0, Math.floor(tgz.length / 2));
    // (1) the registry's integrity is that of the cut bytes: gunzip finds the end missing
    reg.addVersion(NAME, '0.1.0', cut);
    let err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts()));
    expect(err.code).toBe('unsafe-tarball');
    expect(err.message).toMatch(/not a complete gzip/);
    // (2) the connection breaks off after half of the declared length
    reg.reset();
    reg.addVersion(NAME, '0.1.0', tgz, { handler: (_req, res) => {
      res.setHeader('content-length', String(tgz.length));
      res.write(tgz.subarray(0, 100));
      setTimeout(() => res.destroy(), 20);
    } });
    err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts()));
    expect(['network', 'integrity']).toContain(err.code);
    // (3) the full integrity, half the bytes (chunked, no length)
    reg.reset();
    reg.addVersion(NAME, '0.1.0', tgz, { handler: (_req, res) => { res.end(cut); } });
    err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts()));
    expect(err.code).toBe('integrity');
    expectCacheClean();
  });

  it('an oversize tarball is refused by its declared length and, when streamed without one, by the bytes read', async () => {
    const big = toyTgz({ version: '0.1.0', extra: [{ name: 'package/noise.bin', data: Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7919) % 251)) }] });
    reg.addVersion(NAME, '0.1.0', big);
    let err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts({ maxTarballBytes: 1000 })));
    expect(err.code).toBe('too-large');
    reg.reset();
    reg.addVersion(NAME, '0.1.0', big, { handler: (_req, res) => { res.write(big.subarray(0, 2000)); res.end(big.subarray(2000)); } });
    err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts({ maxTarballBytes: 1000 })));
    expect(err.code).toBe('too-large');
    expectCacheClean();
  });
});

describe('hostile tarballs (the registry and the integrity are fine: the content is not)', () => {
  /** Serves `tgz` with its true integrity and expects the refusal; nothing may exist outside the cache or inside it. */
  async function refused(tgz: Buffer, rule: RegExp, extra: NpmOptions = {}): Promise<void> {
    reg.reset();
    reg.addVersion(NAME, '0.1.0', tgz);
    const err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts(extra)));
    expect(err.code).toBe('unsafe-tarball');
    expect(err.message).toMatch(rule);
    expect(err.message).toContain('nothing was stored');
    expectCacheClean();
    expect(fs.existsSync(packDir('0.1.0'))).toBe(false);
    // nothing outside the cache folder either: the temp area holds only the cache
    expect(fs.readdirSync(tmp)).toEqual(['cache']);
    expect(fs.existsSync(path.join(os.tmpdir(), 'pwned.txt'))).toBe(false);
  }
  const good = (): TarEntry[] => [
    { name: 'package/c4mp-pack.json', data: '{}' },
  ];

  it('../ in a path, however deep or hidden', async () => {
    await refused(buildTgz([...good(), { name: 'package/../../pwned.txt', data: 'x' }]), /'\.\.' in the path/);
    await refused(buildTgz([...good(), { name: '../pwned.txt', data: 'x' }]), /'\.\.' in the path/);
    await refused(buildTgz([...good(), { name: 'package/a/../../../pwned.txt', data: 'x' }]), /'\.\.' in the path/);
  });

  it('absolute paths, drive letters, backslashes, empty and dot segments', async () => {
    await refused(buildTgz([...good(), { name: '/tmp/pwned.txt', data: 'x' }]), /absolute path/);
    await refused(buildTgz([...good(), { name: 'C:/pwned.txt', data: 'x' }]), /absolute path/);
    await refused(buildTgz([...good(), { name: 'package\\..\\pwned.txt', data: 'x' }]), /backslash/);
    await refused(buildTgz([...good(), { name: 'package//x.txt', data: 'x' }]), /empty or '\.' segment/);
    await refused(buildTgz([...good(), { name: 'package/./x.txt', data: 'x' }]), /empty or '\.' segment/);
  });

  it('symlink and hard link entries, also one that would be followed by a later entry; devices', async () => {
    await refused(buildTgz([{ name: 'package/evil', type: '2', linkname: '/etc' }, { name: 'package/evil/passwd', data: 'x' }]), /symbolic link/);
    await refused(buildTgz([{ name: 'package/evil', type: '2', linkname: '../../..' }]), /symbolic link/);
    await refused(buildTgz([{ name: 'package/hard', type: '1', linkname: 'package/c4mp-pack.json' }]), /hard link/);
    await refused(buildTgz([{ name: 'package/dev', type: '3' }]), /entry type '3'/);
  });

  it('a file and a folder with one path, a path twice, the reserved marker name, a file outside package/', async () => {
    await refused(buildTgz([{ name: 'package/a', data: 'x' }, { name: 'package/a/b', data: 'y' }]), /a file and a folder/);
    await refused(buildTgz([{ name: 'package/a', data: 'x' }, { name: 'package/a', data: 'y' }]), /appears twice/);
    await refused(buildTgz([{ name: `package/${CACHE_MARKER_FILE}`, data: '{}' }]), /reserved name/);
    await refused(buildTgz([{ name: 'loose.txt', data: 'x' }]), /outside the package folder/);
  });

  it('a zip-bomb-like many-files tarball, and a few huge files', async () => {
    const many: TarEntry[] = [...good()];
    for (let i = 0; i < 3000; i++) many.push({ name: `package/f/${i}.txt`, data: 'x' });
    await refused(buildTgz(many), /more than 2000 entries/);
    await refused(buildTgz(many), /more than 50 entries/, { limits: { maxEntries: 50 } });
    // 3 MB of zeros gzips to a few KB; the caps are on what it unpacks to
    await refused(buildTgz([...good(), { name: 'package/zeros.bin', data: Buffer.alloc(3 * 1024 * 1024) }]), /more than 1048576 bytes/, { limits: { maxUnpackedBytes: 1024 * 1024 } });
    await refused(buildTgz([...good(), { name: 'package/a.bin', data: Buffer.alloc(600 * 1024, 1) }, { name: 'package/b.bin', data: Buffer.alloc(600 * 1024, 2) }]), /more than 1000000 bytes/, { limits: { maxUnpackedBytes: 1_000_000 } });
  });

  it('a manifest that is not a pack, or names another pack or version, and a wrong grammar hash', async () => {
    reg.addVersion(NAME, '0.1.0', buildTgz([{ name: 'package/readme.md', data: 'hi' }]));
    let err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts()));
    expect(err).toMatchObject({ code: 'bad-pack' });
    expect(err.message).toContain('not a language pack');
    reg.reset();
    reg.addVersion(NAME, '0.1.0', toyTgz({ version: '0.1.0', edit: (m) => { m.name = '@evil/lang-toy'; } }));
    err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts()));
    expect(err.message).toContain('says @evil/lang-toy 0.1.0');
    reg.reset();
    reg.addVersion(NAME, '0.1.0', toyTgz({ version: '0.9.9' }));
    err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts()));
    expect(err.message).toContain('says @c4mp/lang-toy 0.9.9');
    reg.reset();
    reg.addVersion(NAME, '0.1.0', toyTgz({ version: '0.1.0', edit: (m) => { m.grammars[0].sha256 = '0'.repeat(64); } }));
    err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts()));
    expect(err.message).toContain('grammar python.wasm: sha256 differs from c4mp-pack.json');
    reg.reset();
    reg.addVersion(NAME, '0.1.0', toyTgz({ version: '0.1.0', edit: (m) => { m.engines.c4mp = '>=99.0.0'; } }));
    err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts()));
    expect(err.message).toMatch(/needs c4mp >=99\.0\.0/);
    expectCacheClean();
  });

  it('extractTarball directly: pax and GNU long names are honoured and checked; the dest folder gets only plain files', () => {
    const dest = path.join(tmp, 'dest');
    fs.mkdirSync(dest);
    const paxRecord = (kv: string): string => {
      const body = ` ${kv}\n`;
      let n = body.length + 1;
      while (String(n).length + body.length !== n) n = String(n).length + body.length;
      return `${n}${body}`;
    };
    const paxData = paxRecord('path=../../escape.txt');
    const tgz = zlib.gzipSync(buildTar([{ name: 'PaxHeader/x', type: 'x', data: paxData }, { name: 'package/innocent.txt', data: 'x' }]));
    expect(() => extractTarball(tgz, dest)).toThrow(/'\.\.' in the path/);
    expect(fs.existsSync(path.join(tmp, 'escape.txt'))).toBe(false);
    expect(fs.readdirSync(dest)).toEqual([]);
    // a pax global header (npm writes one for git packs) is only a comment
    const dest2 = path.join(tmp, 'dest2');
    fs.mkdirSync(dest2);
    const ok = zlib.gzipSync(buildTar([{ name: 'pax_global_header', type: 'g', data: '52 comment=abcdef0123456789abcdef0123456789abcdef01\n' }, { name: 'package/a/b.txt', data: 'hi' }, { name: 'package/dir/', type: '5' }]));
    expect(extractTarball(ok, dest2).files).toEqual(['a/b.txt']);
    expect(fs.readFileSync(path.join(dest2, 'a', 'b.txt'), 'utf8')).toBe('hi');
    expect(fs.existsSync(path.join(dest2, 'dir'))).toBe(true);
    // damaged header, ends inside an entry, not gzip
    const tar = buildTar([{ name: 'package/a.txt', data: 'hello' }]);
    tar[10] ^= 0xff;
    fs.mkdirSync(path.join(tmp, 'd3'));
    expect(() => extractTarball(zlib.gzipSync(tar), path.join(tmp, 'd3'))).toThrow(TarballError);
    expect(() => extractTarball(zlib.gzipSync(buildTar([{ name: 'package/a.txt', data: 'hello' }], { claimSize: 99999 })), dest2)).toThrow();
    expect(() => extractTarball(Buffer.from('not gzip at all'), dest2)).toThrow(/not a complete gzip/);
    expect(() => safeEntryPath('package/a\0b')).toThrow(/NUL/);
    expect(safeEntryPath('package/a/b/')).toBe('a/b');
    expect(safeEntryPath('whatever/x.js')).toBe('x.js');
  });
});

describe('registry failures', () => {
  beforeEach(() => { reg.addVersion(NAME, '0.1.0', toyTgz({ version: '0.1.0' })); });

  it('404 for an unknown package and for a missing tarball; 5xx; a body that is not JSON', async () => {
    let err = await failure(resolvePackSpec('npm:@c4mp/lang-nothing', opts()));
    expect(err.code).toBe('not-found');
    expect(err.message).toContain('pack @c4mp/lang-nothing: not found at');
    reg.route(reg.tarballPath(NAME, '0.1.0'), (_req, res) => { res.statusCode = 404; res.end(); });
    err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts()));
    expect(err.code).toBe('not-found');
    reg.route(`/${NAME}`, (_req, res) => { res.statusCode = 503; res.end('busy'); });
    err = await failure(resolvePackSpec(`npm:${NAME}`, opts()));
    expect(err).toMatchObject({ code: 'http' });
    expect(err.message).toMatch(/answered 503 \(registry problem/);
    reg.route(`/${NAME}`, (_req, res) => { res.end('<html>login</html>'); });
    expect((await failure(resolvePackSpec(`npm:${NAME}`, opts()))).code).toBe('bad-registry-data');
    reg.route(`/${NAME}`, (_req, res) => { res.end(JSON.stringify({ name: '@other/pkg', versions: {} })); });
    expect((await failure(resolvePackSpec(`npm:${NAME}`, opts()))).message).toContain("answered for '@other/pkg'");
    expectCacheClean();
  });

  it('a registry that does not answer: timeout, for the packument and for a stalled tarball body', async () => {
    reg.route(`/${NAME}`, () => { /* never answers */ });
    let err = await failure(resolvePackSpec(`npm:${NAME}`, opts({ timeoutMs: 150 })));
    expect(err.code).toBe('timeout');
    expect(err.message).toContain('within 150 ms');
    reg.reset();
    const tgz = toyTgz({ version: '0.1.0' });
    reg.addVersion(NAME, '0.1.0', tgz, { handler: (_req, res) => { res.write(tgz.subarray(0, 50)); /* then silence */ } });
    err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts({ timeoutMs: 300 })));
    expect(err.code).toBe('timeout');
    expectCacheClean();
  });

  it('a refused connection is a network error naming the host, not a stack', async () => {
    const closed = http.createServer();
    await new Promise<void>((ok) => closed.listen(0, '127.0.0.1', ok));
    const port = (closed.address() as { port: number }).port;
    await new Promise<void>((ok) => closed.close(() => ok()));
    const err = await failure(resolvePackSpec(`npm:${NAME}`, opts({ registry: `http://127.0.0.1:${port}/` })));
    expect(err.code).toBe('network');
    expect(err.message).toContain('cannot reach');
  });

  /** A fake fetch for an https registry (no real TLS in tests): url -> Response. */
  function fakeFetch(map: Record<string, () => Response>): { fetch: typeof fetch; calls: string[] } {
    const calls: string[] = [];
    const f = (async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      const make = map[url];
      if (!make) return new Response('', { status: 404 });
      return make();
    }) as typeof fetch;
    return { fetch: f, calls };
  }
  const HTTPS = 'https://registry.example.test/';
  const tgz = toyTgz({ version: '0.1.0' });
  const packument = (tarball: string): string => JSON.stringify({ name: NAME, 'dist-tags': { latest: '0.1.0' }, versions: { '0.1.0': { dist: { tarball, integrity: sri(tgz) } } } });

  it('a redirect from https to http is refused, also with credentials in it; the URL in the message has none', async () => {
    const t = 'https://registry.example.test/t.tgz';
    for (const target of ['http://evil.example/x.tgz?token=abc', 'https://user:hunter2@cdn.example/x.tgz']) {
      const ff = fakeFetch({
        [HTTPS + '@c4mp%2flang-toy']: () => new Response(packument(t)),
        [t]: () => new Response('', { status: 302, headers: { location: target } }),
      });
      const err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts({ registry: HTTPS, fetch: ff.fetch })));
      expect(err.code).toBe('insecure');
      expect(err.message).not.toMatch(/hunter2|token=abc/);
      expect(ff.calls).not.toContain('http://evil.example/x.tgz?token=abc');
    }
    expectCacheClean();
  });

  it('an https registry whose packument gives an http tarball URL, or one with credentials, is refused', async () => {
    let ff = fakeFetch({ [HTTPS + '@c4mp%2flang-toy']: () => new Response(packument('http://cdn.example/t.tgz')) });
    let err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts({ registry: HTTPS, fetch: ff.fetch })));
    expect(err).toMatchObject({ code: 'insecure' });
    expect(err.message).toContain('is not HTTPS');
    ff = fakeFetch({ [HTTPS + '@c4mp%2flang-toy']: () => new Response(packument('https://bob:hunter2@cdn.example/t.tgz?sig=zzz')) });
    err = await failure(fetchPackToCache(`npm:${NAME}@0.1.0`, opts({ registry: HTTPS, fetch: ff.fetch })));
    expect(err.code).toBe('insecure');
    expect(err.message).not.toMatch(/hunter2|sig=zzz/);
    expect(ff.calls).toEqual([HTTPS + '@c4mp%2flang-toy']);
  });

  it('no token or credentials appear in any error or note, whatever fails', async () => {
    const env = { C4MP_REGISTRY_TOKEN: TOKEN };
    const all: string[] = [];
    const cases: (() => Promise<unknown>)[] = [
      () => resolvePackSpec('npm:@c4mp/lang-nothing', opts({ env })),
      () => { reg.route(`/${NAME}`, (_q, res) => { res.statusCode = 500; res.end(`echo ${TOKEN}`); }); return resolvePackSpec(`npm:${NAME}`, opts({ env })); },
      () => resolvePackSpec(`npm:${NAME}`, opts({ env, registry: 'http://127.0.0.1:1/' })),
      () => resolvePackSpec(`npm:${NAME}`, opts({ env: { ...env, C4MP_REGISTRY: `http://u:${TOKEN}@127.0.0.1:1/` }, registry: undefined })),
    ];
    for (const run of cases) all.push((await failure(run())).message);
    expect(all.join('\n')).not.toContain(TOKEN);
    expect(notes.join('\n')).not.toContain(TOKEN);
  });
});

describe('offline', () => {
  beforeEach(() => { reg.addVersion(NAME, '0.1.0', toyTgz({ version: '0.1.0' })); reg.addVersion(NAME, '0.1.5', toyTgz({ version: '0.1.5' })); });

  it('without a cached copy: a clear error naming the pack, the cache path and the fix; no request is made', async () => {
    for (const o of [opts({ offline: true }), opts({ env: { C4MP_OFFLINE: '1' } })]) {
      const err = await failure(fetchPackToCache({ name: NAME, version: '0.1.0' }, o));
      expect(err.code).toBe('offline-missing');
      expect(err.message).toBe(
        `pack ${NAME} 0.1.0 is not in the cache (${path.join(cache, '@c4mp', 'lang-toy')}) and the network is off (C4MP_OFFLINE / --offline): `
        + `run c4mp languages add npm:${NAME} once with network access, or copy the pack folder there`);
      expect((await failure(resolvePackSpec('toy@^0.1.0', o))).message).toContain('run c4mp languages add toy once with network access');
    }
    expect(reg.requests).toEqual([]);
  });

  it('with a cached copy: served from the cache, resolves a range to the highest cached version, no request', async () => {
    await fetchPackToCache(`npm:${NAME}@0.1.0`, opts());
    reg.requests.length = 0;
    const o = opts({ env: { C4MP_OFFLINE: 'true' } });
    const got = await fetchPackToCache({ name: NAME, version: '0.1.0' }, o);
    expect(got).toMatchObject({ version: '0.1.0', fromCache: true });
    expect((await resolvePackSpec(`npm:${NAME}@^0.1.0`, o))).toMatchObject({ version: '0.1.0', fromCache: true, integrity: got.integrity });
    expect((await resolvePackSpec(`npm:${NAME}`, o)).version).toBe('0.1.0');
    expect((await failure(resolvePackSpec(`npm:${NAME}@^0.2.0`, o))).code).toBe('offline-missing');
    expect(reg.requests).toEqual([]);
  });

  it('a damaged cached copy is not served offline (clear error) and is replaced online', async () => {
    const first = await fetchPackToCache(`npm:${NAME}@0.1.0`, opts());
    const idx = path.join(first.dir, 'index.js');
    fs.chmodSync(idx, 0o644);
    fs.appendFileSync(idx, '\n// tampered\n');
    expect(() => verifyCachedPack(first.dir)).toThrow(/index\.js was changed after it was unpacked/);
    const off = await failure(fetchPackToCache({ name: NAME, version: '0.1.0' }, opts({ offline: true })));
    expect(off.code).toBe('cache-invalid');
    expect(off.message).toContain('the network is off');
    fs.writeFileSync(path.join(first.dir, 'extra.js'), 'x');
    expect(() => verifyCachedPack(first.dir)).toThrow(/files differ/);
    const healed = await fetchPackToCache({ name: NAME, version: '0.1.0', integrity: first.integrity }, opts());
    expect(healed.fromCache).toBe(false);
    expect(fs.readFileSync(idx, 'utf8')).not.toContain('tampered');
    expect(fs.existsSync(path.join(first.dir, 'extra.js'))).toBe(false);
    expect(() => verifyCachedPack(first.dir, { integrity: sri(Buffer.from('other')) })).toThrow(/differs from the lock file/);
  });
});

describe('concurrency and stale temp folders', () => {
  it('two fetches of the same pack at once both succeed and leave one clean folder', async () => {
    const tgz = toyTgz({ version: '0.1.0' });
    reg.addVersion(NAME, '0.1.0', tgz, { handler: (_req, res) => { setTimeout(() => res.end(tgz), 120); } });
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => fetchPackToCache(`npm:${NAME}@0.1.0`, opts())));
    expect(a.dir).toBe(b.dir);
    expect(c.integrity).toBe(a.integrity);
    expect(reg.tarballRequests).toBeGreaterThanOrEqual(2);   // they really raced
    expect(fs.readdirSync(path.join(cache, '@c4mp', 'lang-toy'))).toEqual(['0.1.0']);
    expect(verifyCachedPack(a.dir).name).toBe(NAME);
  });

  it('stale temp folders (dead pid, or older than an hour) are removed; a live sibling\'s young one is kept', async () => {
    reg.addVersion(NAME, '0.1.0', toyTgz({ version: '0.1.0' }));
    const parent = path.join(cache, '@c4mp', 'lang-toy');
    fs.mkdirSync(parent, { recursive: true });
    const dead = spawnSync(process.execPath, ['-e', '']).pid!;
    const mk = (n: string): string => { const d = path.join(parent, n); fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'partial'), 'x'); return d; };
    const staleDead = mk(`.tmp-${dead}-${Date.now()}-deadbeef`);
    const staleOld = mk(`.tmp-${process.pid}-${Date.now() - 2 * 3600_000}-cafe0001`);
    const live = mk(`.tmp-${process.pid}-${Date.now()}-cafe0002`);
    const unrelated = mk('not-a-temp');
    await fetchPackToCache(`npm:${NAME}@0.1.0`, opts());
    expect(fs.existsSync(staleDead)).toBe(false);
    expect(fs.existsSync(staleOld)).toBe(false);
    expect(fs.existsSync(live)).toBe(true);
    expect(fs.existsSync(unrelated)).toBe(true);
    expect(cleanStaleTemps(path.join(tmp, 'nowhere'))).toBe(0);
  });
});

describe('the trust policy for npm packs (decidePackTrust, rule 4)', () => {
  const lockedToy = { pack: NAME, version: '0.1.0', source: 'npm', integrity: sri(Buffer.from('a')), grammars: { python: PY_SHA } };
  const lockOf = (languages: PackLock['languages']): PackLock => ({ lockVersion: 1, languages });
  const req = (over: Partial<PackTrustRequest> = {}): PackTrustRequest => ({
    entry: 'toy', source: 'npm', named: 'config', pack: NAME, version: '0.1.0', languages: ['toy'], grammars: {}, lock: lockOf({ toy: lockedToy }), integrity: null, ...over,
  });

  it('before a download: only a pinned pack (name, version, source npm, sha512) may be fetched; no lock or no pin refuses', () => {
    expect(decidePackTrust(req())).toBeNull();
    expect(decidePackTrust(req({ lock: null }))).toBe(`pack ${NAME} 0.1.0: npm packs load only when pinned in the lock file languages.lock.json, and this project has none: run c4mp languages add toy`);
    expect(decidePackTrust(req({ lock: lockOf({}) }))).toMatch(/language 'toy' is not pinned in the lock file .*neither downloaded nor loaded: run c4mp languages add toy/);
    expect(decidePackTrust(req({ languages: [] }))).toMatch(/not pinned in the lock file/);
    expect(decidePackTrust(req({ lock: lockOf({ toy: { ...lockedToy, source: 'path:x' } }) }))).toMatch(/pins 'toy' to @c4mp\/lang-toy 0\.1\.0 \(path:x\)/);
    expect(decidePackTrust(req({ version: '0.2.0' }))).toMatch(/pins 'toy' to @c4mp\/lang-toy 0\.1\.0/);
    expect(decidePackTrust(req({ lock: lockOf({ toy: { ...lockedToy, integrity: undefined } }) }))).toMatch(/no sha512 integrity/);
    expect(decidePackTrust(req({ version: '?', lock: null }))).toMatch(/^pack @c4mp\/lang-toy: npm packs load only/);
  });

  it('after the fetch: the integrity and every grammar sha256 must equal the lock', () => {
    const loaded = (over: Partial<PackTrustRequest> = {}): PackTrustRequest => req({ integrity: lockedToy.integrity, grammars: { python: PY_SHA }, ...over });
    expect(decidePackTrust(loaded())).toBeNull();
    expect(decidePackTrust(loaded({ integrity: sri(Buffer.from('b')) }))).toMatch(/integrity differs from the lock file/);
    expect(decidePackTrust(loaded({ grammars: { python: 'f'.repeat(64) } }))).toMatch(/grammar python: sha256 differs from the lock file/);
    expect(decidePackTrust(loaded({ grammars: {} }))).toBe(`pack ${NAME} 0.1.0: the lock file lists grammar python, the pack has none by that name`);
    expect(decidePackTrust(loaded({ languages: ['toy', 'other'] }))).toMatch(/language 'other' is not pinned/);
  });
});

describe('prepareLanguages with an npm pack (the loader)', () => {
  type Loader = typeof import('../src/languages/packs/loader');
  const fresh = (): Loader => { jest.resetModules(); return require('../src/languages/packs/loader'); };
  let lockFile: string;
  let integrity: string;

  beforeEach(() => {
    const tgz = toyTgz({ version: '0.1.0' });
    integrity = sri(tgz);
    reg.addVersion(NAME, '0.1.0', tgz);
    fs.mkdirSync(path.join(tmp, '.c4mp'));
    lockFile = packLockFile(path.join(tmp, '.c4mp'));
  });
  const lock = (over: Partial<typeof lockedEntry> = {}): void => {
    writePackLock(lockFile, { lockVersion: 1, languages: { toy: { ...lockedEntry(), ...over } } });
  };
  const lockedEntry = (): { pack: string; version: string; source: string; integrity: string; grammars: Record<string, string> } =>
    ({ pack: NAME, version: '0.1.0', source: 'npm', integrity, grammars: { python: PY_SHA } });
  const prep = (loader: Loader, entries: string[], extra: Partial<import('../src/languages/packs/loader').PrepareLanguagesOptions> = {}): ReturnType<Loader['prepareLanguages']> =>
    loader.prepareLanguages(entries, { anchor: tmp, lockFile, npm: opts(), ...extra });

  it('a locked pack missing from the cache is downloaded (one note), verified and loaded; the next run uses the cache', async () => {
    lock();
    let res = await prep(fresh(), ['typescript', 'toy']);
    expect(res.languages).toEqual(['typescript', 'toy']);
    expect(res.packs).toMatchObject([{ name: NAME, version: '0.1.0', source: 'npm', integrity, languages: ['toy'] }]);
    expect(downloads()).toHaveLength(1);
    expect(reg.tarballRequests).toBe(1);
    res = await prep(fresh(), ['npm:@c4mp/lang-toy@^0.1.0']);   // by package name too
    expect(res.languages).toEqual(['toy']);
    expect(reg.tarballRequests).toBe(1);
    expect(downloads()).toHaveLength(1);
  });

  it('an unlocked pack is refused and nothing is downloaded: no lock, a lock without it, a different version, other integrity', async () => {
    let err = await prep(fresh(), ['npm:@c4mp/lang-toy']).catch((e) => e);
    expect(err.message).toBe(`pack ${NAME}: npm packs load only when pinned in the lock file languages.lock.json, and this project has none: run c4mp languages add npm:${NAME}`);
    writePackLock(lockFile, { lockVersion: 1, languages: {} });
    err = await prep(fresh(), ['npm:@c4mp/lang-toy']).catch((e) => e);
    expect(err.message).toMatch(/not pinned in the lock file/);
    err = await prep(fresh(), ['toy']).catch((e) => e);
    expect(err.message).toMatch(/^language 'toy' is not installed: /);
    lock();
    err = await prep(fresh(), ['npm:@c4mp/lang-toy@0.2.0']).catch((e) => e);
    expect(err.message).toContain('the lock file pins @c4mp/lang-toy 0.1.0, which is not 0.2.0');
    expect(reg.requests).toEqual([]);
    expectCacheClean();
    // other integrity in the lock: the registry's bytes are refused, nothing stored
    lock({ integrity: sri(Buffer.from('nope')) });
    err = await prep(fresh(), ['toy']).catch((e) => e);
    expect(err.message).toContain('differs from the lock file');
    expectCacheClean();
    expect(reg.tarballRequests).toBe(0);
  });

  it('a cached pack whose grammar hash differs from the lock is refused before any pack code runs', async () => {
    lock({ grammars: { python: 'a'.repeat(64) } });
    const err = await prep(fresh(), ['toy']).catch((e) => e);
    expect(err.message).toMatch(/grammar python: sha256 differs from the lock file/);
  });

  it('offline: a cached locked pack loads with no request; a missing one is an error naming pack, cache path and fix', async () => {
    lock();
    const err = await prep(fresh(), ['toy'], { offline: true }).catch((e) => e);
    expect(err.message).toBe(
      `toy: pack ${NAME} 0.1.0 is not in the cache (${path.join(cache, '@c4mp', 'lang-toy')}) and the network is off (C4MP_OFFLINE / --offline): run c4mp languages add toy once with network access, or copy the pack folder there`);
    expect(reg.requests).toEqual([]);
    await prep(fresh(), ['toy']);   // online once
    reg.requests.length = 0;
    const res = await prep(fresh(), ['toy'], { offline: true });
    expect(res.languages).toEqual(['toy']);
    expect(reg.requests).toEqual([]);
  });
});

// Real npm registry, skipped by default: C4MP_NPM_SMOKE=1 npx jest test/pack-npm.test.ts (behind an HTTPS proxy also
// NODE_USE_ENV_PROXY=1: Node's fetch reads HTTPS_PROXY only then)
// `is-number@7.0.0` is a tiny package that is no language pack: it is downloaded, integrity-checked and safely unpacked,
// then refused for having no c4mp-pack.json, and nothing stays in the cache.
(process.env.C4MP_NPM_SMOKE === '1' ? describe : describe.skip)('real registry smoke', () => {
  it('resolves, downloads and unpacks a real package, then refuses it as not a pack', async () => {
    const real: NpmOptions = { cacheDir: cache, env: {}, note: (l) => notes.push(l), timeoutMs: 30000 };
    const r = await resolvePackSpec('npm:is-number@7.0.0', real);
    expect(r).toMatchObject({ name: 'is-number', version: '7.0.0' });
    expect(r.integrity).toMatch(/^sha512-/);
    const err = await failure(fetchPackToCache(r, real));
    expect(err.code).toBe('bad-pack');
    expect(err.message).toContain('not a language pack');
    expect(notes[0]).toMatch(/^downloading is-number 7\.0\.0/);
    expect(fs.existsSync(path.join(cache, 'is-number', '7.0.0'))).toBe(false);
  });
});
