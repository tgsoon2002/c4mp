import * as path from 'path';

/**
 * b1351: tells a real project data folder (.c4mp / .c4pm) from the user settings folder or a stray one, and names the
 * repo roots c4mp must not run on (home, file system root, system folders).
 * Pure leaf: imports only `path`, so the VS Code extension can import it (its tsconfig cannot resolve constants.ts).
 * File system access is injected; the env names are read here on purpose (a superset of userDir() in userFiles.ts).
 */

/** File system questions the verdict asks; the CLI and the extension each pass their own. */
export interface DataDirIo {
  exists(p: string): boolean;
  isDir(p: string): boolean;
  listDirs(p: string): string[];
}

export type DataDirVerdict = { ok: true } | { ok: false; reason: 'user-folder' | 'user-files' | 'stray' };

/** Names only the user settings folder holds (writeUserJson and the pack cache write them; a project never does). */
const USER_ONLY = ['me.json', 'serve-keys.json', 'settings.json', 'packs'];

/**
 * Every folder that may be the user settings folder: C4MP_USER_DIR, C4PM_USER_DIR (set, not empty, not "off", resolved),
 * then <home>/.c4mp and <home>/.c4pm. A superset of userDir() on purpose: a stray folder is skipped even when the other
 * name is the active one.
 */
export function userDirCandidates(env: Record<string, string | undefined>, home: string): string[] {
  const out: string[] = [];
  for (const name of ['C4MP_USER_DIR', 'C4PM_USER_DIR']) {
    const v = env[name];
    if (v && v !== 'off') out.push(path.resolve(v));
  }
  out.push(path.join(home, '.c4mp'), path.join(home, '.c4pm'));
  return Array.from(new Set(out));
}

/**
 * Is this data folder a project's? Not when it is a user folder (path), holds user-only files, or (only when the folder
 * holding it has no .git entry) has config.json or .gitignore but no projects/<id>/ (the shape of a stray `init` on home).
 * An empty hand-made folder is a project.
 */
export function dataDirVerdict(dataDir: string, io: DataDirIo, userDirs: string[]): DataDirVerdict {
  const dir = path.resolve(dataDir);
  if (userDirs.some((u) => path.resolve(u) === dir)) return { ok: false, reason: 'user-folder' };
  if (USER_ONLY.some((n) => io.exists(path.join(dir, n)))) return { ok: false, reason: 'user-files' };
  const hasStrayFile = io.exists(path.join(dir, 'config.json')) || io.exists(path.join(dir, '.gitignore'));
  if (hasStrayFile && !io.exists(path.join(path.dirname(dir), '.git'))) {
    const projects = path.join(dir, 'projects');
    if (!io.isDir(projects) || io.listDirs(projects).length === 0) return { ok: false, reason: 'stray' };
  }
  return { ok: true };
}

/** Folders under home that hold no projects and are huge: skipped always. */
const SYSTEM_UNDER_HOME = ['Library', 'Applications', 'AppData'];

function systemFolderName(abs: string, home: string): string | null {
  const rel = path.relative(path.resolve(home), path.resolve(abs));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const first = rel.split(path.sep)[0];
  return SYSTEM_UNDER_HOME.includes(first) ? first : null;
}

/** True for <home>/Library, <home>/Applications, <home>/AppData and anything inside them. */
export function isSystemFolder(abs: string, home: string): boolean {
  return systemFolderName(abs, home) !== null;
}

/** b1351 P3: the one wording of a refusal for a folder `why` names (from unsafeRepoReason); `verb` is what was asked (scan, init). */
export function unsafeRepoMessage(verb: string, folder: string, why: string): string {
  return `refusing to ${verb} ${folder}: it is ${why}. Open the project folder or pass --repo <path>; --allow-home to ${verb} it anyway`;
}

/** Why a repo root is refused ('the home folder', 'the file system root', 'a system folder (Library)'), else null. */
export function unsafeRepoReason(repo: string, home: string): string | null {
  const abs = path.resolve(repo);
  if (abs === path.resolve(home)) return 'the home folder';
  if (abs === path.parse(abs).root) return 'the file system root';
  const sys = systemFolderName(abs, home);
  return sys ? `a system folder (${sys})` : null;
}
