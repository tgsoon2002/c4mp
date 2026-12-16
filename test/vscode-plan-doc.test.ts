// Phase 17 E10 S2: the c4mp-item read-only tab text (pure parts). No `vscode` import.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCli } from './helpers/runCli';
import { PlanTextStore, itemDocArgv, itemDocText, itemUriParts, parseItemUri } from '../editors/vscode/src/side/planDocText';

describe('item uri', () => {
  test('round trip, also with odd paths', () => {
    const p = itemUriParts('/a b/c&d', 'b7');
    expect(p.scheme).toBe('c4mp-item');
    expect(parseItemUri(p.path, p.query)).toEqual({ repo: '/a b/c&d', id: 'b7' });
  });
  test('bad id or query is refused', () => {
    expect(parseItemUri('/x1', 'repo=%2Fr')).toBeNull();
    expect(parseItemUri('/b1', 'nope')).toBeNull();
    expect(parseItemUri('/b1', 'repo=%E0%A4%A')).toBeNull();
  });
});

describe('item doc text', () => {
  test('success is stdout of the real `board show`; failure is one line', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-e10s2p-'));
    try {
      runCli(['init', '--repo', repo]);
      runCli(['board', 'add', '--repo', repo, '--title', 'Hello', '--kind', 'task', '--board', 'main', '--yes']);
      const r = runCli(itemDocArgv(repo, 'b1'));
      const text = itemDocText({ code: r.status, stdout: r.stdout, stderr: r.stderr }, 'b1');
      expect(text).toContain('Hello');
      expect(itemDocText({ code: 1, stdout: '', stderr: '\nno such item\nmore' }, 'b9')).toBe('Could not show b9: no such item\n');
      // b1279 bug 6: the real failure, whatever stream c4mp writes it to
      const bad = runCli(itemDocArgv(repo, 'b9'));
      expect(bad.status).not.toBe(0);
      expect(itemDocText({ code: bad.status, stdout: bad.stdout, stderr: bad.stderr }, 'b9')).toMatch(/^Could not show b9: .*b9/);
      expect(itemDocText({ code: 1, stdout: "no item 'b9'\n", stderr: '' }, 'b9')).toBe("Could not show b9: no item 'b9'\n");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('PlanTextStore', () => {
  test('put fires a change, take returns the text once and deletes it (no growth, no stale text)', () => {
    const fired: string[] = [];
    const s = new PlanTextStore((k) => fired.push(k));
    s.put('u1', 'plan v1');
    expect(fired).toEqual(['u1']);
    expect(s.take('u1')).toBe('plan v1');
    expect(s.size).toBe(0);
    expect(s.take('u1')).toBeUndefined();
    s.put('u1', 'plan v2');
    expect(fired).toEqual(['u1', 'u1']);
    expect(s.take('u1')).toBe('plan v2');
  });
});
