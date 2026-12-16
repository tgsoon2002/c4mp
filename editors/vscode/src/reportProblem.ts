// C4MP: Report a Problem... (E12c). Pure of `vscode`: editor calls are injected. Uses `c4mp bug-report` only when it exists (b773).
import { failureLine } from './runC4mp';

/** Repo name from b966; K confirms it exists before the release. */
export const ISSUES_URL = 'https://github.com/tgsoon2002/c4mp/issues';

export function issuesUrl(): string {
  return ISSUES_URL;
}

export interface ReportInfo {
  extensionVersion: string;
  c4mpVersion: string | null;
  /** e.g. `${process.platform} ${process.arch}`. */
  os: string;
  vscodeVersion?: string;
}

export function reportBody(info: ReportInfo): string {
  const lines = [
    '**What happened?**',
    '',
    '',
    '---',
    `c4mp: ${info.c4mpVersion ?? 'not found'}`,
    `extension: ${info.extensionVersion}`,
    `os: ${info.os}`,
  ];
  if (info.vscodeVersion) lines.push(`vscode: ${info.vscodeVersion}`);
  return lines.join('\n');
}

/** The new-issue page with title and body filled in (version and OS in the body). */
export function newIssueUrl(info: ReportInfo): string {
  const q = `title=${encodeURIComponent('Problem report')}&body=${encodeURIComponent(reportBody(info))}`;
  return `${ISSUES_URL}/new?${q}`;
}

export const NO_BUG_REPORT_MESSAGE = 'Report a problem needs a c4mp with the bug-report command (Phase 33). Open the issues page instead?';

export function bugReportHelpArgv(): string[] {
  // `c4mp help bug-report` exits 1 when absent; `bug-report --help` prints root help and exits 0.
  return ['help', 'bug-report'];
}

/** b773 defines the real flags; this follows the spec flow (`--repo`, `--text`). Re-read `c4mp bug-report --help` when b773 lands. */
export function bugReportArgv(repo: string, text: string): string[] {
  return ['bug-report', '--repo', repo, '--text', text];
}

export function firstLine(text: string): string {
  return text.split(/\r?\n/).find((l) => l.trim() !== '') ?? 'c4mp failed';
}

export interface ReportDeps {
  repo: string | null;
  info: ReportInfo;
  run(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }>;
  askText(): Promise<string | undefined>;
  /** Offers [Open issues page] with `message`; opens `url` when picked. */
  offerIssues(message: string, url: string): Promise<void>;
  showError(message: string): Promise<void>;
  /** Shows the saved report path with [Open]. */
  showSaved(path: string): Promise<void>;
}

export async function reportProblem(deps: ReportDeps): Promise<void> {
  let has = false;
  try {
    has = (await deps.run(bugReportHelpArgv())).code === 0;
  } catch {
    has = false;
  }
  if (!has || !deps.repo) return deps.offerIssues(NO_BUG_REPORT_MESSAGE, newIssueUrl(deps.info));
  const text = await deps.askText();
  if (text === undefined) return;
  try {
    const r = await deps.run(bugReportArgv(deps.repo, text));
    if (r.code !== 0) return await deps.showError(failureLine(r));
    await deps.showSaved(firstLine(r.stdout));
  } catch (e) {
    await deps.showError(e instanceof Error ? e.message : String(e));
  }
}
