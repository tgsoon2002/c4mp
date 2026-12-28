/**
 * b714, b715, b1111: which CLI commands write the project, and holding the project write lock (src/util/writeLock.ts)
 * for them from before their action reads anything until the process is done. So two write commands at the same time
 * run one after the other: the second reads what the first wrote. Read-only commands (and dry runs) never take it.
 */
import type { Command } from 'commander';
import { writeLockProjectDir } from '../services/repoWriteLock';
import { isViewGenerate } from './generateView';
import { acquireProjectWriteLock, releaseAllWriteLocks } from '../util/writeLock';

/**
 * Whether the command will write: every write command of c4mp writes only with --yes (plan edits, plan apply, board
 * writes and --commit, sim, ack, edit, languages), except `plan generate` (writes at once; its `--view storage` form
 * needs --yes) and `plan apply-layout` (writes unless --dry-run). Old top-level names (generate-c4) count the same.
 */
export function commandWritesProject(action: Command): boolean {
  const opts = action.opts() as Record<string, unknown>;
  const name = action.name();
  if (name === 'mark') return false;   // `release mark`: setReleaseMark takes the lock itself, once it knows there is a project
  if (opts.yes === true) return true;
  if (name === 'generate' || name === 'generate-c4') return !isViewGenerate(opts);
  if (name === 'apply-layout') return opts.dryRun !== true;
  return false;
}

let exitHooked = false;

/**
 * Take the write lock of the project at `repo` (nothing when it has no project folder yet) and keep it until
 * releaseCommandWriteLock or the process exits. Throws WriteLockBusyError after the bounded wait.
 */
export function holdCommandWriteLock(repo: string): void {
  const projectDir = writeLockProjectDir(repo);
  if (!projectDir) return;
  if (!exitHooked) {
    exitHooked = true;
    process.on('exit', releaseAllWriteLocks);
  }
  acquireProjectWriteLock(projectDir);
}

/** Release what holdCommandWriteLock took (the postAction hook). */
export function releaseCommandWriteLock(): void {
  releaseAllWriteLocks();
}
