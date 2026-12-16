import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import { execFile } from 'child_process';
import { startServe } from '../src/cli/serveCmd';
import { migrateDataDir } from '../src/services/migrateDataDir';
import { initProject } from '../src/init';
import { tryResolveProject } from '../src/outputs';
import { servePortFor } from '../src/serve/identity';
import { SERVE_KEYS_FILE } from '../src/util/userFiles';
import { CLI_JS, SPAWN_TIMEOUT_MS } from './helpers/runCli';

// b1035: a c4mp serve running while `c4mp migrate --yes` moves the data folder .c4pm to .c4mp.
// Proven cause (probe, before the fix): the live model's watch roots (plan, board, config folders) are fixed when serve
// starts. After the move the page still rebuilt on a source change, but every plan or board change made in .c4mp was
// never seen: no rebuild, no error, /api/boot answered 200 with the old data for good.

const tmps: string[] = [];
afterAll(() => { for (const t of tmps) fs.rmSync(t, { recursive: true, force: true }); });

const PLAN = (extra: string): string => `model {\n  app = system 'App' {\n    web = container 'Web'\n${extra}  }\n}\n`;

/** A repo whose data folder is the legacy .c4pm (initProject makes .c4mp; it is renamed). */
function makeLegacyRepo(): string {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-migrate-serve-')));
  tmps.push(repo);
  fs.mkdirSync(path.join(repo, '.git'));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'migrate-demo' }));
  fs.writeFileSync(path.join(repo, 'src', 'index.ts'), 'export function a() { return 1; }\n');
  initProject(repo);
  const project = tryResolveProject(repo)!;
  fs.mkdirSync(project.planDir, { recursive: true });
  fs.writeFileSync(path.join(project.planDir, 'arch.c4'), PLAN(''));
  fs.renameSync(path.join(repo, '.c4mp'), path.join(repo, '.c4pm'));
  return repo;
}

function get(port: number, urlPath: string, token: string): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ agent: false, host: '127.0.0.1', port, path: urlPath, headers: { 'X-C4PM-Token': token } }, res => {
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

/** Waits until /api/boot shows a generation above `after` (or the time is up) and returns that answer. */
async function bootAfter(port: number, token: string, after: number, ms = 8000): Promise<{ status: number; json: any }> {
  const until = Date.now() + ms;
  let last = await get(port, '/api/boot', token);
  while (last.json?.generation <= after && Date.now() < until) {
    await new Promise(r => setTimeout(r, 100));
    last = await get(port, '/api/boot', token);
  }
  return last;
}

/** `c4mp migrate` as a child process (async: the serve of this process must stay able to answer while it runs). */
function runMigrate(repo: string, userDir: string, extra: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    execFile(process.execPath, [CLI_JS, 'migrate', '--repo', repo, ...extra], { env: { ...process.env, C4MP_USER_DIR: userDir } }, (err, stdout, stderr) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr });
    });
  });
}

function portFree(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

describe('b1035: serve running while migrate moves the data folder', () => {
  it('the move itself rebuilds, and plan changes made in the new folder are seen afterwards', async () => {
    const repo = makeLegacyRepo();
    const out: string[] = [];
    const run = await startServe(repo, {}, { port: 0, debounceMs: 50, open: false, keyFile: null, out: l => out.push(l), err: l => out.push('ERR ' + l) });
    try {
      const token = tokenOf(run.url);
      expect((await get(run.port, '/api/boot', token)).json.generation).toBe(1);
      expect(migrateDataDir(repo, { yes: true }).status).toBe('moved');
      const moved = await bootAfter(run.port, token, 1);   // no other change: the move alone
      expect(moved.status).toBe(200);
      expect(moved.json.error).toBeNull();
      expect(JSON.stringify(moved.json.data)).toContain('Web');
      fs.writeFileSync(path.join(tryResolveProject(repo)!.planDir, 'arch.c4'), PLAN("    db = container 'DB'\n"));
      const edited = await bootAfter(run.port, token, moved.json.generation);
      expect(edited.json.generation).toBeGreaterThan(moved.json.generation);
      expect(edited.json.error).toBeNull();
      expect(JSON.stringify(edited.json.data)).toContain('DB');
    } finally {
      await run.stop();
    }
  }, SPAWN_TIMEOUT_MS);

  it('migrate says on stderr that this repo\'s serve runs (dry run, --yes, --json field) and says nothing without one', async () => {
    const repo = makeLegacyRepo();
    const kept = servePortFor(repo);
    if (!(await portFree(kept))) { console.warn(`skipped: port ${kept} is busy on this machine`); return; }
    const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-migrate-user-'));
    tmps.push(userDir);
    const keyFile = path.join(userDir, SERVE_KEYS_FILE);
    const quiet = await runMigrate(repo, userDir, []);   // no serve yet
    expect(quiet.stderr).not.toContain('a c4mp serve is running');
    const run = await startServe(repo, {}, { debounceMs: 50, open: false, keyFile, out: () => {}, err: () => {} });
    try {
      const line = `a c4mp serve is running for this repo (${run.url}): restart it after the move`;
      const dry = await runMigrate(repo, userDir, []);
      expect(dry.stderr).toContain(line);
      expect(dry.stdout).toContain('would move');
      const asJson = await runMigrate(repo, userDir, ['--json']);
      expect(asJson.stderr).toBe('');
      expect(JSON.parse(asJson.stdout)).toMatchObject({ status: 'would-move', serveRunning: run.url });
      const done = await runMigrate(repo, userDir, ['--yes']);
      expect(done.code).toBe(0);
      expect(done.stderr).toContain(line);
      expect(done.stdout).toContain('moved .c4pm to .c4mp');
      expect(fs.existsSync(path.join(repo, '.c4mp'))).toBe(true);
    } finally {
      await run.stop();
    }
  }, SPAWN_TIMEOUT_MS);
});
