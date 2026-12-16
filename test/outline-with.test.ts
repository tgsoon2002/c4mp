import * as fs from 'fs';
import * as path from 'path';
import { boardFileFor } from '../src/board/load';
import { requireProject } from '../src/outputs';
import { parseWith } from '../src/query/outlineLinks';
import { runCli } from './helpers/runCli';
import { makeRepo, writeSource } from './helpers/planEditHarness';

// Phase 17 N3: `outline <file> --json --with callers,items`: callers and board items per function, one scan.

const SRC = [
  'export function fn(): number {',
  '  return 1;',
  '}',
  '',
  'export class Box {}',
  '',
  'export function g(): number {',
  '  return fn();',
  '}',
  '',
  'export function h(): number {',
  '  return fn() + g();',
  '}',
  '',
].join('\n');

let root: string;
let board: string;
beforeAll(() => {
  const r = makeRepo('c4mp-outline-with-', {});
  root = r.root;
  const link = writeSource(root, r.planDir, 'src/a.ts', SRC);
  fs.writeFileSync(path.join(r.planDir, 'plan.c4'), [
    'specification {',
    '  element system',
    '  element container',
    '  element component',
    '  element function',
    '}',
    'model {',
    "  app = system 'App' {",
    "    api = container 'Api' {",
    "      core = component 'Core' {",
    `        link ${link}#fn`,
    `        fn = function 'fn' { link ${link}#fn  metadata { uid 'u-fn' } }`,
    '      }',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n'));
  board = boardFileFor(requireProject(root));
  fs.mkdirSync(path.dirname(board), { recursive: true });
  fs.writeFileSync(board, JSON.stringify({
    schemaVersion: 1,
    boards: [{ id: 'main', name: 'Main', items: [{ id: 'b1', title: 'One', kind: 'task', status: 'planned', links: ['u-fn'] }] }],
  }));
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const outline = (...extra: string[]) => runCli(['outline', 'src/a.ts', '--repo', root, '--json', ...extra]);
const byName = (r: { stdout: string }, name: string): Record<string, unknown> =>
  (JSON.parse(r.stdout).elements as Record<string, unknown>[]).find((e) => e.name === name)!;

describe('outline --with (N3)', () => {
  it('callers: the count of distinct callers', () => {
    const r = outline('--with', 'callers');
    expect(r.status).toBe(0);
    expect(byName(r, 'fn').callers).toBe(2);
    expect(byName(r, 'fn').items).toBeUndefined();
    expect(byName(r, 'Box')).not.toHaveProperty('callers');
  });
  it('items: the ids of the board items linking the element', () => {
    const r = outline('--with', 'items');
    expect(r.status).toBe(0);
    expect(byName(r, 'fn').items).toEqual(['b1']);
    expect(byName(r, 'g').items).toEqual([]);
    expect(byName(r, 'fn').callers).toBeUndefined();
  });
  it('both', () => {
    const r = outline('--with', 'callers,items');
    expect(byName(r, 'fn')).toMatchObject({ callers: 2, items: ['b1'] });
  });
  it('without --with: no new key', () => {
    const r = outline();
    expect(r.status).toBe(0);
    expect(r.stdout).not.toMatch(/"(callers|items|unresolved)"/);
  });
  it('without a board file: items []', () => {
    fs.renameSync(board, `${board}.off`);
    try {
      expect(byName(outline('--with', 'items'), 'fn').items).toEqual([]);
    } finally {
      fs.renameSync(`${board}.off`, board);
    }
  });
  it('a bad word is refused, exit 1', () => {
    const r = outline('--with', 'x');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--with takes callers, items or both, got 'x'");
  });
  it('parseWith', () => {
    expect([...parseWith('items,callers')].sort()).toEqual(['callers', 'items']);
  });
});
