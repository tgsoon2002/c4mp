// Finding the folder that holds .c4mp (or the old .c4pm). Pure: no `vscode` import.
import * as path from 'path';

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
  exists(p: string): boolean;
  listDirs(p: string): string[];
  isDir(p: string): boolean;
}

/** `.c4mp` wins over `.c4pm` in the same folder (same rule as dataDirAt in src/paths.ts). */
function dataDirIn(input: ProjectInput, folder: string): { dataDir: string; legacy: boolean } | null {
  const c4mp = path.join(folder, '.c4mp');
  if (input.exists(c4mp) && input.isDir(c4mp)) return { dataDir: c4mp, legacy: false };
  const c4pm = path.join(folder, '.c4pm');
  if (input.exists(c4pm) && input.isDir(c4pm)) return { dataDir: c4pm, legacy: true };
  return null;
}

function found(input: ProjectInput, folder: string, source: ProjectFolder['source']): ProjectFolder | null {
  const d = dataDirIn(input, folder);
  return d ? { repo: folder, dataDir: d.dataDir, legacy: d.legacy, source } : null;
}

export function findProjectFolder(input: ProjectInput): ProjectFolder | NoProject {
  // (1) the setting: the folder that holds .c4mp, or the .c4mp / .c4pm folder itself
  const setting = input.setting.trim();
  if (setting !== '') {
    const base = path.basename(setting);
    const folder = base === '.c4mp' || base === '.c4pm' ? path.dirname(setting) : setting;
    const hit = found(input, folder, 'setting');
    if (hit) return hit;
    return {
      repo: null,
      reason: 'bad-setting',
      candidates: [],
      message: `The setting c4mp.projectFolder points to '${setting}', which has no .c4mp folder.`,
    };
  }
  // (2) a workspace folder that holds one
  for (const w of input.workspaceFolders) {
    const hit = found(input, w, 'workspace');
    if (hit) return hit;
  }
  // (3) the nearest ancestor of a workspace folder or of the active file
  const starts = input.workspaceFolders.map((w) => path.dirname(w)); // the folder itself was checked in (2)
  if (input.activeFile) starts.push(path.dirname(input.activeFile)); // the file's own folder counts
  for (const start of starts) {
    let dir = start;
    for (let guard = 0; guard < 64; guard++) {
      const hit = found(input, dir, 'above');
      if (hit) return hit;
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  // (4) direct children of a workspace folder (depth 1; skip node_modules and dot folders)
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
  return { repo: null, reason: 'none', candidates: [], message: 'No .c4mp folder found.' };
}
