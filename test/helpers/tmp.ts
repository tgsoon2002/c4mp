import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { toId } from '../../src/names';

// TR-0 (b358): temp folders, small file trees and before/after listings for tests.

const made: string[] = [];
// Registered when a test file loads this module (jest refuses hooks added inside a running test).
if (typeof afterAll === 'function') {
  afterAll(() => {
    for (const d of made.splice(0)) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* a test left it read-only: the OS cleans tmp */ }
    }
  });
}

/**
 * A new empty folder under the OS temp folder, as its real path (macOS /var -> /private/var), removed after the test
 * file (afterAll). Use it anywhere: in a test, a hook or at the top of the file.
 */
export function tmpDir(prefix = 'c4mp-test-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

/** Writes `{ 'rel/path': text }` under `root` (folders made as needed) and returns `root`. */
export function makeTree(root: string, files: Record<string, string>): string {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

/**
 * makeTree plus the folder `c4mp init` makes, `<data>/projects/<id>/` (id from the folder name, as resolvePaths picks it).
 * Use it for a temp repo with a config file and no .git: since b1351 a data folder holding only config.json or
 * .gitignore is skipped as a stray, so the commands under test would not see the project. `files` may hold the
 * config (`.c4mp/config.json`); `opts.data` picks the folder name (default `.c4mp`).
 */
export function projectRepo(root: string, files: Record<string, string> = {}, opts: { data?: '.c4mp' | '.c4pm' } = {}): string {
  makeTree(root, files);
  fs.mkdirSync(path.join(root, opts.data ?? '.c4mp', 'projects', toId(path.basename(root))), { recursive: true });
  return root;
}

/** Parsed JSON of a file. */
export function readJson<T = any>(file: string): T {   // eslint-disable-line @typescript-eslint/no-explicit-any
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

/**
 * Every entry under `dir`, sorted, as `relative:size` (folders `relative:d`), for "wrote nothing" before/after checks.
 * `{ mtime: true }`: `relative:mtimeMs` for every entry instead (also catches a rewrite with the same size).
 */
export function listing(dir: string, opts: { mtime?: boolean } = {}): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, n.name);
      const tag = opts.mtime ? fs.statSync(p).mtimeMs : n.isFile() ? fs.statSync(p).size : 'd';
      out.push(`${path.relative(dir, p)}:${tag}`);
      if (n.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out.sort();
}
