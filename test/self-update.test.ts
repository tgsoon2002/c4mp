import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  RELEASES_REPO,
  checkForUpdate,
  compareVersions,
  detectManager,
  fetchLatestRelease,
  managerCommand,
  parseSha256Sums,
  releaseAssetName,
  runUpdate,
  sha256File,
  newVersionLine,
  parseLatestRelease,
  readUpdateCache,
  shouldCheckForUpdate,
  versionLine,
  writeUpdateCache,
} from '../src/selfUpdate';
import type { UpdateEnv } from '../src/selfUpdate';

// b1320 S1: the version check. Every effect is faked: fetch answers from a script, the clock is a number, the
// cache file is in a temp folder. The real GitHub is never called.

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-selfupd-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

interface Calls {
  urls: string[];
  headers: Array<Record<string, string>>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function make(over: Partial<UpdateEnv> = {}, answer: () => Response | Promise<Response> = () => jsonResponse({ tag_name: 'v0.14.0', body: 'notes' })) {
  const calls: Calls = { urls: [], headers: [] };
  const clock = { t: Date.parse('2026-12-18T10:00:00Z') };
  const e: UpdateEnv = {
    version: '0.13.0',
    env: {},
    argv: ['/bin/c4mp', '--version'],
    stdoutIsTTY: true,
    stdinIsTTY: true,
    execPath: '/home/k/.local/bin/c4mp',
    scriptPath: '/$bunfs/root/c4mp',
    platform: 'linux',
    arch: 'x64',
    fetch: (async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.urls.push(String(url));
      calls.headers.push(init?.headers ?? {});
      return answer();
    }) as unknown as typeof fetch,
    now: () => clock.t,
    cacheFile: path.join(dir, 'update-check.json'),
    settings: {},
    ask: async () => true,
    run: () => ({ status: 0, stdout: '' }),
    tmpDir: () => fs.mkdtempSync(path.join(dir, 't-')),
    out: () => undefined,
    err: () => undefined,
    ...over,
  };
  return { e, calls, clock };
}

describe('compareVersions', () => {
  it.each([
    ['0.9.1', '0.10.0', -1],
    ['0.13.0', 'v0.13.0', 0],
    ['0.14.0-rc.1', '0.14.0', -1],
    ['0.14.0', '0.14.0-rc.1', 1],
    ['1.0.0', '0.99.99', 1],
    ['garbage', '0.1.0', 0],
  ])('%s vs %s = %s', (a, b, want) => expect(compareVersions(a, b)).toBe(want));
});

describe('parseLatestRelease', () => {
  it('reads the tag and the notes', () => {
    expect(parseLatestRelease({ tag_name: 'v0.14.0', body: 'a\nb' })).toEqual({ version: '0.14.0', notes: 'a\nb' });
    expect(parseLatestRelease({ tag_name: '0.14.0' })).toEqual({ version: '0.14.0', notes: '' });
  });
  it.each([[{ body: 'x' }], [null], ['text'], [{ tag_name: 'nightly' }]])('%j is null', json => {
    expect(parseLatestRelease(json)).toBeNull();
  });
});

describe('fetchLatestRelease', () => {
  it('200: version + notes; one GET with only the c4mp user agent', async () => {
    const { e, calls } = make();
    expect(await fetchLatestRelease(e)).toEqual({ version: '0.14.0', notes: 'notes' });
    expect(calls.urls).toEqual([`https://api.github.com/repos/${RELEASES_REPO}/releases/latest`]);
    expect(calls.headers[0]).toEqual({ Accept: 'application/vnd.github+json', 'User-Agent': 'c4mp/0.13.0' });
  });
  it('C4MP_UPDATE_API replaces the URL', async () => {
    const { e, calls } = make({ env: { C4MP_UPDATE_API: 'http://127.0.0.1:1/x' } });
    await fetchLatestRelease(e);
    expect(calls.urls).toEqual(['http://127.0.0.1:1/x']);
  });
  it('404, a thrown error and bad JSON give null', async () => {
    expect(await fetchLatestRelease(make({}, () => jsonResponse({}, 404)).e)).toBeNull();
    expect(
      await fetchLatestRelease(
        make({}, () => {
          throw new Error('offline');
        }).e,
      ),
    ).toBeNull();
    expect(await fetchLatestRelease(make({}, () => new Response('<html>', { status: 200 })).e)).toBeNull();
  });
  it('a request that never answers is aborted at the timeout: null', async () => {
    const { e } = make({
      fetch: ((_u: string, init: { signal: AbortSignal }) =>
        new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof fetch,
    });
    expect(await fetchLatestRelease(e, 20)).toBeNull();
  });
});

describe('update cache', () => {
  it('write then read; missing, malformed and null file give null; null file writes nothing', () => {
    const file = path.join(dir, 'sub', 'update-check.json');
    expect(readUpdateCache(file)).toBeNull();
    writeUpdateCache(file, { checkedAt: '2026-12-18T10:00:00.000Z', latest: '0.14.0' });
    expect(readUpdateCache(file)).toEqual({ checkedAt: '2026-12-18T10:00:00.000Z', latest: '0.14.0' });
    fs.writeFileSync(file, JSON.stringify({ checkedAt: 'never', latest: '1' }));
    expect(readUpdateCache(file)).toBeNull();
    expect(readUpdateCache(null)).toBeNull();
    writeUpdateCache(null, { checkedAt: '2026-12-18T10:00:00.000Z', latest: '0.14.0' });
  });
});

describe('checkForUpdate', () => {
  it('first run fetches and writes; within 24 h no fetch; after 24 h fetches; force always fetches', async () => {
    const { e, calls, clock } = make();
    expect(await checkForUpdate(e)).toEqual({ latest: '0.14.0', newer: true, notes: 'notes' });
    expect(calls.urls).toHaveLength(1);
    expect(readUpdateCache(e.cacheFile)?.latest).toBe('0.14.0');
    clock.t += 23 * 3600 * 1000;
    expect(await checkForUpdate(e)).toEqual({ latest: '0.14.0', newer: true });
    expect(calls.urls).toHaveLength(1);
    await checkForUpdate(e, { force: true });
    expect(calls.urls).toHaveLength(2);
    clock.t += 25 * 3600 * 1000;
    await checkForUpdate(e);
    expect(calls.urls).toHaveLength(3);
  });
  it('offline: no answer, no cache written, so the next run retries', async () => {
    const { e } = make({}, () => jsonResponse({}, 503));
    expect(await checkForUpdate(e)).toEqual({ latest: null, newer: false });
    expect(readUpdateCache(e.cacheFile)).toBeNull();
  });
});

describe('newVersionLine / versionLine', () => {
  it('newer latest: the one line', async () => {
    expect(newVersionLine('0.13.0', '0.14.0')).toBe('c4mp 0.14.0 is out (you have 0.13.0): run c4mp update');
    expect(await versionLine(make().e)).toBe('c4mp 0.14.0 is out (you have 0.13.0): run c4mp update');
  });
  it.each([
    ['--json', { argv: ['c4mp', '--version', '--json'] }],
    ['CI=1', { env: { CI: '1' } }],
    ['non-TTY stdout', { stdoutIsTTY: false }],
    ['C4MP_NO_UPDATE_CHECK=1', { env: { C4MP_NO_UPDATE_CHECK: '1' } }],
    ['settings updateCheck=off', { settings: { updateCheck: 'off' } }],
    ['node (not compiled)', { execPath: '/usr/bin/node', scriptPath: '/src/bin/cli.js' }],
    ['cacheFile null', { cacheFile: null }],
  ] as Array<[string, Partial<UpdateEnv>]>)('%s: no line and no request', async (_n, over) => {
    const { e, calls } = make(over);
    expect(shouldCheckForUpdate(e)).toBe(false);
    expect(await versionLine(e)).toBeNull();
    expect(calls.urls).toHaveLength(0);
  });
  it('CI=0 still checks', () => expect(shouldCheckForUpdate(make({ env: { CI: '0' } }).e)).toBe(true));
  it('offline, same version and older latest print nothing', async () => {
    expect(await versionLine(make({}, () => jsonResponse({}, 500)).e)).toBeNull();
    expect(await versionLine(make({ version: '0.14.0' }).e)).toBeNull();
    expect(await versionLine(make({ version: '0.15.0' }).e)).toBeNull();
  });
});

// ---- S2: c4mp update -------------------------------------------------------------------------------------------

const sha = (text: string) => require('crypto').createHash('sha256').update(text).digest('hex') as string;
const BIN = '#!/bin/sh\necho "$@"\n';
const NAME = 'c4mp-0.14.0-linux-x64';
const BASE = 'https://dl.test/releases/download/v0.14.0';

/** An env for runUpdate: fetch serves `files` by URL path tail (404 otherwise), run is recorded. */
function makeUpdate(over: Partial<UpdateEnv> = {}, files: Record<string, string> = {}) {
  const served: Record<string, string> = {
    SHA256SUMS: `${sha(BIN)}  ${NAME}\n${'0'.repeat(64)}  other\n`,
    [NAME]: BIN,
    ...files,
  };
  const out: string[] = [];
  const err: string[] = [];
  const runs: Array<{ cmd: string; args: string[] }> = [];
  const tmps: string[] = [];
  const m = make({
    env: { C4MP_UPDATE_BASE: 'https://dl.test/releases/download' },
    out: l => out.push(l),
    err: l => err.push(l),
    run: (cmd, args) => {
      runs.push({ cmd, args });
      return { status: 7, stdout: 'installed\n' };
    },
    tmpDir: () => {
      const t = fs.mkdtempSync(path.join(dir, 'upd-'));
      tmps.push(t);
      return t;
    },
    fetch: (async (url: string) => {
      if (String(url).includes('/releases/latest') || String(url) === 'http://latest/') {
        return jsonResponse({ tag_name: 'v0.14.0', body: 'one\n\ntwo\nthree\nfour\nfive\nsix' });
      }
      if (!String(url).startsWith(BASE + '/')) return new Response('', { status: 404 });
      const key = String(url).slice(BASE.length + 1);
      return key in served ? new Response(served[key]) : new Response('', { status: 404 });
    }) as unknown as typeof fetch,
    ...over,
  });
  m.e.env = { ...m.e.env, C4MP_UPDATE_API: 'http://latest/', ...(over.env ?? {}) };
  return { ...m, out, err, runs, tmps };
}

describe('detectManager / managerCommand', () => {
  it.each([
    ['/opt/homebrew/Cellar/c4mp/0.13.0/bin/c4mp', 'brew'],
    ['C:\\Users\\k\\scoop\\apps\\c4mp\\current\\c4mp.exe', 'scoop'],
    ['/usr/lib/node_modules/c4mp/dist/bin/cli.js', 'npm'],
    ['/home/k/.local/bin/c4mp', null],
  ])('%s -> %s', (p, want) => expect(detectManager(p)).toBe(want));
  it('commands', () => {
    expect(managerCommand('brew')).toBe('brew upgrade c4mp');
    expect(managerCommand('scoop')).toBe('scoop update c4mp');
    expect(managerCommand('npm')).toBe('npm update -g c4mp');
  });
});

describe('releaseAssetName / parseSha256Sums / sha256File', () => {
  it.each([
    ['darwin', 'arm64', 'c4mp-1.0.0-darwin-arm64'],
    ['darwin', 'x64', 'c4mp-1.0.0-darwin-x64'],
    ['linux', 'x64', 'c4mp-1.0.0-linux-x64'],
    ['win32', 'x64', 'c4mp-1.0.0-windows-x64.exe'],
    ['linux', 'arm64', null],
    ['freebsd', 'x64', null],
  ])('%s %s -> %s', (p, a, want) => expect(releaseAssetName('1.0.0', p, a)).toBe(want));

  it('parseSha256Sums: two spaces, 64 hex, exact name', () => {
    const h = 'a'.repeat(64);
    expect(parseSha256Sums(`${h}  c4mp-1\n${'b'.repeat(64)}  c4mp-2\n`, 'c4mp-2')).toBe('b'.repeat(64));
    expect(parseSha256Sums(`${h} c4mp-1\n`, 'c4mp-1')).toBeNull();
    expect(parseSha256Sums(`${'a'.repeat(63)}  c4mp-1\n`, 'c4mp-1')).toBeNull();
    expect(parseSha256Sums(`${h}  c4mp-1\n`, 'c4mp')).toBeNull();
  });

  it('sha256File matches node crypto', () => {
    const f = path.join(dir, 'f.bin');
    fs.writeFileSync(f, BIN);
    expect(sha256File(f)).toBe(sha(BIN));
  });
});

describe('runUpdate', () => {
  it('node (not compiled): exit 1, nothing downloaded', async () => {
    const t = makeUpdate({ execPath: '/usr/bin/node', scriptPath: '/src/cli.js' });
    expect(await runUpdate(t.e, { yes: true })).toBe(1);
    expect(t.err.join('\n')).toContain('update works on the single-file binary');
    expect(t.runs).toHaveLength(0);
  });

  it('a brew path: exit 0, prints the brew command, asks GitHub nothing', async () => {
    const calls: string[] = [];
    const t = makeUpdate({
      execPath: '/opt/homebrew/Cellar/c4mp/0.13.0/bin/c4mp',
      fetch: (async (u: string) => {
        calls.push(u);
        return new Response('');
      }) as unknown as typeof fetch,
    });
    expect(await runUpdate(t.e, { yes: true })).toBe(0);
    expect(t.out.join('\n')).toContain('brew upgrade c4mp');
    expect(calls).toHaveLength(0);
  });

  it('--check: newer prints the arrow only; same version; offline', async () => {
    const newer = makeUpdate();
    expect(await runUpdate(newer.e, { check: true })).toBe(0);
    expect(newer.out).toEqual(['c4mp 0.13.0 -> 0.14.0']);
    const same = makeUpdate({ version: '0.14.0' });
    expect(await runUpdate(same.e, { check: true })).toBe(0);
    expect(same.out).toEqual(['c4mp 0.14.0 is up to date']);
    const off = makeUpdate({ fetch: (async () => new Response('', { status: 503 })) as unknown as typeof fetch });
    expect(await runUpdate(off.e, {})).toBe(0);
    expect(off.out.join('\n')).toContain('could not reach GitHub');
  });

  it('no terminal and no --yes: prints the command, downloads nothing; the first 5 note lines are shown', async () => {
    const t = makeUpdate({ stdinIsTTY: false });
    expect(await runUpdate(t.e, {})).toBe(0);
    expect(t.out).toEqual(['c4mp 0.13.0 -> 0.14.0', '  one', '  two', '  three', '  four', '  five', 'run: c4mp update --yes']);
    expect(t.runs).toHaveLength(0);
  });

  it('terminal: a "no" answer installs nothing', async () => {
    const t = makeUpdate({ ask: async () => false });
    expect(await runUpdate(t.e, {})).toBe(0);
    expect(t.out).toContain('not updated');
    expect(t.runs).toHaveLength(0);
  });

  it('Windows: prints the manual steps, exit 0, installs nothing', async () => {
    const t = makeUpdate({ platform: 'win32', execPath: 'C:\\c4mp\\c4mp.exe', scriptPath: undefined });
    expect(await runUpdate(t.e, { yes: true })).toBe(0);
    expect(t.out.join('\n')).toContain('download the new c4mp-0.14.0-windows-x64.exe and run it with install, or: scoop update c4mp');
    expect(t.runs).toHaveLength(0);
  });

  it('unsupported platform: exit 1', async () => {
    const t = makeUpdate({ platform: 'freebsd' });
    expect(await runUpdate(t.e, { yes: true })).toBe(1);
    expect(t.err.join('\n')).toContain('no binary for freebsd-x64');
  });

  it('--yes: downloads, checks, runs the new binary with install --yes --old backup --dir <folder>; its status passes through; tmp is removed', async () => {
    const t = makeUpdate();
    expect(await runUpdate(t.e, { yes: true })).toBe(7);
    expect(t.runs).toHaveLength(1);
    expect(path.basename(t.runs[0].cmd)).toBe(NAME);
    expect(t.runs[0].args).toEqual(['install', '--yes', '--old', 'backup', '--dir', '/home/k/.local/bin']);
    expect(t.out).toContain('installed');
    expect(fs.existsSync(t.tmps[0])).toBe(false);
  });

  it('checksum mismatch: exit 1, the install step is not run, tmp removed', async () => {
    const t = makeUpdate({}, { [NAME]: '#!/bin/sh\necho tampered\n' });
    expect(await runUpdate(t.e, { yes: true })).toBe(1);
    expect(t.err.join('\n')).toContain(`checksum mismatch for ${NAME}: nothing installed`);
    expect(t.runs).toHaveLength(0);
    expect(fs.existsSync(t.tmps[0])).toBe(false);
  });

  it('SHA256SUMS without the name, and a missing asset: exit 1, no install', async () => {
    const no = makeUpdate({}, { SHA256SUMS: `${'0'.repeat(64)}  other\n` });
    expect(await runUpdate(no.e, { yes: true })).toBe(1);
    expect(no.err.join('\n')).toContain(`SHA256SUMS has no ${NAME}`);
    expect(no.runs).toHaveLength(0);
    const miss = makeUpdate({ env: { C4MP_UPDATE_BASE: 'https://dl.test/elsewhere' } });
    expect(await runUpdate(miss.e, { yes: true })).toBe(1);
    expect(miss.err.join('\n')).toContain('download failed');
    expect(miss.runs).toHaveLength(0);
  });
});
