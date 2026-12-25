import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';

// b1322: `npm pack <folder>` reads text after "#" in the folder path as a URL fragment (ENOENT on a checkout such as
// /Users/x/#Work/repo). So the pack is copied to a temp folder whose path has no "#" and packed there.

export interface NpmPackInfo { filename: string; size: number; unpackedSize: number; files: { path: string }[] }

/**
 * `npm pack --ignore-scripts --json` of the package folder `packDir`, run in a copy under the OS temp folder (no "#" in
 * its path, whatever the checkout path is). The tarball is written to `destDir`; the copy is removed. Returns npm's
 * report (filename, packed and unpacked size, file list). A failing npm throws, with its output.
 */
export function npmPackJson(packDir: string, destDir: string): NpmPackInfo {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-pack-'));
  try {
    fs.cpSync(packDir, copy, { recursive: true, filter: (src) => path.basename(src) !== 'node_modules' });
    const out = execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', destDir], { cwd: copy, encoding: 'utf8' });
    return (JSON.parse(out) as NpmPackInfo[])[0];
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}
