import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { startServe, stopServes, serveStopLines, selectServesToStop, pidOnPort, requestShutdown } from '../src/cli/serveCmd';
import type { ServeRun, ServeListRow } from '../src/cli/serveCmd';
import { servePortFor, serveKeyFor } from '../src/serve/identity';
import { createServeServer } from '../src/serve/server';
import { newToken } from '../src/serve/security';
import { initProject } from '../src/init';
import { CLI_JS, SPAWN_TIMEOUT_MS } from './helpers/runCli';
import type { LiveModel, LiveState } from '../src/page/liveModel';

// b1038: c4mp serve --stop and POST /api/shutdown. Serves run in process on their kept port; a temp repo whose kept
// port is taken (or is a personal serve's) is skipped so this test never talks to a serve it did not start.

const tmps: string[] = [];
const runs: ServeRun[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  for (const r of runs.splice(0)) await r.stop();
  for (const c of children.splice(0)) { if (c.exitCode === null && c.signalCode === null) c.kill('SIGTERM'); }
});
afterAll(() => { for (const t of tmps) fs.rmSync(t, { recursive: true, force: true }); });

const PERSONAL_SERVE_PORTS = new Set([4182, 4226, 4249]);

function tempDir(): string {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-stop-')));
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

async function makeRepoOnFreePort(): Promise<string> {
  for (let i = 0; i < 60; i++) {
    const repo = tempDir();
    fs.mkdirSync(path.join(repo, '.git'));
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'stop-demo' }));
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

const tokenOf = (url: string): string => /#t=(.+)$/.exec(url)![1];

async function untilDown(port: number): Promise<void> {
  for (let i = 0; i < 50; i++) {
    try {
      await get(port, '/api/status');
    } catch {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error(`port ${port} still answers`);
}

async function serveOn(repo: string, keyFile: string): Promise<ServeRun> {
  const run = await startServe(repo, {}, { debounceMs: 50, open: false, keyFile, out: () => {}, err: () => {} });
  runs.push(run);
  return run;
}

function row(partial: Partial<ServeListRow> & { repo: string }): ServeListRow {
  return { port: 4170, link: 'http://127.0.0.1:4170/#t=x', state: 'running', pid: 1, startedAt: 't', lastRequestAt: 't', version: '1', embed: null, ...partial };
}

describe('selectServesToStop / serveStopLines (b1038)', () => {
  const now = Date.parse('2026-12-14T12:00:00.000Z');

  it('dry-run text lists would-stop without stopping; idle and named repos skip the rest', () => {
    const a = row({ repo: '/a', lastRequestAt: new Date(now - 3 * 3600000).toISOString() });
    const b = row({ repo: '/b', lastRequestAt: new Date(now - 10 * 60000).toISOString() });
    const idle = row({ repo: '/c', state: 'not running', lastRequestAt: null, startedAt: null, pid: null });
    const picked = selectServesToStop([a, b, idle], { repos: null, idleHours: 2, now });
    expect(picked.stop.map(r => r.repo)).toEqual(['/a']);
    expect(picked.skipped.map(s => [s.repo, s.reason])).toEqual([['/b', 'idle 10m'], ['/c', 'not running']]);
    expect(serveStopLines({ stopped: [], wouldStop: picked.stop, skipped: picked.skipped }, now)).toEqual([
      'would stop  /a  http://127.0.0.1:4170/#t=x',
      'skipped  /b  idle 10m',
      'skipped  /c  not running',
      'pass --yes to stop',
    ]);
    expect(serveStopLines({ stopped: [], wouldStop: [], skipped: [] }, now)).toEqual(['no serve to stop']);
  });
});

describe('c4mp serve --stop (b1038)', () => {
  it('dry run lists without stopping; --yes stops this repo; --all stops every running serve', async () => {
    const keyFile = path.join(tempDir(), 'serve-keys.json');
    const a = await makeRepoOnFreePort();
    const b = await makeRepoOnFreePort();
    const runA = await serveOn(a, keyFile);
    const runB = await serveOn(b, keyFile);
    const tokenA = tokenOf(runA.url);

    const dry = await stopServes({ keyFile, repos: [a], idleHours: null, yes: false, now: Date.now() });
    expect(dry.wouldStop.map(r => r.repo)).toEqual([a]);
    expect(dry.stopped).toEqual([]);
    expect((await get(runA.port, '/api/status', tokenA)).status).toBe(200);

    const one = await stopServes({ keyFile, repos: [a], idleHours: null, yes: true, now: Date.now() });
    expect(one.stopped.map(r => r.repo)).toEqual([a]);
    await untilDown(runA.port);

    const rest = await stopServes({ keyFile, repos: null, idleHours: null, yes: true, now: Date.now() });
    expect(rest.stopped.map(r => r.repo)).toEqual([b]);
    await untilDown(runB.port);
  }, 30000);

  it('--idle skips a fresh serve and would stop one idle long enough', async () => {
    const keyFile = path.join(tempDir(), 'serve-keys.json');
    const repo = await makeRepoOnFreePort();
    await serveOn(repo, keyFile);
    const now = Date.now();
    const fresh = await stopServes({ keyFile, repos: null, idleHours: 2, yes: false, now });
    expect(fresh.wouldStop).toEqual([]);
    expect(fresh.skipped.some(s => s.repo === repo && s.reason.startsWith('idle '))).toBe(true);

    const later = await stopServes({ keyFile, repos: null, idleHours: 2, yes: false, now: now + 3 * 3600000 });
    expect(later.wouldStop.map(r => r.repo)).toEqual([repo]);
    expect((await get(later.wouldStop[0].port, '/api/status', tokenOf(later.wouldStop[0].link))).status).toBe(200);
  }, 30000);

  it('a serve without /api/shutdown (0.11.0) prints old version: Ctrl+C or kill <pid>', async () => {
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
      const report = await stopServes({ keyFile, repos: [repo], idleHours: null, yes: true, now: Date.now() });
      expect(report.stopped).toEqual([]);
      const reason = report.skipped.find(s => s.repo === repo)?.reason ?? '';
      expect(reason).toMatch(/^old version: Ctrl\+C or kill( \d+)?$/);
      if (reason.includes('kill ')) {
        expect(reason).toBe(`old version: Ctrl+C or kill ${pidOnPort(port)}`);
      }
      expect(serveStopLines(report, Date.now())[0]).toContain('old version: Ctrl+C or kill');
    } finally {
      await new Promise<void>(resolve => old.close(() => resolve()));
    }
  }, 30000);
});

describe('POST /api/shutdown (b1038)', () => {
  function live(): LiveModel {
    const s: LiveState = { generation: 1, dataJson: '{}', stamps: { plan: 'a', board: 'b', marks: 'c' }, building: false, error: null };
    return { current: () => s, waitFor: async () => s, stop() {} };
  }

  function post(port: number, pathName: string, headers: Record<string, string>): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port, method: 'POST', path: pathName, headers: { Host: `127.0.0.1:${port}`, ...headers }, agent: false,
      }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', d => (text += d));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('refuses a missing or wrong key and a non-localhost Host; a good call answers then closes', async () => {
    const token = newToken();
    const server = createServeServer({ live: live(), token, port: 0, waitMs: 300 });
    const { port } = await server.listen();
    const origin = `http://127.0.0.1:${port}`;
    expect((await post(port, '/api/shutdown', { Origin: origin })).status).toBe(401);
    expect((await post(port, '/api/shutdown', { Origin: origin, 'X-C4PM-Token': 'x'.repeat(43) })).status).toBe(401);
    expect((await post(port, '/api/shutdown', { Origin: origin, 'X-C4PM-Token': token, Host: `evil.test:${port}` })).status).toBe(403);

    const good = await requestShutdown(port, token, 3000);
    expect(good).toEqual({ code: 200, body: '{"ok":true}' });
    await untilDown(port);
  }, 15000);
});

describe('c4mp serve --stop: the command (b1038)', () => {
  const cli = (userDir: string, args: string[]) =>
    spawnSync(process.execPath, [CLI_JS, 'serve', ...args], { encoding: 'utf8', env: { ...process.env, C4PM_USER_DIR: userDir, C4MP_USER_DIR: userDir }, timeout: SPAWN_TIMEOUT_MS });

  const URL_LINE = /^c4mp serve: (http:\/\/127\.0\.0\.1:(\d+)\/#t=([A-Za-z0-9_-]{43}))$/;

  /** A serve in its own process so spawnSync --stop can POST /api/shutdown (jest's loop is blocked during spawnSync). */
  function spawnServeChild(repo: string, userDir: string): { proc: ChildProcess; waitUrl: Promise<RegExpMatchArray>; exit: Promise<number | null> } {
    const proc = spawn(process.execPath, [CLI_JS, 'serve', '--repo', repo, '--no-open'], {
      env: { ...process.env, C4PM_USER_DIR: userDir, C4MP_USER_DIR: userDir },
    });
    children.push(proc);
    const exit = new Promise<number | null>(resolve => proc.once('exit', code => resolve(code)));
    let buf = '';
    const waitUrl = new Promise<RegExpMatchArray>((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; reject(new Error(`no serve URL: ${buf}`)); } }, SPAWN_TIMEOUT_MS);
      proc.stdout!.setEncoding('utf8');
      proc.stdout!.on('data', (d: string) => {
        buf += d;
        for (const line of buf.split('\n')) {
          const m = URL_LINE.exec(line);
          if (m && !done) { done = true; clearTimeout(timer); resolve(m); }
        }
      });
      proc.on('exit', code => { if (!done) { done = true; clearTimeout(timer); reject(new Error(`serve exited ${code}: ${buf}`)); } });
    });
    return { proc, waitUrl, exit };
  }

  it('dry run prints would stop; --yes stops; --all without --stop is refused', async () => {
    const userDir = tempDir();
    const repo = await makeRepoOnFreePort();
    const child = spawnServeChild(repo, userDir);
    const m = await child.waitUrl;
    const url = m[1];
    const port = Number(m[2]);
    const dry = cli(userDir, ['--stop', '--repo', repo]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain(`would stop  ${repo}  ${url}`);
    expect(dry.stdout).toContain('pass --yes to stop');
    expect((await get(port, '/api/status', m[3])).status).toBe(200);

    const yes = cli(userDir, ['--stop', '--yes', '--repo', repo]);
    expect(yes.status).toBe(0);
    expect(yes.stdout).toContain(`stopped  ${repo}  ${url}`);
    const code = await Promise.race([child.exit, new Promise<string>(r => setTimeout(() => r('timeout'), 5000))]);
    expect(code).toBe(0);
    await untilDown(port);

    const all = cli(userDir, ['--all']);
    expect(all.status).toBe(1);
    expect(all.stderr + all.stdout).toContain('--all, --idle and --yes are for --stop only');
  }, SPAWN_TIMEOUT_MS);
});
