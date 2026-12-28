import * as fs from 'fs';
import * as path from 'path';
import { tmpDir } from './tmp';

// TR-0 (b358): the test fixtures folder and copies of a fixture to change freely.

/** Project/test/fixtures. */
export const FIXTURES = path.join(__dirname, '..', 'fixtures');

/** Path of fixture `name` (read only: copy it with copyFixture before a test writes into it). */
export const fixture = (name: string): string => path.join(FIXTURES, name);

/** A tmpDir (real path, removed after the file) holding a copy of fixture `name`. */
export function copyFixture(name: string, prefix = 'c4mp-fixture-'): string {
  const dir = tmpDir(prefix);
  fs.cpSync(fixture(name), dir, { recursive: true });
  return dir;
}

const outside = new Map<string, string>();

/**
 * A copy of fixture `name` under a tmpDir, with the same folder name, made once per test file. Use it where the code
 * under test looks above the folder: a fixture inside a git repo (the public repo) has the repo root as its anchor, so
 * the root's CHANGELOG.md, .c4mp or tags would reach it; under the temp folder there is none (see markerAboveTmp).
 */
export function fixtureOutsideRepo(name: string): string {
  let dir = outside.get(name);
  if (!dir) {
    dir = path.join(tmpDir('c4mp-fixture-'), name);
    fs.cpSync(fixture(name), dir, { recursive: true });
    outside.set(name, dir);
  }
  return dir;
}

/**
 * Copies the contents of fixture `name` into the existing folder `dir`. `{ clear: true }` first removes everything in
 * `dir` except `.git` (a git repo moving from one fixture version to the next).
 */
export function copyFixtureInto(name: string, dir: string, opts: { clear?: boolean } = {}): string {
  if (opts.clear) {
    for (const n of fs.readdirSync(dir)) if (n !== '.git') fs.rmSync(path.join(dir, n), { recursive: true, force: true });
  }
  fs.cpSync(fixture(name), dir, { recursive: true });
  return dir;
}
