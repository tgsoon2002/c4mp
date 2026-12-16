import * as fs from 'fs';
import * as path from 'path';
import type { Command } from 'commander';
import { addExamples, addRepo, addScanOptions } from '../cliHelp';
import { writeProjectView } from '../page/viewExport';
import { boardExportFile, planExportEntries } from '../services/exportData';
import type { C4pmConfig } from '../types';
import { writeError } from '../util/fsAtomic';
import { writeZip } from '../util/zip';
import { emitThrown } from './common';
import type { Opts, PlanEditDeps } from './common';

/**
 * Phase 17 N5: `c4mp export <map|plan|board> --out <file>`. One front door for the static page, the plan as a .zip and
 * the board as JSON. A file that exists is replaced only with --yes.
 */

export type ExportResult = { file: string; bytes: number };

/** The absolute out path; refuses an existing file without --yes. */
export function exportTarget(out: string | undefined, yes: boolean): string {
  if (!out) throw new Error('--out <file> is required');
  const file = path.resolve(out);
  if (fs.existsSync(file) && !yes) throw new Error(`'${out}' exists; add --yes to overwrite`);
  return file;
}

/** `export map`: the zoomable page, the code `view --out` runs. */
export function exportMap(
  repoRoot: string,
  opts: {
    cliConfig?: Partial<C4pmConfig>;
    out: string;
    yes: boolean;
    from?: string | null;
    store?: string;
    sprint?: string | null;
    noSource?: boolean;
  },
): ExportResult {
  const target = exportTarget(opts.out, opts.yes);
  const file = writeProjectView(repoRoot, {
    cliConfig: opts.cliConfig,
    outFile: target,
    from: opts.from,
    store: opts.store,
    sprint: opts.sprint,
    noSource: opts.noSource,
  });
  return { file, bytes: fs.statSync(file).size };
}

/** Write a binary file through a temp file and a rename, so a killed run never leaves a half file. */
function writeBinary(file: string, data: Buffer): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch (err) {
    throw writeError(path.dirname(file), err as NodeJS.ErrnoException);
  }
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw writeError(file, err as NodeJS.ErrnoException);
  }
}

/**
 * `export plan`: every plan .c4 file and the io/*.html wireframes as one .zip. Names are relative to the plan folder
 * (to the repo when the plan is the whole repo).
 */
export function exportPlan(
  repoRoot: string,
  config: Partial<C4pmConfig>,
  out: string,
  yes = false,
): ExportResult & { files: number } {
  const target = exportTarget(out, yes);
  const entries = planExportEntries(repoRoot, config);
  if (entries.every((e) => !e.name.endsWith('.c4'))) throw new Error('no .c4 files to export');
  const zip = writeZip(entries);
  writeBinary(target, zip);
  return { file: target, bytes: zip.length, files: entries.length };
}

/** `export board`: the board file, byte for byte. */
export function exportBoard(repoRoot: string, config: Partial<C4pmConfig>, out: string, yes = false): ExportResult {
  const target = exportTarget(out, yes);
  const source = boardExportFile(repoRoot, config);
  if (source === null) throw new Error('this project has no board yet');
  const data = fs.readFileSync(source);
  writeBinary(target, data);
  return { file: target, bytes: data.length };
}

const WHAT = ['map', 'plan', 'board'];

/** `c4mp export <map|plan|board> --out <file>`. */
export function registerExportCommand(program: Command, deps: PlanEditDeps): void {
  addExamples(
    addScanOptions(
      addRepo(
        program
          .command('export')
          .description(
            'Write one thing to a file: map (the zoomable HTML page), plan (every .c4 file and the io/ wireframes as a .zip) or board (board.json). Replaces an existing file only with --yes',
          )
          .argument('<what>', `what to export: ${WHAT.join(', ')}`),
      )
        .requiredOption('--out <file>', 'the file to write')
        .option('--yes', 'replace --out when it exists')
        .option('--from <ref>', 'map only: mark what changed since this stored snapshot (as c4mp view --from)')
        .option('--no-source', 'map only: leave the function and method source out of the page'),
      ['lang', 'ignore', 'tests', 'store', 'sprint'],
    ),
    [
      'c4mp export map --out map.html --repo .',
      'c4mp export plan --out plan.zip --repo . --yes',
      'c4mp export board --out board.json --repo .',
    ],
  ).action((what: string, opts: Opts) => {
    try {
      if (!WHAT.includes(what)) throw new Error(`unknown export '${what}'; choose one of: ${WHAT.join(', ')}`);
      const repoRoot = path.resolve(opts.repo as string);
      const cliConfig = deps.buildCliConfig(opts);
      const out = opts.out as string;
      const yes = opts.yes === true;
      const result =
        what === 'map'
          ? exportMap(repoRoot, {
              cliConfig,
              out,
              yes,
              from: opts.from as string | undefined,
              store: opts.store as string | undefined,
              sprint: opts.sprint as string | undefined,
              noSource: opts.source === false,
            })
          : what === 'plan'
            ? exportPlan(repoRoot, cliConfig, out, yes)
            : exportBoard(repoRoot, cliConfig, out, yes);
      console.log(result.file);
    } catch (err) {
      process.exitCode = emitThrown(opts, 'export', err);
    }
  });
}
