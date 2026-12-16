/**
 * b1166: Board editing, the git side of `--commit`: commit the board file a guarded write just wrote, alone
 * (src/history/git.ts commitFiles: `git add` + `git commit --only` of that path; other changes in the work tree,
 * staged or not, stay as they were; hooks run; never pushes). The CLI (src/cli/boardCommit.ts) prints the report.
 */
import * as path from 'path';
import { commitFiles } from '../history/git';

/** What --commit did, for the text lines and the `commit` key of a --json object. */
export interface BoardCommitReport {
  committed: boolean;
  message: string;
  sha?: string;
  /** Why there was nothing to commit (not an error). */
  note?: string;
  /** Why no commit was made although one was asked for (exit 1). */
  error?: string;
}

/**
 * Commit the written board file (`file`; `written` = the write changed it) with `message`. Returns the report and the
 * exit code: 1 only when a commit was due and failed (git missing, not a work tree, add or commit refused, a hook too).
 * Nothing to commit (the write changed nothing, or the file already equals HEAD) is a note, 0. Prints nothing.
 */
export function commitBoardFile(file: string, written: boolean, message: string): { report: BoardCommitReport; code: number } {
  if (!written) return { report: { committed: false, message, note: 'nothing to commit: the board did not change' }, code: 0 };
  const r = commitFiles([path.resolve(file)], message);
  if (r.state === 'committed') return { report: { committed: true, message, sha: r.sha }, code: 0 };
  if (r.state === 'nothing') return { report: { committed: false, message, note: `nothing to commit: ${r.reason}` }, code: 0 };
  return { report: { committed: false, message, error: r.reason }, code: 1 };
}
