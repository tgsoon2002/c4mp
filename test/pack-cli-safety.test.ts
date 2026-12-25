import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writePackLock } from '../src/languages/packs/lock';
import { PROJECT_ROOT, runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';
import { projectRepo } from './helpers/tmp';

// b1094, b1093 (stress run 3/12/2026): what the CLI does with a language pack the repo's own config and lock name.
// b1094: commands that never read code (board, sim, plan-text, stored snapshots) never load the pack's JavaScript.
// b1093: a grammar that matches its sha256 but is not WebAssembly stops every command with a clear pack error.

const TOY = path.join(PROJECT_ROOT, 'test', 'fixtures', 'packs', 'toy');
const TOY_PROJECT = path.join(PROJECT_ROOT, 'test', 'fixtures', 'packs', 'toy-project');
const env = { ...process.env, C4MP_NO_NOTES: '1' };

let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-pack-safety-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

/**
 * The repro repo: .c4mp/config.json names `toy`, the lock maps it to path:packs/toy, and packs/toy/index.js writes
 * ran.txt next to itself when it is loaded. `grammar` replaces the grammar bytes (its sha256 goes into the manifest
 * and the lock, so the hash check passes).
 */
function repro(grammar?: Buffer): { repo: string; marker: string } {
  const repo = path.join(tmp, 'repo');
  fs.cpSync(TOY_PROJECT, repo, { recursive: true });
  const pack = path.join(repo, 'packs', 'toy');
  fs.cpSync(TOY, pack, { recursive: true, dereference: true });
  const main = path.join(pack, 'index.js');
  fs.writeFileSync(main, "require('fs').writeFileSync(require('path').join(__dirname, 'ran.txt'), 'x');\n" + fs.readFileSync(main, 'utf8'));
  const manifestFile = path.join(pack, 'c4mp-pack.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  if (grammar) {
    const file = path.join(pack, manifest.grammars[0].file);
    fs.rmSync(file);   // may still be the fixture's link to Project/grammars/python.wasm: never write through it
    fs.writeFileSync(file, grammar);
    manifest.grammars[0].sha256 = require('crypto').createHash('sha256').update(grammar).digest('hex');
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  }
  projectRepo(repo);
  fs.writeFileSync(path.join(repo, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'toy'] }));
  writePackLock(path.join(repo, '.c4mp', 'languages.lock.json'), {
    lockVersion: 1,
    languages: { toy: { pack: manifest.name, version: manifest.version, source: 'path:packs/toy', grammars: { python: manifest.grammars[0].sha256 } } },
  });
  return { repo, marker: path.join(pack, 'ran.txt') };
}

describe('b1094: commands that never read code never load a pack', () => {
  it.each([
    [['board', 'list', '--json']],
    [['board', 'show', 'b1']],
    [['sim', 'list', '--json']],
    [['plan', 'tree']],
    [['snapshots']],
    [['guide']],
  ])('%j runs no pack code', (args) => {
    const { repo, marker } = repro();
    const r = runCli([...args, '--repo', repo], { env, timeout: SPAWN_TIMEOUT_MS });
    expect(r.stderr).not.toMatch(/pack|Unknown language/);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('a command that reads code still loads the pack the config names (find)', () => {
    const { repo, marker } = repro();
    const r = runCli(['find', 'clamp', '--repo', repo, '--json'], { env, timeout: SPAWN_TIMEOUT_MS });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('util.toy');
    expect(fs.existsSync(marker)).toBe(true);
  });
});

/**
 * b1215: `wasm` with one function body broken and every header and size intact: the middle body of the code section
 * (id 10) ends in `nop` (0x01) instead of `end` (0x0b). Only a validation that reads function bodies sees it.
 */
function corruptBody(wasm: Buffer): Buffer {
  const leb = (pos: number): [number, number] => {
    let v = 0, shift = 0, b: number;
    do { b = wasm[pos++]; v |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
    return [v >>> 0, pos];
  };
  const ends: number[] = [];
  for (let p = 8; p < wasm.length;) {
    const [size, start] = leb(p + 1);
    if (wasm[p] === 10) {
      let [count, q] = leb(start);
      for (; count > 0; count--) { const [len, body] = leb(q); q = body + len; ends.push(q - 1); }
    }
    p = start + size;
  }
  const out = Buffer.from(wasm);
  const at = ends[Math.floor(ends.length / 2)];
  expect(out[at]).toBe(0x0b);
  out[at] = 0x01;
  return out;
}

describe('b1093: a grammar that passes the sha256 check but cannot compile', () => {
  const realWasm = fs.readFileSync(path.join(TOY, 'grammars', 'python.wasm'));
  it.each([
    ['garbage', Buffer.from('not wasm')],
    ['truncated', realWasm.subarray(0, Math.floor(realWasm.length / 2))],
    ['a corrupt function body (b1215)', corruptBody(realWasm)],
  ])('%s: check --format json is a structured error naming pack and grammar, exit 1, no stack', (_name, bytes) => {
    const { repo, marker } = repro(bytes);
    const r = runCli(['check', '--format', 'json', '--repo', repo], { env, timeout: SPAWN_TIMEOUT_MS });
    expect(r.status).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.ok).toBe(false);
    expect(out.command).toBe('check');
    expect(out.error.code).toBe('invalid');
    expect(JSON.stringify(out)).toContain('pack @c4mp/lang-toy 0.1.0 grammar python.wasm: not a valid WebAssembly module');
    expect(r.stdout + r.stderr).not.toMatch(/\n\s+at /);
    expect(fs.existsSync(marker)).toBe(false);   // refused before the pack's code runs
  });

  it.each([[['status']], [['find', 'clamp']], [['snapshot']], [['check']]])('%j: exit 1 with the same error in text', (args) => {
    const { repo } = repro(Buffer.from('not wasm'));
    const r = runCli([...args, '--repo', repo], { env, timeout: SPAWN_TIMEOUT_MS });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('grammar python.wasm: not a valid WebAssembly module');
    expect(r.stderr).not.toMatch(/\n\s+at /);
  });
});
