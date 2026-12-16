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
