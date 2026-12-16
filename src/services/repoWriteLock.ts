/**
 * b714, b715: the project folder whose write lock (src/util/writeLock.ts) a write of the repo at `repoRoot` takes, for
 * the entry points (CLI preAction, MCP write tools, serve write routes; LAY-11: they go through L3, not src/outputs.ts).
 */
import * as fs from 'fs';
import { ensureInternalDirFor, tryResolveProject } from '../outputs';

/** `<anchor>/.c4mp/projects/<id>` of the repo; null when it has no anchor or cannot be opened (nothing to lock). Called only
 * by a write: when the project folder is not there yet it makes .c4mp/ with its .gitignore (b1178). */
export function writeLockProjectDir(repoRoot: string): string | null {
  try {
    const paths = tryResolveProject(repoRoot);
    if (!paths) return null;
    // b1178: a brand-new repo has no project folder yet; the lock makes it. Put .c4mp/.gitignore in place first, so a
    // write.lock left by a killed first write is ignored too (b1177).
    if (!fs.existsSync(paths.projectDir)) ensureInternalDirFor(paths, paths.projectDir);
    return paths.projectDir;
  } catch {
    return null;   // the command itself reports a repo it cannot open (or a .c4mp it cannot write)
  }
}
