import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync, ChildProcess } from 'child_process';
import { Command } from 'commander';
import {
  acquireProjectWriteLock,
  acquireProjectWriteLockAsync,
  holdsProjectWriteLock,
  withProjectWriteLock,
  writeLockFileOf,
  WriteLockBusyError,
} from '../src/util/writeLock';
import { commandWritesProject } from '../src/cli/writeLockCmd';
import { requireProject } from '../src/outputs';
import { boardFileFor } from '../src/board/load';
import { runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';
import { makeBoardRepo } from './helpers/boardHarness';
import { gitInit } from './helpers/gitRepo';
import { tmpDir } from './helpers/tmp';

// b714, b715, b1111: one write lock per project (<projectDir>/write.lock), held across read-check-write.

const WAITING = /^another c4mp write is running \(pid \d+, since \d{4}-\d\d-\d\dT[\d:.]+Z\); waiting\.\.\.$/;

describe('project write lock', () => {
  let dir: string;
  let lock: string;
  const children: ChildProcess[] = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-wlock-'));
    lock = writeLockFileOf(dir);
  });

  afterEach(() => {
    for (const c of children.splice(0)) c.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const deadPid = (): number => spawnSync(process.execPath, ['-e', '']).pid!;

  /** A live process that is not us (sleeps until killed in afterEach). */
  const livePid = (): number => {
    const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    children.push(c);
    return c.pid!;
  };

  const writeLock = (text: string): void => {
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, text);
  };

  /** Another process that holds the lock for 1 s (same `pid time` form). Resolves once it holds it. */
  const startHolder = (): Promise<ChildProcess> =>
    new Promise((resolve, reject) => {
      fs.mkdirSync(path.dirname(lock), { recursive: true });
      const c = spawn(process.execPath, ['-e', `
        const fs = require('fs');
        fs.writeFileSync(process.argv[1], process.pid + ' ' + Date.now(), { flag: 'wx' });
        process.stdout.write('held\\n');
        setTimeout(() => fs.unlinkSync(process.argv[1]), 1000);
      `, lock], { stdio: ['ignore', 'pipe', 'pipe'] });
      children.push(c);
      let out = '';
      c.stdout!.on('data', (d) => { out += d; if (out.includes('held')) resolve(c); });
      c.on('error', reject);
      c.on('exit', (code) => { if (!out.includes('held')) reject(new Error(`holder exited ${code} before taking the lock`)); });
    });

  it('lives in the project folder, holds our pid, is re-entrant and goes away with the outermost release', () => {
    expect(lock).toBe(path.join(dir, 'write.lock'));
    const outer = acquireProjectWriteLock(dir);
    expect(fs.readFileSync(lock, 'utf8')).toMatch(new RegExp(`^${process.pid} \\d+$`));
    const inner = acquireProjectWriteLock(dir);   // the guarded writer inside a CLI command: no wait for itself
    inner();
    inner();   // a second call does nothing
    expect(fs.existsSync(lock)).toBe(true);
    expect(holdsProjectWriteLock(dir)).toBe(true);
    outer();
    expect(fs.existsSync(lock)).toBe(false);
    expect(holdsProjectWriteLock(dir)).toBe(false);
  });

  it('withProjectWriteLock returns fn\'s value, releases when fn throws; a missing project folder is made and locked (b1178); none given = no lock', () => {
    expect(withProjectWriteLock(dir, () => fs.existsSync(lock))).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
    expect(() => withProjectWriteLock(dir, () => { throw new Error('boom'); })).toThrow('boom');
    expect(fs.existsSync(lock)).toBe(false);
    const missing = path.join(dir, 'not-there');
    expect(withProjectWriteLock(missing, () => fs.readFileSync(writeLockFileOf(missing), 'utf8'))).toMatch(new RegExp(`^${process.pid} \\d+$`));
    expect(fs.statSync(missing).isDirectory()).toBe(true);
    expect(fs.existsSync(writeLockFileOf(missing))).toBe(false);
    expect(withProjectWriteLock(null, () => 8)).toBe(8);
  });

  it('a lock held by another process is waited for (one waiting line), then taken', async () => {
    await startHolder();
    const lines: string[] = [];
    const t0 = Date.now();
    const release = acquireProjectWriteLock(dir, { waitMs: 30_000, onWait: (l) => lines.push(l) });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(300);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(WAITING);
    expect(fs.readFileSync(lock, 'utf8')).toMatch(new RegExp(`^${process.pid} `));
    release();
  }, SPAWN_TIMEOUT_MS);

  it.each([
    ['a dead pid', () => `${deadPid()} ${Date.now()}`],
    ['a live pid older than 30 min', () => `${livePid()} ${Date.now() - 31 * 60_000}`],
  ])('a stale lock (%s) is taken over at once, without a waiting line', (_name, text) => {
    writeLock(text());
    const lines: string[] = [];
    const t0 = Date.now();
    const release = acquireProjectWriteLock(dir, { waitMs: 5_000, onWait: (l) => lines.push(l) });
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(lines).toEqual([]);
    expect(fs.readFileSync(lock, 'utf8')).toMatch(new RegExp(`^${process.pid} `));
    release();
  }, SPAWN_TIMEOUT_MS);

  it('held for the whole bounded wait: WriteLockBusyError "gave up after Ns", the holder\'s lock stays', () => {
    const pid = livePid();
    const held = `${pid} ${Date.now()}`;
    writeLock(held);
    let err: unknown;
    try {
      acquireProjectWriteLock(dir, { waitMs: 1_000, onWait: () => undefined });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(WriteLockBusyError);
    expect((err as WriteLockBusyError).message).toMatch(new RegExp(`^another c4mp write is running \\(pid ${pid}\\); gave up after 1s, nothing was written`));
    expect(fs.readFileSync(lock, 'utf8')).toBe(held);
  }, SPAWN_TIMEOUT_MS);

  it('the async form (serve) waits without blocking the event loop, then gives the release', async () => {
    await startHolder();
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 20);
    const release = await acquireProjectWriteLockAsync(dir, { waitMs: 30_000 });
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(5);
    expect(fs.readFileSync(lock, 'utf8')).toMatch(new RegExp(`^${process.pid} `));
    release();
    expect(fs.existsSync(lock)).toBe(false);
  }, SPAWN_TIMEOUT_MS);

  it('the async form gives up with WriteLockBusyError', async () => {
    writeLock(`${livePid()} ${Date.now()}`);
    await expect(acquireProjectWriteLockAsync(dir, { waitMs: 200 })).rejects.toBeInstanceOf(WriteLockBusyError);
  }, SPAWN_TIMEOUT_MS);
});

describe('commandWritesProject', () => {
  const parsed = (name: string, flags: string[], argv: string[]): Command => {
    const cmd = new Command(name).exitOverride();
    for (const f of flags) cmd.option(f);
    cmd.action(() => undefined);
    cmd.parse(argv, { from: 'user' });
    return cmd;
  };

  it('--yes writes; a dry run, plan generate --view storage without --yes and apply-layout --dry-run do not', () => {
    expect(commandWritesProject(parsed('set', ['--yes'], ['--yes']))).toBe(true);
    expect(commandWritesProject(parsed('set', ['--yes'], []))).toBe(false);
    expect(commandWritesProject(parsed('list', ['--json'], ['--json']))).toBe(false);
    expect(commandWritesProject(parsed('generate', ['--view <v>', '--yes'], []))).toBe(true);
    expect(commandWritesProject(parsed('generate-c4', ['--view <v>', '--yes'], []))).toBe(true);
    expect(commandWritesProject(parsed('generate', ['--view <v>', '--yes'], ['--view', 'storage']))).toBe(false);
    expect(commandWritesProject(parsed('generate', ['--view <v>', '--yes'], ['--view', 'storage', '--yes']))).toBe(true);
    expect(commandWritesProject(parsed('apply-layout', ['--dry-run'], []))).toBe(true);
    expect(commandWritesProject(parsed('apply-layout', ['--dry-run'], ['--dry-run']))).toBe(false);
    expect(commandWritesProject(parsed('mark', ['--yes'], ['--yes']))).toBe(false);   // release mark locks in setReleaseMark
  });
});

describe('c4mp write commands and the project write lock (spawned CLI)', () => {
  const children: ChildProcess[] = [];
  afterEach(() => { for (const c of children.splice(0)) c.kill(); });

  const run = (args: string[], env: Record<string, string> = {}) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const c = spawn(process.execPath, [path.join(__dirname, '..', 'dist', 'bin', 'cli.js'), ...args], {
        env: { ...process.env, C4MP_NO_NOTES: '1', ...env },
      });
      let stdout = '';
      let stderr = '';
      c.stdout.on('data', (d) => (stdout += d));
      c.stderr.on('data', (d) => (stderr += d));
      c.on('close', (code) => resolve({ code, stdout, stderr }));
    });

  const livePid = (): number => {
    const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    children.push(c);
    return c.pid!;
  };

  it('a write waits for the held lock and gives up after the bounded wait (exit 1, nothing written); reads and dry runs do not wait', () => {
    const { root } = makeBoardRepo('c4mp-wlock-cli-', null, { plan: false });
    const project = requireProject(root);
    const lock = writeLockFileOf(project.projectDir);
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    const held = `${livePid()} ${Date.now()}`;
    fs.writeFileSync(lock, held);
    const env = { ...process.env, C4MP_NO_NOTES: '1', C4MP_WRITE_WAIT: '1' };

    const write = runCli(['board', 'add', '--repo', root, '--title', 'A', '--kind', 'task', '--yes'], { env });
    expect(write.status).toBe(1);
    expect(write.stderr).toMatch(/another c4mp write is running \(pid \d+, since [^)]+\); waiting\.\.\./);
    expect(write.stderr + write.stdout).toMatch(/gave up after 1s, nothing was written/);
    expect(fs.existsSync(boardFileFor(project))).toBe(false);
    expect(fs.readFileSync(lock, 'utf8')).toBe(held);

    const t0 = Date.now();
    const dry = runCli(['board', 'add', '--repo', root, '--title', 'A', '--kind', 'task'], { env });
    expect(dry.status).toBe(0);
    expect(dry.stderr).not.toContain('waiting');
    const list = runCli(['board', 'list', '--repo', root], { env });
    expect(list.stderr).not.toContain('waiting');
    expect(Date.now() - t0).toBeLessThan(SPAWN_TIMEOUT_MS);
  }, SPAWN_TIMEOUT_MS * 2);

  it('four board add --yes at the same time: all four items land with distinct ids, no lock left', async () => {
    const { root } = makeBoardRepo('c4mp-wlock-par-', null, { plan: false });
    const project = requireProject(root);
    const results = await Promise.all([1, 2, 3, 4].map((k) => run(['board', 'add', '--repo', root, '--title', `T${k}`, '--kind', 'task', '--yes'])));
    for (const r of results) expect(r.code).toBe(0);
    const data = JSON.parse(fs.readFileSync(boardFileFor(project), 'utf8')) as { boards: { items: { id: string; title: string }[] }[] };
    const items = data.boards.flatMap((b) => b.items);
    expect(items.map((i) => i.title).sort()).toEqual(['T1', 'T2', 'T3', 'T4']);
    expect(new Set(items.map((i) => i.id)).size).toBe(4);
    expect(fs.existsSync(writeLockFileOf(project.projectDir))).toBe(false);
  }, SPAWN_TIMEOUT_MS * 2);

  it('b1178: the very first writes on a brand-new repo (no .c4mp yet) are locked too: 2-4 parallel board add --yes, 20 rounds, all land', async () => {
    const lost: string[] = [];
    for (let round = 0; round < 20; round++) {
      const n = 2 + (round % 3);   // 2, 3, 4 writers
      const root = gitInit(tmpDir('c4mp-wlock-new-'));
      const titles = Array.from({ length: n }, (_, k) => `R${round}T${k}`);
      const results = await Promise.all(titles.map((t) => run(['board', 'add', '--repo', root, '--title', t, '--kind', 'task', '--yes'])));
      results.forEach((r, k) => { if (r.code !== 0) lost.push(`round ${round} ${titles[k]}: exit ${r.code} ${r.stderr.trim()}`); });
      const project = requireProject(root);
      const data = JSON.parse(fs.readFileSync(boardFileFor(project), 'utf8')) as { boards: { items: { id: string; title: string }[] }[] };
      const items = data.boards.flatMap((b) => b.items);
      const got = items.map((i) => i.title).sort();
      if (JSON.stringify(got) !== JSON.stringify(titles)) lost.push(`round ${round}: wanted ${titles.join(',')}, board has ${got.join(',')}`);
      if (new Set(items.map((i) => i.id)).size !== items.length) lost.push(`round ${round}: duplicate ids`);
      if (fs.existsSync(writeLockFileOf(project.projectDir))) lost.push(`round ${round}: lock left`);
      if (!fs.readFileSync(path.join(root, '.c4mp', '.gitignore'), 'utf8').includes('projects/*/write.lock')) lost.push(`round ${round}: no .gitignore line`);
    }
    expect(lost).toEqual([]);
  }, SPAWN_TIMEOUT_MS * 20);
});
