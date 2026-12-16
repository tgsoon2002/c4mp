import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { adoptDecision, hideKey, parseServeLink, parseServeStatus, parseServeUrl, probeEmbedded, serveArgv, serveLinkInfo, ServeStartError, splitLink, startServe } from '../editors/vscode/src/serveProcess';

const KEY = 'A'.repeat(43);
const LINK = `http://127.0.0.1:4815/#t=${KEY}`;
const stub = (code: string) => ({ command: process.execPath, args: ['-e', code, '--'] });

describe('parseServeUrl', () => {
  it('accepts the real line', () => {
    expect(parseServeUrl(`c4mp serve: ${LINK}`)).toEqual({ url: LINK, port: 4815 });
    expect(parseServeUrl(`c4mp serve: ${LINK}\n`)?.port).toBe(4815);
  });
  it('refuses localhost, a short token, port 0, trailing text', () => {
    expect(parseServeUrl(`c4mp serve: http://localhost:4170/#t=${KEY}`)).toBeNull();
    expect(parseServeUrl('c4mp serve: http://127.0.0.1:4170/#t=abc')).toBeNull();
    expect(parseServeUrl(`c4mp serve: http://127.0.0.1:0/#t=${KEY}`)).toBeNull();
    expect(parseServeUrl(`c4mp serve: http://127.0.0.1:70000/#t=${KEY}`)).toBeNull();
    expect(parseServeUrl(`c4mp serve: ${LINK} extra`)).toBeNull();
    expect(parseServeUrl(`other: ${LINK}`)).toBeNull();
  });
});

describe('parseServeLink', () => {
  it('link and running / not running', () => {
    expect(parseServeLink(`${LINK}\nrunning\n`)).toEqual({ link: LINK, running: true });
    expect(parseServeLink(`${LINK}\nnot running\n`)).toEqual({ link: LINK, running: false });
  });
  it('no link yet', () => {
    expect(parseServeLink('no link yet: run c4mp serve once\n')).toEqual({ link: null, running: false });
  });
});

describe('small helpers', () => {
  it('hideKey, splitLink, serveArgv, parseServeStatus', () => {
    expect(hideKey(`x ${LINK}`)).toBe('x http://127.0.0.1:4815/#t=<hidden>');
    expect(splitLink(LINK)).toEqual({ port: 4815, key: KEY });
    expect(serveArgv('/r', null, ['--lang', 'ts'])).toEqual(['serve', '--repo', '/r', '--no-open', '--embed', 'vscode', '--lang', 'ts']);
    expect(serveArgv('/r', 4900, [])).toContain('4900');
    expect(parseServeStatus('{"embed":"vscode"}').embedded).toBe(true);
    expect(parseServeStatus('{"embed":null}').embedded).toBe(false);
    expect(parseServeStatus('nope').embedded).toBe(false);
  });
  it('adoptDecision: spawn, adopt, refuse', () => {
    expect(adoptDecision({ link: null, running: false }, false)).toEqual({ kind: 'spawn' });
    expect(adoptDecision({ link: LINK, running: false }, true)).toEqual({ kind: 'spawn' });
    expect(adoptDecision({ link: LINK, running: true }, true)).toEqual({ kind: 'adopt', link: LINK, port: 4815 });
    expect(adoptDecision({ link: LINK, running: true }, false)).toEqual({ kind: 'refuse', link: LINK, port: 4815 });
  });
  it('serveLinkInfo parses stdout, and a failing run means not running', async () => {
    const ok = await serveLinkInfo({ command: 'c4mp', args: [] }, '/r', async () => ({ code: 0, stdout: `${LINK}\nrunning\n`, stderr: '' }));
    expect(ok).toEqual({ link: LINK, running: true });
    const bad = await serveLinkInfo({ command: 'c4mp', args: [] }, '/r', async () => ({ code: 1, stdout: '', stderr: 'x' }));
    expect(bad).toEqual({ link: null, running: false });
    const thrown = await serveLinkInfo({ command: 'c4mp', args: [] }, '/r', async () => { throw new Error('x'); });
    expect(thrown.running).toBe(false);
  });
  it('probeEmbedded asks /api/status with the token header', async () => {
    let seen = '';
    const srv = http.createServer((req, res) => {
      seen = String(req.headers['x-c4pm-token']);
      res.end('{"embed":"vscode"}');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;
    try {
      expect(await probeEmbedded(`http://127.0.0.1:${port}/#t=${KEY}`)).toBe(true);
      expect(seen).toBe(KEY);
    } finally {
      srv.close();
    }
    expect(await probeEmbedded(`http://127.0.0.1:${port}/#t=${KEY}`, 500)).toBe(false);
  });
});

describe('startServe with stub processes', () => {
  it('resolves on the url line, logs it without the key, stop ends the process', async () => {
    const logs: string[] = [];
    const p = await startServe(stub(`console.log("hello");console.log("c4mp serve: ${LINK}");setInterval(()=>{},1000)`), process.cwd(), { port: null, extraArgs: [], timeoutMs: 10000, log: (l) => logs.push(l) });
    expect(p.url).toBe(LINK);
    expect(p.port).toBe(4815);
    expect(logs.join('\n')).not.toContain(KEY);
    expect(logs).toContain('c4mp serve: http://127.0.0.1:4815/#t=<hidden>');
    const exits: (number | null)[] = [];
    p.onExit((c) => exits.push(c));
    await p.stop();
    await p.stop(); // idempotent
    expect(exits.length).toBe(1);
  });
  it('a process that ignores SIGTERM is killed after killAfterMs', async () => {
    const p = await startServe(stub(`process.on("SIGTERM",()=>{});console.log("c4mp serve: ${LINK}");setInterval(()=>{},1000)`), process.cwd(), { port: null, extraArgs: [], timeoutMs: 10000, killAfterMs: 300 });
    const t0 = Date.now();
    await p.stop();
    expect(Date.now() - t0).toBeLessThan(5000);
  });
  it('onExit fires when the process ends by itself', async () => {
    const p = await startServe(stub(`console.log("c4mp serve: ${LINK}");setTimeout(()=>process.exit(3),200)`), process.cwd(), { port: null, extraArgs: [], timeoutMs: 10000 });
    const code = await new Promise<number | null>((r) => p.onExit(r));
    expect(code).toBe(3);
  });
  it('silent stub: rejected and killed after timeoutMs', async () => {
    const err = await startServe(stub('setInterval(()=>{},1000)'), process.cwd(), { port: null, extraArgs: [], timeoutMs: 400 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServeStartError);
    expect((err as ServeStartError).kind).toBe('timeout');
  });
  it('port in use: rejected with that line', async () => {
    const err = await startServe(stub('console.error("port 4170 is in use. Stop the other serve or pass --port.");process.exit(1)'), process.cwd(), { port: 4170, extraArgs: [], timeoutMs: 10000 }).catch((e: unknown) => e);
    expect((err as ServeStartError).kind).toBe('port-in-use');
    expect((err as Error).message).toContain('port 4170 is in use');
  });
  it('other failure: first stderr line', async () => {
    const err = await startServe(stub('console.error("boom");process.exit(2)'), process.cwd(), { port: null, extraArgs: [], timeoutMs: 10000 }).catch((e: unknown) => e);
    expect((err as ServeStartError).kind).toBe('failed');
    expect((err as Error).message).toBe('boom');
  });
  it('a missing program rejects', async () => {
    const err = await startServe({ command: '/no/such/c4mp-x', args: [] }, process.cwd(), { port: null, extraArgs: [], timeoutMs: 5000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServeStartError);
  });
});

describe('startServe against the real c4mp serve --embed vscode', () => {
  const cli = path.resolve(__dirname, '..', 'dist', 'bin', 'cli.js');
  it('url arrives, GET / as an iframe is 200, stop frees the port', async () => {
    if (!fs.existsSync(cli)) {
      console.warn('not run: Project/dist is not built');
      return;
    }
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-e12b-'));
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    const oldUser = process.env.C4MP_USER_DIR;
    process.env.C4MP_USER_DIR = path.join(tmp, 'home');
    try {
      execFileSync('git', ['init', '-q', '.'], { cwd: repo });
      fs.writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
      execFileSync(process.execPath, [cli, 'init', '--repo', repo], { cwd: repo, stdio: 'pipe' });
      let p;
      const serveLog: string[] = [];
      try {
        p = await startServe({ command: process.execPath, args: [cli] }, repo, { port: 0, extraArgs: [], timeoutMs: 90000, log: (l) => serveLog.push(l) });
      } catch (e) {
        if (/EMFILE|EPERM|EACCES/.test(String(e))) {
          console.warn(`not run: sandbox (${String(e)})`);
          return;
        }
        throw e;
      }
      const parts = splitLink(p.url);
      expect(parts).not.toBeNull();
      const status = await new Promise<number>((resolve) => {
        http.get({ agent: false, host: '127.0.0.1', port: p.port, path: '/', headers: { Host: `127.0.0.1:${p.port}`, 'Sec-Fetch-Dest': 'iframe', 'Sec-Fetch-Site': 'cross-site' } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        }).on('error', () => resolve(0));
      });
      if (status === 0 && serveLog.some((l) => /EMFILE/.test(l))) {
        console.warn('not run: sandbox (the serve died with EMFILE in its file watcher); the URL line and stop() were checked');
        await p.stop();
        return;
      }
      expect(status).toBe(200);
      await p.stop();
      const free = await new Promise<boolean>((resolve) => {
        const s = net.createServer();
        s.once('error', () => resolve(false));
        s.listen(p.port, '127.0.0.1', () => s.close(() => resolve(true)));
      });
      expect(free).toBe(true);
    } finally {
      if (oldUser === undefined) delete process.env.C4MP_USER_DIR;
      else process.env.C4MP_USER_DIR = oldUser;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 150000);
});
