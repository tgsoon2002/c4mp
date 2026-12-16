// Phase 17 E10 S2: board data (parse a real `board list --json`, filter, owners) and the me rows. No `vscode` import.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCli } from './helpers/runCli';
import { filterBoard, ownersSeen, parseBoardIds, parseBoardList } from '../editors/vscode/src/side/boardData';
import type { BoardChips } from '../editors/vscode/src/side/boardData';
import { meRows, nameOfTypedRow, pickRows, typedRow, validateMeName } from '../editors/vscode/src/side/meRows';
import { themeValueFor } from '../editors/vscode/src/side/themeChoice';
import { validatePort } from '../editors/vscode/src/settings';

let repo = '';
let json = '';
beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-e10s2-'));
  runCli(['init', '--repo', repo]);
  const add = (title: string, owner: string | null, status: string): void => {
    const a = ['board', 'add', '--repo', repo, '--title', title, '--kind', 'task', '--status', status, '--board', 'main', '--yes'];
    runCli(owner ? [...a, '--owner', owner] : a);
  };
  add('One', 'K', 'in-progress');
  add('Two', 'Jay', 'planned');
  add('Three', 'K', 'done');
  add('Four', null, 'planned');
  json = runCli(['board', 'list', '--repo', repo, '--json']).stdout;
}, 120_000);
afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

const chips = (who: 'mine' | 'all', ip: boolean, pl: boolean): BoardChips => ({ who, status: { 'in-progress': ip, planned: pl } });

describe('boardData', () => {
  test('parseBoardList keeps id, title, status, owner, board', () => {
    const items = parseBoardList(json);
    expect(items).toHaveLength(4);
    expect(items[0]).toEqual({ id: 'b1', title: 'One', status: 'in-progress', owner: 'K', board: 'main' });
    expect(items[3].owner).toBeNull();
    expect(parseBoardIds(json)).toEqual(['main']);
  });
  test('refuses a shape without boards', () => {
    expect(() => parseBoardList('{}')).toThrow('not a board list');
    expect(() => parseBoardList('[1]')).toThrow();
  });
  test('Mine + In progress', () => {
    expect(filterBoard(parseBoardList(json), 'K', chips('mine', true, false)).map((i) => i.id)).toEqual(['b1']);
  });
  test('Mine never shows done; owner compare ignores case and spaces', () => {
    expect(filterBoard(parseBoardList(json), 'k ', chips('mine', false, false)).map((i) => i.id)).toEqual(['b1']);
  });
  test('All with no status chip: every open status, unassigned included, done never', () => {
    expect(filterBoard(parseBoardList(json), 'K', chips('all', false, false)).map((i) => i.id)).toEqual(['b1', 'b2', 'b4']);
  });
  test('Planned chip, and both chips', () => {
    expect(filterBoard(parseBoardList(json), 'K', chips('all', false, true)).map((i) => i.id)).toEqual(['b2', 'b4']);
    expect(filterBoard(parseBoardList(json), 'K', chips('all', true, true)).map((i) => i.id)).toEqual(['b1', 'b2', 'b4']);
  });
  test('Mine with me null shows nothing', () => {
    expect(filterBoard(parseBoardList(json), null, chips('mine', false, false))).toEqual([]);
  });
  test('ownersSeen: distinct, sorted', () => {
    expect(ownersSeen(parseBoardList(json))).toEqual(['Jay', 'K']);
  });
});

describe('meRows', () => {
  test('git name matching no owner asks; rows = owners sorted + last row', () => {
    expect(meRows('Kien', 'git', ['K', 'Jay'])).toEqual({ ask: true, rows: ['Jay', 'K', 'Type a name...'] });
    expect(meRows(null, 'none', ['K']).ask).toBe(true);
  });
  test('me equal to an owner (case and spaces ignored) does not ask', () => {
    expect(meRows(' k ', 'git', ['K']).ask).toBe(false);
  });
  test('source file or env never asks', () => {
    expect(meRows('Kien', 'file', ['K']).ask).toBe(false);
    expect(meRows('Kien', 'env', ['K']).ask).toBe(false);
  });
  test('validateMeName', () => {
    expect(validateMeName('')).not.toBeNull();
    expect(validateMeName('x'.repeat(65))).not.toBeNull();
    expect(validateMeName('a\nb')).not.toBeNull();
    expect(validateMeName('Kien Nguyen')).toBeNull();
  });
  const rows = ['Jay', 'K', 'Type a name...'];
  test('typedRow: a valid new name becomes `Use "<trimmed>"`', () => {
    expect(typedRow('  Kien ', rows)).toBe('Use "Kien"');
  });
  test('typedRow: empty, too long or control chars give null', () => {
    expect(typedRow('', rows)).toBeNull();
    expect(typedRow('   ', rows)).toBeNull();
    expect(typedRow('x'.repeat(65), rows)).toBeNull();
    expect(typedRow('a\nb', rows)).toBeNull();
  });
  test('typedRow: a name equal to an existing row (case ignored) gives null; the last row is not a name', () => {
    expect(typedRow('jay', rows)).toBeNull();
    expect(typedRow(' k ', rows)).toBeNull();
    expect(typedRow('Type a name...', rows)).toBe('Use "Type a name..."');
  });
  test('nameOfTypedRow inverts typedRow; other labels give null', () => {
    expect(nameOfTypedRow(typedRow('Kien Nguyen', rows)!)).toBe('Kien Nguyen');
    expect(nameOfTypedRow(typedRow('say "hi"', rows)!)).toBe('say "hi"');
    expect(nameOfTypedRow('Jay')).toBeNull();
    expect(nameOfTypedRow('Use ""')).toBeNull();
  });
  test('pickRows: typed row first unless an owner contains the value (case ignored), then after the owners', () => {
    const r = ['Jay', 'Kien', 'Type a name...'];
    expect(pickRows('Zed', r)).toEqual(['Use "Zed"', 'Jay', 'Kien', 'Type a name...']);
    expect(pickRows(' ki ', r)).toEqual(['Jay', 'Kien', 'Use "ki"', 'Type a name...']);
    expect(pickRows('kien', r)).toEqual(r);
    expect(pickRows('', r)).toEqual(r);
  });
});

describe('themeValueFor and validatePort', () => {
  test('auto follows the kind; a choice wins', () => {
    expect([1, 2, 3, 4].map((k) => themeValueFor(k, 'auto'))).toEqual(['light', 'dark', 'dark', 'light']);
    expect(themeValueFor(1, 'dark')).toBe('dark');
    expect(themeValueFor(2, 'light')).toBe('light');
  });
  test('validatePort', () => {
    for (const t of ['1023', '65536', '80.5', 'abc', '']) expect(validatePort(t)).toBe('Use a port between 1024 and 65535.');
    expect(validatePort('4815')).toBeNull();
  });
});
