/**
 * b773 + b776 (Phase 33): `c4mp bug-report`. Prints a Markdown report (version, node, os, the last internal error, config
 * key names, repo counts) on stdout FIRST, then saves it under the project's `reports/` folder. Nothing is sent, no
 * browser is opened; `--issue` only prints a link the person opens. Privacy rule: Document/Roadmap/Phase33/PHASE_33_PLAN.md.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Command } from 'commander';
import { addExamples, addRepo } from '../cliHelp';
import { buildBugReport, issueUrl, readLastError, renderBugReportMarkdown, writeReportFile } from '../services/bugReport';
import { errorText } from '../util/text';
import { writeAtomic } from '../util/fsAtomic';
import { emitFailure } from './common';
import type { Opts } from './common';

type BugReportOpts = Opts & { repo: string; out?: string; json?: boolean; issue?: boolean };

export function registerBugReportCommand(program: Command): void {
  const cmd = addRepo(
    program
      .command('bug-report')
      .description(
        'Print a report you can read and paste into a bug report: c4mp version, node, system, the last internal error, ' +
          'the names of the config keys and counts about the repo. No source text, no file or element names, no paths ' +
          'outside the repo, no tokens. c4mp sends nothing and opens nothing; the text is also saved in the project data folder (reports/)',
      ),
  )
    .option('--out <file>', 'also write the report to this file (refused when it exists)')
    .option('--json', 'print the report as JSON')
    .option('--issue', 'also print a link that starts a GitHub issue with a short summary (you open it; c4mp does not)')
    .action((opts: BugReportOpts) => {
      process.exitCode = runBugReport(opts);
    });
  addExamples(cmd, [
    'c4mp bug-report',
    'c4mp bug-report --out report.md',
    'c4mp bug-report --json',
    'c4mp bug-report --issue',
  ]);
}

/** Runs the command; returns the exit code (never process.exit). */
function runBugReport(opts: BugReportOpts): number {
  const repo = path.resolve(opts.repo);
  const outFile = opts.out === undefined ? null : path.resolve(opts.out);
  if (outFile !== null && fs.existsSync(outFile)) return emitFailure(opts, 'bug-report', `${opts.out} exists`);
  const report = buildBugReport(repo, { lastError: readLastError(repo) });
  const markdown = renderBugReportMarkdown(report);
  const issue = opts.issue ? issueUrl({ ...report, message: report.lastError?.message, argv: report.lastError?.argv }) : null;
  if (opts.json) console.log(JSON.stringify(issue ? { ...report, issue } : report, null, 2));
  else {
    console.log(markdown);
    if (issue) console.log(`Open this link to start the issue (c4mp sent nothing, you open it):\n${issue.url}`);
  }
  let code = 0;
  if (outFile !== null) {
    try {
      writeAtomic(outFile, markdown);
    } catch (e) {
      console.error(`error: invalid: could not write ${opts.out}: ${errorText(e)}`);
      code = 1;
    }
  }
  if (writeReportFile(repo, markdown) === null) console.error('note: the report was not saved under reports/ (no project data folder)');
  return code;
}
