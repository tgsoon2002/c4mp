// Phase 33 (b772): the last-error record and the one text-cleaning function of the bug-report feature.
// PRIVACY RULE (Document/Roadmap/Phase33/PHASE_33_PLAN.md): c4mp sends nothing; every text that may leave the
// machine passes through redactText; no source text, no paths outside the repo, no secrets, no env values.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ISSUES_URL, TOOL_VERSION } from '../constants';
import { log } from '../log';
import { resolvePaths } from '../paths';
import { writeAtomic } from '../util/fsAtomic';
import { errorText } from '../util/text';
import { userFile } from '../util/userFiles';

const LAST_ERROR_FILE = 'last-error.json';
const MAX_STACK_LINES = 30;

export interface LastErrorRecord {
  version: string;
  time: string;
  argv: string[];
  message: string;
  stack: string;
  node: string;
  os: string;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replace the folder `root` (and everything under it) by `label`; a longer folder name that only starts alike is kept. */
function swapRoot(text: string, root: string | undefined, label: string): string {
  const clean = root ? root.replace(/[\\/]+$/, '') : '';
  if (clean === '') return text;
  return text.replace(new RegExp(`${escapeRe(clean)}(?![\\w.-])`, 'g'), label);
}

const TOKEN_PATTERNS: RegExp[] = [
  /ghp_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /sk-[A-Za-z0-9-]{20,}/g,
  /Bearer\s+\S+/g,
  /(?:token|password|secret|key)=\S+/gi,
];
const POSIX_PATH = /(?<![\w.:<>~/\\$-])\/[^\s'"`<>()[\]{},;|]+/g;
const WINDOWS_PATH = /(?<![\w])[A-Za-z]:\\[^\s'"`<>|]*/g;

/**
 * b772: the one cleaning function. Tokens become `<redacted>`; the repo folder becomes `<repo>`, the home folder `~`,
 * any other absolute path `<path>`. `roots.home` defaults to the user's home folder. Pure, no I/O.
 */
export function redactText(text: string, roots: { repo?: string; home?: string }): string {
  let out = text;
  for (const re of TOKEN_PATTERNS) out = out.replace(re, '<redacted>');
  out = swapRoot(out, roots.repo, '<repo>');
  out = swapRoot(out, roots.home ?? os.homedir(), '~');
  return out.replace(POSIX_PATH, '<path>').replace(WINDOWS_PATH, '<path>');
}

/** The project's data folder when its project folder exists, else the personal file, else null. */
function lastErrorTarget(repo: string | null): string | null {
  const dataDir = repo === null ? null : projectDataDir(repo);
  return dataDir === null ? userFile(LAST_ERROR_FILE) : path.join(dataDir, LAST_ERROR_FILE);
}

/** The data folder of `repo`'s project, only when the project folder exists (no repo anchor or no project: null). */
function projectDataDir(repo: string): string | null {
  try {
    const p = resolvePaths(repo);
    return fs.existsSync(p.projectDir) ? p.dataDir : null;
  } catch {
    return null;
  }
}

/**
 * b772: write the last internal error to `<project>/data/last-error.json` (project folder known), else to the personal
 * folder, else nowhere. `argv` is process.argv: the two leading words (node, script) are dropped. Never throws:
 * any failure returns null. Returns the file written.
 */
export function recordLastError(repo: string | null, err: unknown, argv: readonly string[]): string | null {
  try {
    const target = lastErrorTarget(repo);
    if (target === null) return null;
    const roots = { repo: repo ?? undefined };
    const raw = err instanceof Error && err.stack ? err.stack : errorText(err);
    const record: LastErrorRecord = {
      version: TOOL_VERSION.split('@')[1],
      time: new Date().toISOString(),
      argv: argv.slice(2).map((w) => redactText(w, roots)),
      message: redactText(errorText(err), roots),
      stack: raw.split('\n').slice(0, MAX_STACK_LINES).map((l) => redactText(l, roots)).join('\n'),
      node: process.version,
      os: `${process.platform} ${process.arch}`,
    };
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeAtomic(target, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
    return target;
  } catch (e) {
    log('bug-report', 'recordLastError failed', { error: errorText(e) });
    return null;
  }
}

/** What issueUrl needs of a report (b773's BugReport and a LastErrorRecord both fit). */
export interface IssueSource {
  version: string;
  os: string;
  node: string;
  message?: string;
  argv?: readonly string[];
}

/**
 * b776: a prefilled GitHub new-issue link. Only a SHORT summary goes into the link (version, os, node, first line of the
 * error, command words; never a stack); the full report is pasted by hand. Everything passes through redactText. The
 * whole url is at most `maxLength` (default 6000); a longer body is cut at a line end and `truncated` is true.
 * The link is only returned: c4mp opens nothing and sends nothing.
 */
export function issueUrl(report: IssueSource, opts: { baseUrl?: string; maxLength?: number } = {}): { url: string; truncated: boolean } {
  const base = `${opts.baseUrl ?? ISSUES_URL}/new`;
  const max = opts.maxLength ?? 6000;
  const clean = (s: string): string => redactText(s, {});
  const first = clean((report.message ?? '').split('\n')[0]).trim();
  const title = (first === '' ? `Bug report from c4mp ${report.version}` : `Bug: ${first}`).slice(0, 80);
  const lines = [`c4mp ${report.version}`, `os: ${report.os}`, `node: ${report.node}`];
  if (first !== '') lines.push(`error: ${first}`);
  if (report.argv && report.argv.length > 0) lines.push(`command: ${report.argv.map(clean).join(' ')}`);
  lines.push('Full report: paste it here (c4mp bug-report prints it)');
  const build = (body: string): string => `${base}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  let url = build(lines.join('\n'));
  if (url.length <= max) return { url, truncated: false };
  const kept = [...lines];
  while (kept.length > 1 && build(kept.join('\n')).length > max) kept.pop();
  let body = kept.join('\n');
  while (body.length > 0 && build(body).length > max) body = body.slice(0, Math.floor(body.length * 0.9));
  url = build(body);
  return { url, truncated: true };
}

function isRecord(v: unknown): v is LastErrorRecord {
  if (typeof v !== 'object' || v === null) return false;
  const r = v as Record<string, unknown>;
  return ['version', 'time', 'message', 'stack', 'node', 'os'].every((k) => typeof r[k] === 'string')
    && Array.isArray(r.argv) && r.argv.every((w) => typeof w === 'string');
}

/** b772: the last error record (project data first, then the personal folder); null when missing or not a record. */
export function readLastError(repo: string): LastErrorRecord | null {
  const dataDir = projectDataDir(repo);
  const files = [dataDir === null ? null : path.join(dataDir, LAST_ERROR_FILE), userFile(LAST_ERROR_FILE)];
  for (const file of files) {
    if (file === null) continue;
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (isRecord(parsed)) return parsed;
    } catch {
      // missing or bad JSON: try the next place
    }
  }
  return null;
}
