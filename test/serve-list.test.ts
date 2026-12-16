import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import { spawnSync } from 'child_process';
import { startServe, serveList, serveListLines, formatIdle } from '../src/cli/serveCmd';
import type { ServeRun, ServeListRow } from '../src/cli/serveCmd';
import { servePortFor, serveKeyFor, rememberedServeRepos } from '../src/serve/identity';
import { serveLinkUrl } from '../src/serve/server';
import { initProject } from '../src/init';
import { CLI_JS, SPAWN_TIMEOUT_MS } from './helpers/runCli';

// b1037: c4mp serve --list and GET /api/status. The serves run in process on their repo's kept port, so a temp repo whose kept port
// is taken (or is one of the ports of a serve of the person running the tests) is skipped: this test never talks to a serve it did not start.

const tmps: string[] = [];
const runs: ServeRun[] = [];
afterEach(async () => { for (const r of runs.splice(0)) await r.stop(); });
afterAll(() => { for (const t of tmps) fs.rmSync(t, { recursive: true, force: true }); });

const PERSONAL_SERVE_PORTS = new Set([4182, 4226, 4249]);

function tempDir(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-list-')));
  tmps.push(d);
  return d;
}

function portFree(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

/** A temp repo (own plan) whose kept port is free and is not a personal serve's port. */
async function makeRepoOnFreePort(): Promise<string> {
  for (let i = 0; i < 60; i++) {
    const repo = tempDir();
    fs.mkdirSync(path.join(repo, '.git'));
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'list-demo' }));
    fs.writeFileSync(path.join(repo, 'src', 'index.ts'), 'export function a() { return 1; }\n');
    initProject(repo);
    const port = servePortFor(repo);
    if (!PERSONAL_SERVE_PORTS.has(port) && (await portFree(port))) return repo;
  }
  throw new Error('no temp repo found with a free kept port');
}

function get(port: number, urlPath: string, token?: string): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ agent: false, host: '127.0.0.1', port, path: urlPath, headers: token ? { 'X-C4PM-Token': token } : {} }, res => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => {
        let json: any = null;
        try { json = JSON.parse(body); } catch { /* not json */ }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on('error', reject);
  });
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const tokenOf = (url: string): string => /#t=(.+)$/.exec(url)![1];

async function serveOn(repo: string, keyFile: string): Promise<ServeRun> {
  const run = await startServe(repo, {}, { debounceMs: 50, open: false, keyFile, out: () => {}, err: () => {} });
  runs.push(run);
  return run;
}

describe('c4mp serve --list (b1037)', () => {
  it('lists two running serves, one not running and one missing folder, sorted by path, with status fields', async () => {
    const keyFile = path.join(tempDir(), 'serve-keys.json');
    const a = await makeRepoOnFreePort();
    const b = await makeRepoOnFreePort();
    const idle = await makeRepoOnFreePort();   // remembered, not served
    const gone = tempDir();                    // remembered, then deleted
    serveKeyFor(idle, { fresh: false, file: keyFile });
    serveKeyFor(gone, { fresh: false, file: keyFile });
    fs.rmSync(gone, { recursive: true, force: true });
    const runA = await serveOn(a, keyFile);
    const runB = await serveOn(b, keyFile);

    const rows = await serveList({ keyFile });
    expect(rows.map(r => r.repo)).toEqual([a, b, idle, gone].sort());
    expect(rememberedServeRepos(keyFile)).toEqual([a, b, idle, gone].sort());
    const by = (repo: string): ServeListRow => rows.find(r => r.repo === repo)!;
    expect(by(a)).toMatchObject({ state: 'running', port: runA.port, link: runA.url, version: expect.stringMatching(/^\d+\.\d+\.\d+/) });
    expect(by(b)).toMatchObject({ state: 'running', port: runB.port, link: runB.url, pid: process.pid });
    expect(Date.parse(by(a).startedAt!)).not.toBeNaN();
    expect(Date.parse(by(a).lastRequestAt!)).not.toBeNaN();
    expect(by(idle)).toMatchObject({ state: 'not running', pid: null, startedAt: null, lastRequestAt: null, version: null });
    expect(by(gone)).toMatchObject({ state: 'missing', pid: null });
    expect(by(idle).link).toBe(serveLinkUrl(servePortFor(idle), tokenOf(by(idle).link)));

    const lines = serveListLines(rows, Date.now());
    expect(lines).toHaveLength(5);
    expect(lines.filter(l => l.startsWith(a + '  running  ' + runA.url + '  started '))).toHaveLength(1);
    expect(lines.find(l => l.startsWith(idle))).toContain('  not running  ');
    expect(lines.find(l => l.startsWith(gone))).toContain('  missing  ');
    expect(lines[4]).toBe('stop one: Ctrl+C in its terminal');
  }, 30000);

  it('api/status needs the key; idle grows and only a real request resets it (not api/status)', async () => {
    const keyFile = path.join(tempDir(), 'serve-keys.json');
    const repo = await makeRepoOnFreePort();
    const run = await serveOn(repo, keyFile);
    const token = tokenOf(run.url);
    expect((await get(run.port, '/api/status')).status).toBe(401);
    expect((await get(run.port, '/api/status', 'x'.repeat(43))).status).toBe(401);

    const first = (await get(run.port, '/api/status', token)).json;
    expect(first).toEqual({ repo, pid: process.pid, startedAt: expect.any(String), lastRequestAt: expect.any(String), version: expect.any(String), embed: null });
    await sleep(60);
    const second = (await get(run.port, '/api/status', token)).json;
    expect(second.lastRequestAt).toBe(first.lastRequestAt);   // api/status does not count as a request
    expect((await get(run.port, '/api/boot', token)).status).toBe(200);
    const third = (await get(run.port, '/api/status', token)).json;
    expect(Date.parse(third.lastRequestAt)).toBeGreaterThan(Date.parse(first.lastRequestAt));
    expect(third.startedAt).toBe(first.startedAt);
    // the list reads the same fields and does not reset the idle time
    await sleep(60);
    const row = (await serveList({ keyFile })).find(r => r.repo === repo)!;
    expect(row.lastRequestAt).toBe(third.lastRequestAt);
  }, 30000);

  it('a serve without api/status (0.11.0) is listed running, old version, no started / idle', async () => {
    const keyFile = path.join(tempDir(), 'serve-keys.json');
    const repo = await makeRepoOnFreePort();
    const key = serveKeyFor(repo, { fresh: false, file: keyFile });
    const port = servePortFor(repo);
    const old = http.createServer((req, res) => {
      const found = req.url === '/api/boot' && req.headers['x-c4pm-token'] === key;
      res.writeHead(found ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(found ? '{}' : '{"message":"not found"}');
    });
    await new Promise<void>(resolve => old.listen(port, '127.0.0.1', resolve));
    try {
      const rows = await serveList({ keyFile });
      expect(rows).toEqual([{ repo, port, link: serveLinkUrl(port, key), state: 'running', pid: null, startedAt: null, lastRequestAt: null, version: null, embed: null }]);
      const lines = serveListLines(rows, Date.now());
      expect(lines[0]).toBe(`${repo}  running  ${serveLinkUrl(port, key)}  started unknown (old version)  idle unknown`);
    } finally {
      await new Promise<void>(resolve => old.close(() => resolve()));
    }
  }, 30000);

  it('formatIdle and the empty list', () => {
    expect([0, 59999, 60000, 3599999, 3600000, 5 * 3600000 + 7 * 60000].map(formatIdle)).toEqual(['0m', '0m', '1m', '59m', '1h 0m', '5h 7m']);
    expect(serveListLines([], 0)).toEqual(['no served repo yet: run c4mp serve once']);
  });
});

describe('c4mp serve --list: the command (b1037)', () => {
  const cli = (userDir: string, args: string[]) =>
    spawnSync(process.execPath, [CLI_JS, 'serve', ...args], { encoding: 'utf8', env: { ...process.env, C4PM_USER_DIR: userDir, C4MP_USER_DIR: userDir }, timeout: SPAWN_TIMEOUT_MS });

  it('no key file: one line, exit 0, nothing written; --json gives { serves: [] }', () => {
    const userDir = tempDir();
    const text = cli(userDir, ['--list']);
    expect(text.status).toBe(0);
    expect(text.stdout).toBe('no served repo yet: run c4mp serve once\n');
    expect(JSON.parse(cli(userDir, ['--list', '--json']).stdout)).toEqual({ serves: [] });
    expect(fs.existsSync(path.join(userDir, 'serve-keys.json'))).toBe(false);
  }, SPAWN_TIMEOUT_MS);

  it('lists remembered repos as text and JSON (not running, missing); starts nothing', async () => {
    const userDir = tempDir();
    const keyFile = path.join(userDir, 'serve-keys.json');
    const idle = await makeRepoOnFreePort();
    const gone = tempDir();
    serveKeyFor(idle, { fresh: false, file: keyFile });
    serveKeyFor(gone, { fresh: false, file: keyFile });
    fs.rmSync(gone, { recursive: true, force: true });
    const before = fs.readFileSync(keyFile, 'utf8');

    const text = cli(userDir, ['--list']);
    expect(text.status).toBe(0);
    const lines = text.stdout.trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines.find(l => l.startsWith(idle))).toMatch(/^\S+  not running  http:\/\/127\.0\.0\.1:\d+\/#t=[A-Za-z0-9_-]{43}$/);
    expect(lines.find(l => l.startsWith(gone))).toContain('  missing  ');

    const json = JSON.parse(cli(userDir, ['--list', '--json']).stdout);
    expect(json.serves.map((r: ServeListRow) => [r.repo, r.state]).sort()).toEqual([[idle, 'not running'], [gone, 'missing']].sort());
    expect(Object.keys(json.serves[0]).sort()).toEqual(['embed', 'lastRequestAt', 'link', 'pid', 'port', 'repo', 'startedAt', 'state', 'version']);
    expect(fs.readFileSync(keyFile, 'utf8')).toBe(before);
  }, SPAWN_TIMEOUT_MS * 2);

  it.each([
    [['--list', '--port', '4174'], '--list cannot be used with --port'],
    [['--list', '--new-key'], '--list cannot be used with --new-key'],
    [['--list', '--link'], '--list cannot be used with --link'],
    [['--json'], '--json is for --list only'],
  ])('%j is refused (exit 1) and writes nothing', (args, message) => {
    const userDir = tempDir();
    const r = cli(userDir, args);
    expect(r.status).toBe(1);
    expect(r.stderr + r.stdout).toContain(message);   // with --json the error is the JSON object on stdout
    expect(fs.existsSync(path.join(userDir, 'serve-keys.json'))).toBe(false);
  }, SPAWN_TIMEOUT_MS);
});
