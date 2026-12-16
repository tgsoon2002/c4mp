/**
 * b1166: `--commit [message]` on the board write commands: after a successful `--yes` write, git-commit ONLY the board
 * file that was written (Board editing: src/services/boardCommit.ts). The message is the one given, else one naming
 * the command, its subject and the new item ids (`c4mp board set b3`, `c4mp board add "Fix header" (new b12)`).
 * Exit codes: --commit without --yes is refused before anything is read (1). The write stays when the commit fails:
 * a `warning:` line on stderr and exit 1 (the commit was asked for and did not happen). Nothing to commit (the write
 * changed nothing, or the file already equals HEAD) is a note, exit 0. Never pushes.
 */
import type { Opts } from '../services/planState';
import type { BoardCommitReport } from '../services/boardCommit';

export { commitBoardFile } from '../services/boardCommit';

/** The option every board write command adds: `.option(COMMIT_FLAGS, COMMIT_TEXT)`. */
export const COMMIT_FLAGS = '--commit [message]';
export const COMMIT_TEXT = 'after the --yes write, git commit ONLY the board file (message: the one given, else made from the command and ids); needs --yes; other changes stay uncommitted; hooks run; never pushes';

/** True when `--commit` was given (with or without a message). */
export const commitAsked = (opts: Opts): boolean => opts.commit !== undefined && opts.commit !== false;

/** The refusal of `--commit` without `--yes`; null when there is none. */
export function commitNeedsYes(opts: Opts): string | null {
  return commitAsked(opts) && opts.yes !== true ? '--commit needs --yes (a dry run writes nothing to commit)' : null;
}

/** The ids of a write's `minted` list ({id} objects). */
function mintedIds(minted: unknown[] | undefined): string[] {
  return (minted ?? []).map((m) => (m && typeof m === 'object' && typeof (m as { id?: unknown }).id === 'string' ? (m as { id: string }).id : '')).filter(Boolean);
}

/** The commit message: `--commit <message>` as given, else `c4mp <command>[ <subject>][ (new b12, b13)]`. */
export function commitMessage(opts: Opts, command: string, subject?: string, minted?: unknown[]): string {
  if (typeof opts.commit === 'string' && opts.commit.trim() !== '') return opts.commit;
  const ids = mintedIds(minted);
  return `c4mp ${command}${subject ? ` ${subject}` : ''}${ids.length > 0 ? ` (new ${ids.join(', ')})` : ''}`;
}

/** Text form: `committed: <sha7> <message>` / the note on stdout; a failure as `warning:` on stderr. */
export function printCommitReport(report: BoardCommitReport): void {
  if (report.committed) console.log(`committed: ${(report.sha ?? '').slice(0, 7)} ${report.message}`);
  else if (report.error) console.error(`warning: the board change is written but NOT committed: ${report.error}`);
  else if (report.note) console.log(report.note);
}
