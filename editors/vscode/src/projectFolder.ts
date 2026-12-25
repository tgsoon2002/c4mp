// Finding the folder that holds .c4mp (or the old .c4pm). Pure: no `vscode` import.
import * as path from 'path';
import { dataDirVerdict } from '../../../src/util/projectSignature';
import type { DataDirVerdict } from '../../../src/util/projectSignature';

export interface ProjectFolder {
  repo: string;
  dataDir: string;
  legacy: boolean;
  source: 'setting' | 'workspace' | 'above' | 'below';
}

export interface NoProject {
  repo: null;
  reason: 'none' | 'several' | 'bad-setting';
  candidates: string[];
  message: string;
}

export interface ProjectInput {
  setting: string;
  workspaceFolders: string[];
  activeFile: string | null;
  /** The home folder: found only through the setting, and the ancestor walk stops before it. */
  home: string;
  /** Every folder that may be the user settings folder (userDirCandidates), never a project. */
  userDirs: string[];
  exists(p: string): boolean;
  listDirs(p: string): string[];
  isDir(p: string): boolean;
}

type DataDirHit = { dataDir: string; legacy: boolean; verdict: DataDirVerdict };

/** Every .c4mp / .c4pm folder in `folder`, `.c4mp` first (same rule as dataDirAt in src/paths.ts), each with its verdict. */
function dataDirsIn(input: ProjectInput, folder: string): DataDirHit[] {
  const out: DataDirHit[] = [];
  for (const [name, legacy] of [['.c4mp', false], ['.c4pm', true]] as const) {
    const dataDir = path.join(folder, name);
    if (input.exists(dataDir) && input.isDir(dataDir)) out.push({ dataDir, legacy, verdict: dataDirVerdict(dataDir, input, input.userDirs) });
  }
  return out;
}

/** The first data folder in `folder` that is a project's: a rejected one (user folder, stray) is skipped. */
function dataDirIn(input: ProjectInput, folder: string): { dataDir: string; legacy: boolean } | null {
  const hit = dataDirsIn(input, folder).find((d) => d.verdict.ok);
  return hit ? { dataDir: hit.dataDir, legacy: hit.legacy } : null;
}

function found(input: ProjectInput, folder: string, source: ProjectFolder['source']): ProjectFolder | null {
  const d = dataDirIn(input, folder);
  return d ? { repo: folder, dataDir: d.dataDir, legacy: d.legacy, source } : null;
}

const USER_FOLDER_WHY = {
  'user-folder': 'is the c4mp user settings folder',
  'user-files': 'holds user files (me.json, serve-keys.json, settings.json or packs), so it is the c4mp user settings folder',
} as const;

export function findProjectFolder(input: ProjectInput): ProjectFolder | NoProject {
  // (1) the setting: the folder that holds .c4mp, or the .c4mp / .c4pm folder itself.
  // Any folder the user names works, except one whose data folder is the user settings folder.
  const setting = input.setting.trim();
  if (setting !== '') {
    const base = path.basename(setting);
    const folder = base === '.c4mp' || base === '.c4pm' ? path.dirname(setting) : setting;
    const all = dataDirsIn(input, folder);
    const hit = all.find((d) => d.verdict.ok || d.verdict.reason === 'stray');
    if (hit) return { repo: folder, dataDir: hit.dataDir, legacy: hit.legacy, source: 'setting' };
    const userHit = all.find((d) => !d.verdict.ok && d.verdict.reason !== 'stray');
    const why = userHit && !userHit.verdict.ok ? ` Its ${path.basename(userHit.dataDir)} folder ${USER_FOLDER_WHY[userHit.verdict.reason as keyof typeof USER_FOLDER_WHY]}, not a project.` : '';
    return {
      repo: null,
      reason: 'bad-setting',
      candidates: [],
      message: userHit
        ? `The setting c4mp.projectFolder points to '${setting}', which is not a project.${why}`
        : `The setting c4mp.projectFolder points to '${setting}', which has no .c4mp folder.`,
    };
  }
  const home = path.resolve(input.home);
  // (2) a workspace folder that holds one (never home itself)
  for (const w of input.workspaceFolders) {
    if (path.resolve(w) === home) continue;
    const hit = found(input, w, 'workspace');
    if (hit) return hit;
  }
  // (3) direct children of a workspace folder (depth 1; skip node_modules and dot folders)
  const children: string[] = [];
  for (const w of input.workspaceFolders) {
    for (const name of input.listDirs(w)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const child = path.join(w, name);
      if (found(input, child, 'below')) children.push(child);
    }
  }
  if (children.length === 1) return found(input, children[0], 'below') as ProjectFolder;
  if (children.length > 1) {
    return { repo: null, reason: 'several', candidates: children, message: 'Several folders here hold a .c4mp folder. Pick one.' };
  }
  // (4) the nearest ancestor of a workspace folder or of the active file; stops before home, skips a rejected data folder
  const starts = input.workspaceFolders.map((w) => path.dirname(w)); // the folder itself was checked in (2)
  if (input.activeFile) starts.push(path.dirname(input.activeFile)); // the file's own folder counts
  for (const start of starts) {
    let dir = start;
    for (let guard = 0; guard < 64; guard++) {
      if (path.resolve(dir) === home) break;
      const hit = found(input, dir, 'above');
      if (hit) return hit;
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return { repo: null, reason: 'none', candidates: [], message: 'No .c4mp folder found.' };
}
