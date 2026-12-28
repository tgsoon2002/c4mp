// b1411 (R12): POST api/release-mark of `c4mp serve` writes one line of plan/release-marks.txt, on a temp repo.

import * as fs from 'fs';
import * as path from 'path';
import { initProject } from '../src/init';
import { tryResolveProject, requireProject } from '../src/outputs';
import { createLiveModel, type LiveModel } from '../src/page/liveModel';
import { marksStamp, releaseMarksFile } from '../src/release/readLocal';
import { openProject } from '../src/scan/project';
import { newToken } from '../src/serve/security';
import { createServeServer, type ServeServer } from '../src/serve/server';
import { writeLockFileOf } from '../src/util/writeLock';
import { git, gitCommit, gitInit } from './helpers/gitRepo';
import { serveCall, writeHeaders } from './helpers/serveCall';
import { makeTree, tmpDir } from './helpers/tmp';

jest.setTimeout(60000);

const NOTES = '# Changes\n\n## Unreleased\n\n- soon (b1)\n\n## 1.0.0 (2026-01-01)\n\n- shipped (b2)\n';
const item = (id: string, more: object = {}) => ({ id, title: `title ${id}`, kind: 'task', status: 'done', ...more });
const BOARD = JSON.stringify({
  schemaVersion: 1,
  boards: [{ id: 'work', name: 'Work', items: [item('b1', { closed: '2026-02-01' }), item('b2', { closed: '2025-12-30' }), item('b4', { status: 'planned' }), item('b7', { closed: '2026-02-02' })] }],
}, null, 2) + '\n';
const HEAD = '# my marks\nnext b7 skip # waits\n';

let repo: string;
let file: string;
let live: LiveModel;
let server: ServeServer;
let port: number;
const token = newToken();

beforeAll(async () => {
  repo = gitInit(tmpDir('c4mp-servemark-'));
  git(repo, ['checkout', '-q', '-b', 'main']);
  initProject(repo);
  makeTree(repo, { 'CHANGELOG.md': NOTES });
  const dir = path.join(tryResolveProject(repo)!.projectDir, 'board');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'board.json'), BOARD);
  const configFile = path.join(repo, '.c4mp', 'config.json');
  const config = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : {};
  fs.writeFileSync(configFile, JSON.stringify({ ...config, releases: { targets: [{ id: 'tap', kind: 'homebrew-tap', where: 'o/tap' }] } }, null, 2));
  gitCommit(repo, 'release 1.0.0', { date: '2026-01-01T10:00:00+00:00' });
  makeTree(repo, { 'a.txt': 'a' });
  gitCommit(repo, 'b4: first step', { date: '2026-02-03T10:00:00+00:00' });
  const opened = openProject(repo, {});
  file = releaseMarksFile(repo, opened.config, opened.project)!;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, HEAD);
  live = createLiveModel(repo, {}, { debounceMs: 50 });
  server = createServeServer({ live, token, port: 0, waitMs: 300, repo: { root: repo, cli: {} } });
  ({ port } = await server.listen());
});

afterAll(async () => { await server.close(); });

const marks = () => fs.readFileSync(file, 'utf8');

async function post(body: unknown): Promise<{ status: number; json: any }> {
  const a = await serveCall(port, { method: 'POST', path: '/api/release-mark', headers: writeHeaders(port, token), body: JSON.stringify(body) });
  return { status: a.status, json: JSON.parse(a.text) };
}

async function boot(): Promise<any> {
  const a = await serveCall(port, { method: 'GET', path: '/api/boot', headers: writeHeaders(port, token) });
  return JSON.parse(a.text);
}

/** Wait until the rebuild has read the marks file as it is now. */
async function bootAfter(check: (b: any) => boolean): Promise<any> {
  for (let i = 0; i < 200; i++) {
    const b = await boot();
    if (check(b)) return b;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('serve did not rebuild');
}

const next = (b: any) => b.data.releases.releases.find((r: any) => r.key === 'next');

describe('api/release-mark', () => {
  it('skip, in and clear change only that line; serve rebuilds with the mark and the new stamp', async () => {
    let stamp = (await boot()).stamps.marks;
    const skip = await post({ expect: stamp, release: 'next', item: 'b1', mark: 'skip' });
    expect(skip.status).toBe(200);
    expect(skip.json).toMatchObject({ ok: true, written: true });
    expect(marks()).toBe('# my marks\nnext b1 skip\nnext b7 skip # waits\n');
    stamp = skip.json.stamp;
    const rebuilt = await bootAfter(b => b.stamps.marks === stamp);
    expect(next(rebuilt).items.find((i: any) => i.ref === 'b1').mark).toBe('skip');

    const back = await post({ expect: stamp, release: 'next', item: 'b7', mark: 'in' });
    expect(back.status).toBe(200);
    expect(marks()).toBe('# my marks\nnext b1 skip\nnext b7 in # waits\n');
    const clear = await post({ expect: back.json.stamp, release: 'next', item: 'b1', mark: 'clear' });   // the answer's stamp, no rebuild awaited
    expect(clear.status).toBe(200);
    expect(marks()).toBe('# my marks\nnext b7 in # waits\n');
    await bootAfter(b => b.stamps.marks === clear.json.stamp);
  });

  it('a mentioned item and a skipped target keep their mark in the page data, so they can be toggled back', async () => {
    fs.writeFileSync(file, HEAD);
    const stamp = (await bootAfter(b => next(b).items.find((i: any) => i.ref === 'b7').mark === 'skip')).stamps.marks;
    const a = await post({ expect: stamp, release: 'next', item: 'b4', mark: 'skip' });
    const t = await post({ expect: a.json.stamp, release: 'next', item: 'target:tap', mark: 'skip' });
    expect([a.status, t.status]).toEqual([200, 200]);
    const b = await bootAfter(x => x.stamps.marks === t.json.stamp);
    expect(next(b).mentioned[0]).toMatchObject({ ref: 'b4', pendingMark: 'skip' });
    expect(next(b).targets).toEqual([]);
    expect(next(b).skippedTargets.map((x: any) => x.id)).toEqual(['tap']);
  });

  it('a stale stamp is 409 and nothing is written', async () => {
    fs.writeFileSync(file, HEAD);
    const r = await post({ expect: 'old', release: 'next', item: 'b1', mark: 'skip' });
    expect(r.status).toBe(409);
    expect(r.json.error).toMatchObject({ code: 'changed' });
    expect(marks()).toBe(HEAD);
  });

  it.each([
    ['an item the release does not list', 'next', 'b2', 'release mark: b2 is not in release next'],
    ['a past release', '1.0.0', 'b2', 'release mark: release 1.0.0 is already released'],
    ['no such release', '9.9.9', 'b1', "no release '9.9.9'"],
  ])('%s: 422 with the reason, nothing written', async (_n, release, ref, reason) => {
    fs.writeFileSync(file, HEAD);
    const stamp = (await bootAfter(b => next(b).items.find((i: any) => i.ref === 'b7').mark === 'skip' && !next(b).skippedTargets)).stamps.marks;
    const r = await post({ expect: stamp, release, item: ref, mark: 'skip' });
    expect(r.status).toBe(422);
    expect(r.json.error.message).toContain(reason);
    expect(marks()).toBe(HEAD);
  });

  it('clear removes the line of a released or missing release', async () => {
    fs.writeFileSync(file, `${HEAD}1.0.0 b2 skip\n9.9.9 b1 skip\n`);
    let stamp = marksStamp(marks());
    for (const [release, ref] of [['1.0.0', 'b2'], ['9.9.9', 'b1']]) {
      const r = await post({ expect: stamp, release, item: ref, mark: 'clear' });
      expect(r.status).toBe(200);
      stamp = r.json.stamp;
    }
    expect(marks()).toBe(HEAD);
  });

  it('another c4mp write holds the lock for the whole wait: 409 with the message, nothing written', async () => {
    fs.writeFileSync(file, HEAD);
    const lock = writeLockFileOf(requireProject(repo).projectDir);
    fs.writeFileSync(lock, `${process.ppid} ${Date.now()}`);   // a live process that is not us
    const old = process.env.C4MP_WRITE_WAIT;
    process.env.C4MP_WRITE_WAIT = '0.3';
    try {
      const r = await post({ expect: 'x', release: 'next', item: 'b1', mark: 'skip' });
      expect(r.status).toBe(409);
      expect(r.json.message).toMatch(/^another c4mp write is running/);
      expect(marks()).toBe(HEAD);
    } finally {
      if (old === undefined) delete process.env.C4MP_WRITE_WAIT;
      else process.env.C4MP_WRITE_WAIT = old;
      fs.rmSync(lock, { force: true });
    }
  });

  it.each([
    ['a mark that is not in, skip or clear', { expect: 'x', release: 'next', item: 'b1', mark: 'maybe' }],
    ['an extra key', { expect: 'x', release: 'next', item: 'b1', mark: 'skip', force: true }],
    ['no item', { expect: 'x', release: 'next', mark: 'skip' }],
    ['an empty release', { expect: 'x', release: '', item: 'b1', mark: 'skip' }],
  ])('bad body (%s): 400', async (_n, body) => {
    const before = marks();
    const r = await post(body);
    expect(r.status).toBe(400);
    expect(r.json.message).toContain('api/release-mark takes');
    expect(marks()).toBe(before);
  });
});
