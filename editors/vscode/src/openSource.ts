// Check an `open` request from the map page. Pure: no `vscode` import (the adapter is openBeside.ts).
import * as path from 'path';

export type OpenCheck = { file: string; line: number } | { error: string };

/** Which column the file opens in: the other one than the map's (map in column one -> two; else one). */
export function otherColumn(mapColumn: number | undefined): number {
  return mapColumn === 1 || mapColumn === undefined ? 2 : 1;
}

/** Where to open `file` (repo-relative) at `line`, or null when it is not a real file inside the repo (symlinks resolved). */
export function resolveOpenAt(repo: string, file: string, line: number, real: (p: string) => string, exists: (p: string) => boolean): { path: string; line: number } | null {
  const r = checkOpenRequest({ c4mp: 'open', file, line }, repo, real, exists);
  return 'error' in r ? null : { path: path.resolve(repo, r.file), line: r.line };
}

/** True when a `path.relative(repo, p)` result leaves the repo (`..`, `../x`, another drive); a name like `..x` stays inside. */
export function leavesRepo(rel: string): boolean {
  return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);
}

/** True when `p` is the repo itself or a path under it; a sibling such as `repo2` is not. Lexical only. */
export function isInsideRepo(repo: string, p: string): boolean {
  const rel = path.relative(repo, p);
  return rel === '' || !leavesRepo(rel);
}

export function checkOpenRequest(msg: unknown, repo: string, real: (p: string) => string, exists: (p: string) => boolean): OpenCheck {
  const m = (msg && typeof msg === 'object' ? msg : {}) as Record<string, unknown>;
  if (m.c4mp !== 'open' || typeof m.file !== 'string' || typeof m.line !== 'number') return { error: 'not an open request' };
  const file = m.file;
  const line = m.line;
  if (!Number.isInteger(line) || line < 1) return { error: 'line must be a whole number of 1 or more' };
  if (file === '' || file.includes('\0') || path.isAbsolute(file) || /^[A-Za-z]:[\\/]/.test(file)) return { error: 'file must be relative to the project' };
  const abs = path.resolve(repo, file);
  if (!exists(abs)) {
    // a missing path may also be outside; say outside first when the lexical path already leaves the repo
    const lex = path.relative(path.resolve(repo), abs);
    if (leavesRepo(lex)) return { error: `'${file}' is outside the project` };
    return { error: `'${file}' does not exist` };
  }
  let realAbs: string;
  let realRepo: string;
  try {
    realAbs = real(abs);
    realRepo = real(repo);
  } catch {
    return { error: `'${file}' does not exist` };
  }
  const rel = path.relative(realRepo, realAbs);
  if (rel === '' || leavesRepo(rel)) return { error: `'${file}' is outside the project` };
  return { file: rel.split(path.sep).join('/'), line };
}
