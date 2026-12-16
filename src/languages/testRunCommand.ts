import type { RunCommand } from '../types';
import { escapeRegex } from '../util/text';

// Web tier 1 (b1263, A2): the part of the test runner that turns a runner and a case into a command. It imports no
// language, no `fs` and no TypeScript, so the map view can use it in a browser bundle. testRunner.ts detects the runner
// (it loads every language) and re-exports these names, so the old import path keeps working.

/** The runner of one container and language: a command template, or why there is none. */
export type TestRunner =
  | { id: string; template: string; cwd: string; name: (name: string) => string }
  | { id: null; reason: string };

const PLACEHOLDER = /\{(file|name|nameRegex)\}/g;

/** Safe inside double quotes in a POSIX shell (and unquoted, for names without spaces). */
const escapeShell = (s: string): string => s.replace(/[\\"$`]/g, '\\$&');

/**
 * The command that runs the case `name` (outline name) of the test file `file` (repo-relative), or null when the
 * runner is unknown. Placeholders: {file} relative to the container root, {name} as the runner writes it,
 * {nameRegex} the same as a regular expression; each escaped for a double-quoted shell word.
 */
export function testRunCommand(runner: TestRunner, file: string, name: string): RunCommand | null {
  if (runner.id === null) return null;
  const root = runner.cwd === '.' ? '' : `${runner.cwd}/`;
  if (!file.startsWith(root)) throw new Error(`test file ${file} is outside the container root ${runner.cwd}`);
  const runName = runner.name(name);
  const values: Record<string, string> = { file: file.slice(root.length), name: runName, nameRegex: escapeRegex(runName) };
  return { command: runner.template.replace(PLACEHOLDER, (_m, key: string) => escapeShell(values[key])), cwd: runner.cwd };
}
