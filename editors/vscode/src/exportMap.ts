// C4MP: Export Map... (E12c). Pure of `vscode`: the editor calls are passed in as `ExportDeps`, so jest can drive it.
import * as path from 'path';
import { failureLine } from './runC4mp';

export type ExportWhat = 'map' | 'plan' | 'board';

export interface ExportChoice {
  what: ExportWhat;
  label: string;
  extension: string;
  defaultName: string;
}

export function exportChoices(): ExportChoice[] {
  return [
    { what: 'map', label: 'Static HTML page', extension: 'html', defaultName: 'c4mp-map.html' },
    { what: 'plan', label: 'Plan files (.c4) as zip', extension: 'zip', defaultName: 'c4mp-plan.zip' },
    { what: 'board', label: 'Board as JSON', extension: 'json', defaultName: 'c4mp-board.json' },
  ];
}

/** The argument list for `c4mp export`; an array, never a shell string, so spaces and `#` in paths are safe. */
export function exportArgv(what: ExportWhat, file: string, repo: string): string[] {
  return ['export', what, '--out', file, '--repo', repo, '--yes'];
}

/** Where the save dialog opens: `<repo>/<default name>`. */
export function defaultSavePath(repo: string, choice: ExportChoice): string {
  return path.join(repo, choice.defaultName);
}

/** The save dialog filter, e.g. { 'Static HTML page': ['html'] }. */
export function saveFilters(choice: ExportChoice): Record<string, string[]> {
  return { [choice.label]: [choice.extension] };
}

export interface ExportDeps {
  repo: string | null;
  pickChoice(choices: ExportChoice[]): Promise<ExportChoice | undefined>;
  /** The save dialog; undefined = cancelled. */
  pickFile(defaultPath: string, filters: Record<string, string[]>): Promise<string | undefined>;
  /** Runs c4mp with the given args; `withProgress` is true for the slow 'map' export. */
  run(args: string[], withProgress: boolean): Promise<{ code: number | null; stdout?: string; stderr: string }>;
  showError(message: string): Promise<void>;
  /** Shows `Exported to <file>` with [Reveal in folder] [Open]; does the chosen action. */
  showDone(file: string): Promise<void>;
}

export async function exportMap(deps: ExportDeps): Promise<void> {
  if (!deps.repo) return deps.showError('c4mp is not ready: no project folder. Run "C4MP: Show Version".');
  const choice = await deps.pickChoice(exportChoices());
  if (!choice) return;
  const file = await deps.pickFile(defaultSavePath(deps.repo, choice), saveFilters(choice));
  if (!file) return;
  try {
    const r = await deps.run(exportArgv(choice.what, file, deps.repo), choice.what === 'map');
    if (r.code !== 0) return await deps.showError(failureLine(r));
  } catch (e) {
    return await deps.showError(e instanceof Error ? e.message : String(e));
  }
  await deps.showDone(file);
}
