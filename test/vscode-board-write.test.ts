// Phase 17 E10 S2 (b1137): board writes (argv) and readMe/setMe against the real CLI. No `vscode` import.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCli } from './helpers/runCli';
import { MOVE_STATUSES, NEW_ITEM_KINDS, newItemArgv, statusArgv } from '../editors/vscode/src/side/boardWrite';
import { parseBoardList } from '../editors/vscode/src/side/boardData';
import { readMe, setMe } from '../editors/vscode/src/me';
import type { RunFn } from '../editors/vscode/src/me';

let repo = '';
let home = '';
beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-e10s2w-'));
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-e10s2h-'));
  runCli(['init', '--repo', repo]);
}, 120_000);
afterAll(() => {
  fs.rmSync(repo, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

const form = { title: 'Fix "the" #1 thing', kind: 'task' as const, status: 'planned' as const, me: 'K' as string | null, board: 'main' };

describe('newItemArgv', () => {
  test('title with spaces, quotes and # stays ONE item', () => {
    const a = newItemArgv('/r', form);
    expect(Array.isArray(a)).toBe(true);
    expect(a[a.indexOf('--title') + 1]).toBe('Fix "the" #1 thing');
    expect(a.slice(0, 4)).toEqual(['board', 'add', '--repo', '/r']);
    expect(a[a.length - 1]).toBe('--yes');
  });
  test('each kind follows --kind; me null gives no --owner', () => {
    for (const k of NEW_ITEM_KINDS) expect(newItemArgv('/r', { ...form, kind: k })[newItemArgv('/r', { ...form, kind: k }).indexOf('--kind') + 1]).toBe(k);
    expect(newItemArgv('/r', { ...form, me: null })).not.toContain('--owner');
    expect(newItemArgv('/r', form)).toContain('--owner');
  });
  test('NEW_ITEM_KINDS: four, in K order, equal to the CLI list minus decision and question', () => {
    expect([...NEW_ITEM_KINDS]).toEqual(['task', 'bug', 'feature', 'issue']);
    const help = runCli(['board', 'add', '--help']).stdout.replace(/\s+/g, ' ');
    const m = /--kind <kind> ([a-z, ]+?)(?: \(| --| \()/.exec(help);
    const cli = (m ? m[1] : '').split(',').map((s) => s.trim()).filter((s) => s && s !== 'decision' && s !== 'question');
    expect([...cli].sort()).toEqual([...NEW_ITEM_KINDS].sort());
  });
});

describe('statusArgv', () => {
  test('exact arrays, board set, never board move', () => {
    expect(statusArgv('/r', 'b3', 'planned')).toEqual(['board', 'set', 'b3', '--status', 'planned', '--repo', '/r', '--yes']);
    expect(statusArgv('/r', 'b3', 'in-progress')).toEqual(['board', 'set', 'b3', '--status', 'in-progress', '--repo', '/r', '--yes']);
    expect(statusArgv('/r', 'b3', 'done')).toEqual(['board', 'set', 'b3', '--status', 'done', '--repo', '/r', '--yes']);
    for (const s of MOVE_STATUSES) expect(statusArgv('/r', 'b1', s)).not.toContain('move');
  });
  test('REAL run: board add then done shows status done', () => {
    const add = runCli(newItemArgv(repo, form));
    expect(add.status).toBe(0);
    const mv = runCli(statusArgv(repo, 'b1', 'done'));
    expect(mv.status).toBe(0);
    const items = parseBoardList(runCli(['board', 'list', '--repo', repo, '--json']).stdout);
    expect(items.find((i) => i.id === 'b1')?.status).toBe('done');
    expect(items.find((i) => i.id === 'b1')?.title).toBe('Fix "the" #1 thing');
  });
});

describe('readMe / setMe (real CLI)', () => {
  const run: RunFn = async (args) => {
    const r = runCli(args, { cwd: repo, env: { ...process.env, HOME: home, USERPROFILE: home, C4MP_ME: '' } });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  test('setMe passes the name as one argv item, readMe reads it back', async () => {
    const seen: string[][] = [];
    await setMe(async (a) => (seen.push(a), run(a)), `O'Neil "Q" Kim`);
    expect(seen[0]).toEqual(['config', 'set', 'me', `O'Neil "Q" Kim`]);
    const m = await readMe(run);
    expect(m.me).toBe(`O'Neil "Q" Kim`);
    expect(m.source).not.toBe('git');
  });
  test('readMe on a failing run is null/none; setMe throws the first stderr line', async () => {
    expect(await readMe(async () => ({ code: 1, stdout: '', stderr: 'x' }))).toEqual({ me: null, source: 'none' });
    await expect(setMe(async () => ({ code: 1, stdout: '', stderr: '\nbad name\nmore' }), 'x')).rejects.toThrow('bad name');
  });
});
