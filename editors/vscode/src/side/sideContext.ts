// What the side adapters share: the project repo, a bound c4mp runner, the "first line" helper. No `vscode` import.
import type { C4mpCommand } from '../c4mpBinary';
import type { RunFn } from '../me';
import { runC4mp } from '../runC4mp';
import type { RunResult } from '../runC4mp';
import type { ProjectState } from '../projectState';

export interface SideDeps {
  state: ProjectState;
  getCommand(): C4mpCommand | null;
  extensionVersion: string;
}

/** The repo of the current project, or null. */
export function repoOf(deps: SideDeps): string | null {
  return deps.state.get().project.repo;
}

/** Why boundRun gives nothing, for a tab that VS Code opened by itself (a restored one). */
export function notReadyText(deps: SideDeps): string {
  return deps.state.get().binary === 'off' ? 'C4MP is off in this window. Start it (status bar), then open this tab again.' : 'c4mp is not ready. Run "C4MP: Show Version".';
}

/** A runner bound to the current c4mp program and project folder (cwd = repo). Null when either is missing. */
export function boundRun(deps: SideDeps, timeoutMs = 60000): RunFn | null {
  const cmd = deps.getCommand();
  const repo = repoOf(deps);
  if (!cmd || repo === null || deps.state.get().binary !== 'ok') return null;
  return (args: string[]): Promise<RunResult> => runC4mp(cmd, args, { cwd: repo, timeoutMs });
}
