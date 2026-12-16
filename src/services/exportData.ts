import * as fs from 'fs';
import * as path from 'path';
import { boardFileFor } from '../board/load';
import { loadWireframes } from '../c4/wireframeFiles';
import { findPlanFiles } from '../plan/files';
import { openProject } from '../scan/project';
import type { C4pmConfig } from '../types';

/** Phase 17 N5: what `c4mp export plan|board` writes, gathered for the thin CLI layer (src/cli/exportCmd.ts). */

export type PlanExportEntry = { name: string; data: Buffer; mtime: Date };

/**
 * Every plan .c4 file and the io/*.html wireframes. Names are relative to the plan folder (to the repo when the plan is
 * the whole repo), '/'-separated.
 */
export function planExportEntries(repoRoot: string, config: Partial<C4pmConfig>): PlanExportEntry[] {
  const { dir, files } = findPlanFiles(repoRoot, config);
  const base = dir ?? repoRoot;
  const abs = files.map((f) => path.resolve(repoRoot, f));
  if (dir !== null) {
    // no screen names are passed, so every regular io/*.html file comes back as an "orphan" = the list of wireframes
    const wireframes = loadWireframes(repoRoot, dir, []);
    if (wireframes.status === 'ok') for (const wf of wireframes.orphans) abs.push(path.resolve(repoRoot, wf));
  }
  return abs.map((file) => ({
    name: path.relative(base, file).split(path.sep).join('/'),
    data: fs.readFileSync(file),
    mtime: fs.statSync(file).mtime,
  }));
}

/** The project's board file, or null when there is no project or no board yet. */
export function boardExportFile(repoRoot: string, config: Partial<C4pmConfig>): string | null {
  const { project } = openProject(repoRoot, config);
  const source = project ? boardFileFor(project) : null;
  return source !== null && fs.existsSync(source) ? source : null;
}
