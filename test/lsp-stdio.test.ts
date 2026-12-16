import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { missingLanguageProblem } from '../src/languages/packs/loader';
import { createLspClient } from '../src/lsp/client';
import type { LspDiagnostic } from '../src/lsp/diagnostics';
import { CLI_JS, PROJECT_ROOT, runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';

// Phase 17 E7 (b817): `c4mp lsp` as a real child process (node dist/bin/cli.js lsp), driven with the E2 client over the
// child's stdio, on a tmp copy of test/fixtures/sim-demo-shop with a `.git` marker (4 findings: what c4mp check gives on it).
// C4MP_DEBUG=* is set so the debug lines must land on stderr, never between the frames on stdout.

const FIXTURE = path.join(__dirname, 'fixtures', 'sim-demo-shop');
const SHOP_FINDINGS = 4;

const created: string[] = [];
afterAll(() => {
  for (const d of created) fs.rmSync(d, { recursive: true, force: true });
});

function copyRepo(): string {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-lsp-stdio-')));
  created.push(tmp);
  const root = path.join(tmp, 'shop');
  fs.cpSync(FIXTURE, root, { recursive: true });
  fs.mkdirSync(path.join(root, '.git'));
  return root;
}

/** Every byte is a `Content-Length: n\r\n\r\n` header and a JSON body of n bytes; returns the bodies, throws otherwise. */
function strictFrames(buf: Buffer): unknown[] {
  const out: unknown[] = [];
  let at = 0;
  while (at < buf.length) {
    const end = buf.indexOf('\r\n\r\n', at, 'latin1');
    if (end < 0) throw new Error(`bytes without a header at ${at}: ${JSON.stringify(buf.subarray(at, at + 80).toString())}`);
    const header = buf.subarray(at, end).toString('latin1');
    const m = /^Content-Length: (\d+)$/.exec(header);
    if (!m) throw new Error(`not a frame header at ${at}: ${JSON.stringify(header.slice(0, 80))}`);
    const start = end + 4;
    const stop = start + Number(m[1]);
    if (stop > buf.length) throw new Error(`a frame cut short at ${at}`);
    out.push(JSON.parse(buf.subarray(start, stop).toString('utf8')));
    at = stop;
  }
  return out;
}

const waitFor = async (cond: () => boolean, ms: number): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('c4mp lsp over stdio (child process, sim-demo-shop copy)', () => {
  it('initialize, initialized -> diagnostics totalling 4; executeCommand c4mp.check -> 4; shutdown + exit -> code 0; stdout holds only frames', async () => {
    const root = copyRepo();
    const child = spawn(process.execPath, [CLI_JS, 'lsp', '--repo', root, '--debounce', '50'], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, C4MP_DEBUG: '*' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => stdout.push(c));
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString('utf8'); });
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));

    const published = new Map<string, LspDiagnostic[]>();
    const logs: string[] = [];
    const client = createLspClient(child.stdout, child.stdin, {
      onNotification: (method, params) => {
        const p = params as { uri: string; diagnostics: LspDiagnostic[]; message: string };
        if (method === 'textDocument/publishDiagnostics') published.set(p.uri, p.diagnostics);
        if (method === 'window/logMessage') logs.push(p.message);
      },
    });
    try {
      const init = (await client.request('initialize', { processId: process.pid, rootUri: null, capabilities: {} }, SPAWN_TIMEOUT_MS)) as {
        serverInfo: { name: string };
      };
      expect(init.serverInfo.name).toBe('c4mp');
      client.notify('initialized', {});
      await waitFor(() => logs.some((l) => l.startsWith('c4mp check:')), SPAWN_TIMEOUT_MS);
      expect([...published.values()].flat()).toHaveLength(SHOP_FINDINGS);

      const counts = (await client.request('workspace/executeCommand', { command: 'c4mp.check' }, SPAWN_TIMEOUT_MS)) as Record<string, number>;
      expect(counts.total).toBe(SHOP_FINDINGS);
      expect(counts.critical + counts.warning + counts.info).toBe(SHOP_FINDINGS);

      expect(await client.request('shutdown', null)).toBeNull();
      const t0 = Date.now();
      client.notify('exit', null);   // stdin stays open, as an editor keeps it: the server must still end
      expect(await exited).toBe(0);
      expect(Date.now() - t0).toBeLessThan(10_000);
    } finally {
      client.close();
      child.kill();
    }

    const frames = strictFrames(Buffer.concat(stdout));
    expect(frames.length).toBeGreaterThanOrEqual(4);   // initialize answer, diagnostics, logs, executeCommand and shutdown answers
    expect(stderr).toContain(`c4mp lsp `);
    expect(stderr).toContain(root);
    expect(stderr).toMatch(/\[\w+\] /);   // a C4MP_DEBUG line, on stderr
  }, 3 * SPAWN_TIMEOUT_MS);

  it('b1223: a configured language that is not installed is skipped (stderr line + one showMessage warning); TS findings still come', async () => {
    const root = copyRepo();
    fs.writeFileSync(path.join(root, '.c4pmrc.json'), JSON.stringify({ languages: ['typescript', 'nosuchlang', 'files'] }));
    const child = spawn(process.execPath, [CLI_JS, 'lsp', '--repo', root, '--no-watch'], {
      cwd: PROJECT_ROOT,
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString('utf8'); });
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    const published = new Map<string, LspDiagnostic[]>();
    const logs: string[] = [];
    const shown: { type: number; message: string }[] = [];
    const client = createLspClient(child.stdout, child.stdin, {
      onNotification: (method, params) => {
        const p = params as { uri: string; diagnostics: LspDiagnostic[]; message: string; type: number };
        if (method === 'textDocument/publishDiagnostics') published.set(p.uri, p.diagnostics);
        if (method === 'window/logMessage') logs.push(p.message);
        if (method === 'window/showMessage') shown.push({ type: p.type, message: p.message });
      },
    });
    try {
      const init = (await client.request('initialize', { processId: process.pid, rootUri: null, capabilities: {} }, SPAWN_TIMEOUT_MS)) as {
        serverInfo: { name: string };
      };
      expect(init.serverInfo.name).toBe('c4mp');
      client.notify('initialized', {});
      await waitFor(() => logs.some((l) => l.startsWith('c4mp check:')), SPAWN_TIMEOUT_MS);
      expect([...published.values()].flat()).toHaveLength(SHOP_FINDINGS);
      expect(shown).toHaveLength(1);
      expect(shown[0].type).toBe(2);
      expect(shown[0].message).toContain(`'nosuchlang' (${missingLanguageProblem('nosuchlang')})`);
      expect(await client.request('shutdown', null)).toBeNull();
      client.notify('exit', null);
      expect(await exited).toBe(0);
    } finally {
      client.close();
      child.kill();
    }
    expect(stderr).toContain(`c4mp lsp: language 'nosuchlang' skipped: ${missingLanguageProblem('nosuchlang')}\n`);
    // Every other command keeps refusing (K's stress policy).
    const r = runCli(['check', '--repo', root], { timeout: SPAWN_TIMEOUT_MS });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(missingLanguageProblem('nosuchlang'));
  }, 3 * SPAWN_TIMEOUT_MS);

  it('a --repo that is not a folder: exit 1, `error: <code>: <message>` on stderr, nothing on stdout', () => {
    const missing = path.join(os.tmpdir(), 'c4mp-lsp-no-such-folder');
    const r = runCli(['lsp', '--repo', missing], { input: '', timeout: SPAWN_TIMEOUT_MS });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`error: invalid: --repo is not a directory: ${missing}\n`);
  }, SPAWN_TIMEOUT_MS);

  it('an invalid config: exit 1 before serving, `error: invalid: ...` on stderr, nothing on stdout', () => {
    const root = copyRepo();
    fs.writeFileSync(path.join(root, '.c4pmrc.json'), '{ "languages": 5,\n');
    const r = runCli(['lsp', '--repo', root], { input: '', timeout: SPAWN_TIMEOUT_MS });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/^error: invalid: Invalid JSON in .*\.c4pmrc\.json/);
  }, SPAWN_TIMEOUT_MS);
});
