// Phase 17 E11 S1: the extension's LSP session (no VS Code), against the real `node dist/bin/cli.js lsp` on a copy of
// test/fixtures/sim-demo-shop (4 findings), plus a stand-in child that dies. Needs `npm run build`.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { pathToFileURL, fileURLToPath } from 'url';
import { startLspSession, toDiagnosticItems, restartPolicy } from '../editors/vscode/src/lspSession';
import type { DiagnosticItem } from '../editors/vscode/src/lspSession';
import { CLI_JS, runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';

const FIXTURE = path.join(__dirname, 'fixtures', 'sim-demo-shop');
const created: string[] = [];
afterAll(() => {
  for (const d of created) fs.rmSync(d, { recursive: true, force: true });
});

function copyRepo(): string {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-vsc-lsp-')));
  created.push(tmp);
  const root = path.join(tmp, 'shop');
  fs.cpSync(FIXTURE, root, { recursive: true });
  fs.mkdirSync(path.join(root, '.git'));
  return root;
}

const waitFor = async (cond: () => boolean, ms: number): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

const range = { start: { line: 1, character: 2 }, end: { line: 1, character: 5 } };

describe('toDiagnosticItems', () => {
  it('maps a good publishDiagnostics', () => {
    const r = toDiagnosticItems({ uri: 'file:///a.c4', diagnostics: [{ range, severity: 2, code: 'r1', message: 'm', source: 'c4mp', data: { id: 'x' } }] });
    expect(r).toEqual({ uri: 'file:///a.c4', items: [{ line: 1, character: 2, endLine: 1, endCharacter: 5, severity: 2, code: 'r1', message: 'm', id: 'x' }] });
    expect(toDiagnosticItems({ uri: 'file:///a.c4', diagnostics: [] })).toEqual({ uri: 'file:///a.c4', items: [] });
  });
  it('refuses: no uri, diagnostics not an array, a range missing, severity 9', () => {
    expect(toDiagnosticItems({ diagnostics: [] })).toBeNull();
    expect(toDiagnosticItems({ uri: 'file:///a', diagnostics: 'x' })).toBeNull();
    expect(toDiagnosticItems({ uri: 'file:///a', diagnostics: [{ severity: 1, message: 'm' }] })).toBeNull();
    expect(toDiagnosticItems({ uri: 'file:///a', diagnostics: [{ range, severity: 9, message: 'm' }] })).toBeNull();
    expect(toDiagnosticItems(null)).toBeNull();
  });
  it('file URIs with # and spaces and non-ASCII round-trip through fileURLToPath', () => {
    const p = path.join(os.tmpdir(), 'Project', 'x#Folder', 'a b', 'café.c4');
    const r = toDiagnosticItems({ uri: pathToFileURL(p).toString(), diagnostics: [] });
    expect(r && fileURLToPath(r.uri)).toBe(p);
  });
});

describe('restartPolicy', () => {
  it('3 restarts in 5 minutes with delays 1 s, 3 s, 10 s; the 4th is refused; old deaths expire', () => {
    expect(restartPolicy([], 1000)).toEqual({ restart: true, delayMs: 1000 });
    expect(restartPolicy([1], 1000)).toEqual({ restart: true, delayMs: 3000 });
    expect(restartPolicy([1, 2], 1000)).toEqual({ restart: true, delayMs: 10000 });
    expect(restartPolicy([1, 2, 3], 1000).restart).toBe(false);
    expect(restartPolicy([1, 2, 3], 400_000)).toEqual({ restart: true, delayMs: 1000 });
  });
});

describe('startLspSession against the real server', () => {
  it('items arrive, check() counts equal c4mp check totals, didSave is accepted, stop() ends the child in under 3 s', async () => {
    const root = copyRepo();
    const got = new Map<string, DiagnosticItem[]>();
    const logs: string[] = [];
    const s = startLspSession({
      cmd: { command: process.execPath, args: [CLI_JS] },
      repo: root,
      extraArgs: ['--debounce', '50', '--no-watch'],
      onDiagnostics: (uri, items) => got.set(uri, items),
      onLog: (l) => logs.push(l),
      onExit: (c, w) => logs.push(`exit ${c} ${w}`),
    });
    try {
      await waitFor(() => [...got.values()].flat().length === 4, SPAWN_TIMEOUT_MS);
      const all = [...got.values()].flat();
      expect(all.every((i) => i.severity >= 1 && i.severity <= 3 && i.code !== '' && i.id !== '')).toBe(true);
      for (const uri of got.keys()) expect(fs.existsSync(fileURLToPath(uri))).toBe(true);

      const counts = await s.check().catch((e: Error) => { throw new Error(e.message + ' | ' + logs.join(' / ')); });
      const cli = runCli(['check', '--repo', root, '--format', 'json', '--min-severity', 'info'], { timeout: SPAWN_TIMEOUT_MS });
      const list = JSON.parse(cli.stdout) as { severity: string }[];
      expect(counts.total).toBe(list.length);
      expect(counts.critical).toBe(list.filter((f) => f.severity === 'critical').length);
      expect(counts.warning).toBe(list.filter((f) => f.severity === 'warning').length);
      expect(counts.info).toBe(list.filter((f) => f.severity === 'info').length);

      s.didSave(pathToFileURL(path.join(root, 'package.json')).toString());
    } finally {
      const t0 = Date.now();
      await s.stop();
      expect(Date.now() - t0).toBeLessThan(3000);
    }
  }, 3 * SPAWN_TIMEOUT_MS);
});

describe('startLspSession restart (stand-in child that answers initialize and then dies)', () => {
  const SCRIPT = `
    let buf = Buffer.alloc(0);
    let answered = false;
    const send = (m) => { const b = Buffer.from(JSON.stringify(m)); process.stdout.write('Content-Length: ' + b.length + '\\r\\n\\r\\n'); process.stdout.write(b); };
    process.stdin.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      const t = buf.toString();
      if (!answered && t.includes('"initialize"')) {
        answered = true;
        const id = JSON.parse(t.slice(t.indexOf('{'))).id;
        send({ jsonrpc: '2.0', id, result: { capabilities: {}, serverInfo: { name: 'c4mp', version: '99.0.0' } } });
        setTimeout(() => process.exit(3), 30);
      }
    });`;

  it('restarts three times and not a fourth', async () => {
    const exits: { code: number | null; willRestart: boolean }[] = [];
    let spawned = 0;
    const s = startLspSession({
      cmd: { command: 'unused', args: [] },
      repo: os.tmpdir(),
      extraArgs: [],
      spawn: () => {
        spawned++;
        return spawn(process.execPath, ['-e', SCRIPT], { stdio: ['pipe', 'pipe', 'pipe'] });
      },
      onDiagnostics: () => undefined,
      onLog: () => undefined,
      onExit: (code, willRestart) => exits.push({ code, willRestart }),
      restartDelaysMs: [20, 20, 20],
    });
    await waitFor(() => exits.length === 4, 10_000);
    await s.stop();
    expect(exits.map((e) => e.willRestart)).toEqual([true, true, true, false]);
    expect(exits[0].code).toBe(3);
    expect(spawned).toBe(4);
  }, 20_000);
});

describe('startLspSession: a server that dies before initialize completes', () => {
  it('begin() owns the retry: two spawns in all, no restart-policy launch', async () => {
    let spawned = 0;
    const exits: boolean[] = [];
    const s = startLspSession({
      cmd: { command: 'unused', args: [] },
      repo: os.tmpdir(),
      extraArgs: [],
      spawn: () => {
        spawned++;
        // A fake process whose 'close' arrives while its stdout is still open (no EOF first).
        const fake: any = new EventEmitter();
        fake.stdout = new PassThrough();
        fake.stdin = new PassThrough();
        fake.stderr = new PassThrough();
        fake.kill = () => undefined;
        setTimeout(() => fake.emit('close', 1), 30);
        return fake;
      },
      onDiagnostics: () => undefined,
      onLog: () => undefined,
      onExit: (_c, willRestart) => exits.push(willRestart),
      restartDelaysMs: [20, 20, 20],
    });
    await new Promise((r) => setTimeout(r, 600));
    await s.stop();
    expect(spawned).toBe(2);
    expect(exits).toEqual([]);
  }, 20_000);
});
