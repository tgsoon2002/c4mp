import * as fs from 'fs';
import * as path from 'path';
import { captureCli } from './cliCapture';
import { tmpDir } from './tmp';
import { registerPlanEditCommands } from '../../src/cli/planEdit';
import { registerMoveCommands } from '../../src/cli/moveCmd';
import { planMoveService } from '../../src/services/planMove';
import { requireProject } from '../../src/outputs';

// TR-0 (b358): CliRun and the runner come from cliCapture, listing from tmp (re-exported here for the old imports).
export type { CliRun } from './cliCapture';
export { listing } from './tmp';

/** In-process runner of the plan-edit and move commands (as bin/cli.ts registers them): one `c4pm <args>` call. */
export const runPlanCli = captureCli((program) => {
  const buildCliConfig = (opts: Record<string, unknown>) => ({
    ...(opts.lang ? { languages: String(opts.lang).split(',') } : {}),
    ...(opts.ignore ? { ignore: String(opts.ignore).split(',') } : {}),
  });
  registerPlanEditCommands(program, { buildCliConfig });
  registerMoveCommands(program, { buildCliConfig, planMove: planMoveService });   // as bin/cli.ts
});

/** Tmp repo (a tmpDir: removed after the test file) with `.git` and the given plan files in the project plan folder. */
export function makeRepo(prefix: string, plans: Record<string, string>): { root: string; planDir: string; files: Record<string, string> } {
  const root = tmpDir(prefix);
  fs.mkdirSync(path.join(root, '.git'));
  const planDir = requireProject(root).planDir;
  fs.mkdirSync(planDir, { recursive: true });
  const files: Record<string, string> = {};
  for (const [name, text] of Object.entries(plans)) {
    files[name] = path.join(planDir, name);
    fs.writeFileSync(files[name], text);
  }
  return { root, planDir, files };
}

/** Write a repo file (creating folders) and return the link text that points at it from the plan folder. */
export function writeSource(root: string, planDir: string, rel: string, text: string): string {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
  return path.relative(planDir, abs).split(path.sep).join('/');
}
