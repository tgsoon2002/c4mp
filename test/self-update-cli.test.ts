import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import * as http from 'http';
import { spawnSync } from 'child_process';
import { runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';
import { TOOL_VERSION } from '../src/constants';
import { runUpdate } from '../src/selfUpdate';
import type { UpdateEnv } from '../src/selfUpdate';

// b1320: the real dist/bin/cli.js. Never the real GitHub: the personal folder is a temp folder and the update API
// points at a closed local port.

const VERSION = TOOL_VERSION.split('@')[1];
let home: string;
beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-updcli-'));
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const base = (): NodeJS.ProcessEnv => ({
  ...process.env,
  CI: '',
  C4MP_USER_DIR: home,
  C4PM_USER_DIR: home,
  C4MP_UPDATE_API: 'http://127.0.0.1:9/none',
});

describe('c4mp --version', () => {
  it('piped (not a terminal): exactly the version, exit 0, no request, no cache file', () => {
    const r = runCli(['--version'], { env: base() });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${VERSION}\n`);
    expect(fs.existsSync(path.join(home, 'update-check.json'))).toBe(false);
  }, SPAWN_TIMEOUT_MS);

  it('-V and C4MP_NO_UPDATE_CHECK=1: the same', () => {
    const r = runCli(['-V'], { env: { ...base(), C4MP_NO_UPDATE_CHECK: '1' } });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${VERSION}\n`);
  }, SPAWN_TIMEOUT_MS);
});

// The real runUpdate with the real fetch and a real child process, against a fake GitHub on 127.0.0.1 (port 0).
// The "new binary" is a shell script that writes the arguments it was started with into a file: that proves the
// install call (install --yes --old backup --dir <folder>) after the checksum passed.
describe('c4mp update against a fake release server', () => {
  const IS_WIN = process.platform === 'win32';
  const platform = process.platform === 'darwin' ? 'darwin' : 'linux';
  const arch = process.platform === 'darwin' && process.arch === 'arm64' ? 'arm64' : 'x64';
  const NAME = `c4mp-9.9.9-${platform}-${arch}`;
  let server: http.Server;
  let baseUrl: string;
  let argsFile: string;
  let script: string;
  const seen: string[] = [];

  beforeAll(async () => {
    argsFile = path.join(home, 'args.txt');
    script = `#!/bin/sh\necho "$@" > '${argsFile}'\necho installed-by-fake\nexit 3\n`;
    const sums = `${crypto.createHash('sha256').update(script).digest('hex')}  ${NAME}\n`;
    server = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url} UA=${req.headers['user-agent']} auth=${req.headers.authorization ?? ''}`);
      if (req.url === '/api/latest') res.end(JSON.stringify({ tag_name: 'v9.9.9', body: 'big release' }));
      else if (req.url === '/dl/v9.9.9/SHA256SUMS') res.end(sums);
      else if (req.url === `/dl/v9.9.9/${NAME}`) res.end(script);
      else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
    baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>(ok => server.close(() => ok()));
  });

  (IS_WIN ? it.skip : it)('--yes: downloads, verifies and starts the new binary with install --yes --old backup --dir <folder>', async () => {
    const out: string[] = [];
    const installDir = path.join(home, 'bin');
    fs.mkdirSync(installDir, { recursive: true });
    const e: UpdateEnv = {
      version: '1.0.0',
      env: { C4MP_UPDATE_API: `${baseUrl}/api/latest`, C4MP_UPDATE_BASE: `${baseUrl}/dl` },
      argv: ['c4mp', 'update'],
      stdoutIsTTY: false,
      stdinIsTTY: false,
      execPath: path.join(installDir, 'c4mp'),
      scriptPath: undefined,
      platform: platform as NodeJS.Platform,
      arch,
      fetch: globalThis.fetch,
      now: () => Date.now(),
      cacheFile: path.join(home, 'cache.json'),
      settings: {},
      ask: async () => false,
      run: (cmd, args, timeoutMs) => {
        const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs });
        return { status: r.status, stdout: r.stdout ?? '' };
      },
      tmpDir: () => fs.mkdtempSync(path.join(home, 'tmp-')),
      out: l => out.push(l),
      err: l => out.push(`ERR ${l}`),
    };
    fs.writeFileSync(e.execPath, '');
    expect(await runUpdate(e, { yes: true })).toBe(3); // the fake's own exit status passes through
    expect(fs.readFileSync(argsFile, 'utf8').trim()).toBe(`install --yes --old backup --dir ${fs.realpathSync(installDir)}`);
    expect(out).toContain('installed-by-fake');
    // only anonymous GETs with the c4mp user agent; nothing else sent
    expect(seen).toHaveLength(3);
    for (const l of seen) {
      expect(l).toMatch(/^GET /);
      expect(l).toContain('UA=c4mp/1.0.0');
      expect(l.endsWith('auth=')).toBe(true);
    }
    expect(fs.readdirSync(home).filter(n => n.startsWith('tmp-'))).toEqual([]);
  }, SPAWN_TIMEOUT_MS);
});
