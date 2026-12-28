// Phase 33 (b772): the last-error record and the one text-cleaning function of the bug-report feature.
// PRIVACY RULE (Document/Roadmap/Phase33/PHASE_33_PLAN.md): c4mp sends nothing; every text that may leave the
// machine passes through redactText; no source text, no paths outside the repo, no secrets, no env values.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ISSUES_URL, TOOL_VERSION } from '../constants';
import { loadConfig } from '../config';
import { listSourceFiles } from '../importer/walk';
import { log } from '../log';
import { resolvePaths } from '../paths';
import { readBoard } from '../query/board';
import { loadPlanState } from './planState';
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
  /(?:token|password|passwd|secret|api[_-]?key)\s*:\s*\S+/gi,
  /gh[osur]_[A-Za-z0-9]{20,}/g,
  /npm_[A-Za-z0-9]{20,}/g,
  /xox[abprs]-[A-Za-z0-9-]{8,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g,
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const URL_USERINFO = /([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@'"`<>]+@/g;
const FILE_URL = /file:\/\/[^\s'"`<>()[\]{},;|]*/gi;
const POSIX_PATH = /(?<![\w.:<>~/\\$-])\/[^\s'"`<>()[\]{},;|]+/g;
const WINDOWS_PATH = /(?<![\w])[A-Za-z]:\\[^\s'"`<>|]*/g;

/**
 * b772: the one cleaning function. Tokens become `<redacted>`; the repo folder becomes `<repo>`, the home folder `~`,
 * any other absolute path `<path>`. `roots.home` defaults to the user's home folder. Pure, no I/O.
 */
export function redactText(text: string, roots: { repo?: string; home?: string }): string {
  let out = text;
  for (const re of TOKEN_PATTERNS) out = out.replace(re, '<redacted>');
  out = out.replace(URL_USERINFO, '$1<redacted>@').replace(EMAIL, '<email>').replace(FILE_URL, '<path>');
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

/** A cut can leave half of an emoji (a lone surrogate), and encodeURIComponent throws on it: drop such halves. */
function wellFormed(s: string): string {
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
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
  const first = wellFormed(clean((report.message ?? '').split('\n')[0]).trim());
  const title = wellFormed((first === '' ? `Bug report from c4mp ${report.version}` : `Bug: ${first}`).slice(0, 80));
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
  while (body.length > 0 && build(body).length > max) body = wellFormed(body.slice(0, Math.floor(body.length * 0.9)));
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

// ---------- b773: the report itself ----------

/** Counts only: no file names, no element names, no text (Q2 a). */
export interface RepoShape {
  filesByLanguage: Record<string, number>;
  planPresent: boolean;
  boardPresent: boolean;
  simPresent: boolean;
  elementCount: number;
  boardItemCount: number;
}

export interface BugReport {
  version: string;
  time: string;
  node: string;
  os: string;
  command: string | null;
  lastError: LastErrorRecord | null;
  configKeys: string[];
  shape: RepoShape | null;
}

const LANGUAGE_OF_EXTENSION: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescript', '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript',
  '.py': 'python', '.java': 'java', '.rs': 'rust', '.cs': 'csharp', '.php': 'php', '.go': 'go', '.kt': 'kotlin',
  '.swift': 'swift', '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.cc': 'cpp', '.hpp': 'cpp',
};

/** b773: counts of the repo (source files per language, plan and board sizes). Never throws: an unreadable repo gives null. */
export function repoShape(repo: string): RepoShape | null {
  try {
    const filesByLanguage: Record<string, number> = {};
    for (const f of listSourceFiles(repo, { extensions: Object.keys(LANGUAGE_OF_EXTENSION) })) {
      const lang = LANGUAGE_OF_EXTENSION[path.extname(f).toLowerCase()];
      if (lang) filesByLanguage[lang] = (filesByLanguage[lang] ?? 0) + 1;
    }
    const shape: RepoShape = { filesByLanguage, planPresent: false, boardPresent: false, simPresent: false, elementCount: 0, boardItemCount: 0 };
    try {
      const state = loadPlanState(repo);
      if (state) {
        shape.planPresent = true;
        shape.elementCount = state.plan.elements.length;
      }
    } catch (e) {
      log('bug-report', 'repoShape plan unreadable', { error: errorText(e) });
    }
    const board = readBoard(repo);
    if (board.state === 'ok') {
      shape.boardPresent = true;
      shape.boardItemCount = board.data.boards.reduce((n, b) => n + b.items.length, 0);
    }
    const p = resolvePaths(repo);
    shape.simPresent = fs.existsSync(path.join(p.projectDir, 'sim'));
    return shape;
  } catch (e) {
    log('bug-report', 'repoShape failed', { error: errorText(e) });
    return null;
  }
}

/** The names of the config keys (never values, which may be paths); [] when the config cannot be loaded. */
function configKeysOf(repo: string): string[] {
  try {
    return Object.keys(loadConfig(repo)).sort();
  } catch {
    return [];
  }
}

/**
 * b773: collect the report. Reads the repo's shape and config key names; nothing is written or sent. `lastError` is
 * already redacted when it comes from readLastError; it is cleaned again here, so a hand-made record is safe too.
 */
export function buildBugReport(repo: string, opts: { lastError?: LastErrorRecord | null; now?: Date; home?: string } = {}): BugReport {
  const roots = { repo, home: opts.home };
  const last = opts.lastError ?? null;
  return {
    version: TOOL_VERSION.split('@')[1],
    time: (opts.now ?? new Date()).toISOString(),
    node: process.version,
    os: `${process.platform} ${process.arch}`,
    command: last ? last.argv.map((w) => redactText(w, roots)).join(' ') : null,
    lastError: last && {
      ...last,
      argv: last.argv.map((w) => redactText(w, roots)),
      message: redactText(last.message, roots),
      stack: last.stack.split('\n').map((l) => redactText(l, roots)).join('\n'),
    },
    configKeys: configKeysOf(repo),
    shape: repoShape(repo),
  };
}

/** b773: the report as Markdown (what stdout and `reports/<date>-<n>.md` hold). Pure. */
export function renderBugReportMarkdown(report: BugReport): string {
  const lines = ['# c4mp bug report', '', '## Build', '', `- c4mp ${report.version}`, `- node ${report.node}`, `- os ${report.os}`,
    `- time ${report.time}`, '', '## Last error', ''];
  if (report.lastError === null) {
    lines.push('none recorded');
  } else {
    lines.push(`- command: ${report.command ?? ''}`, `- version: ${report.lastError.version}`, `- time: ${report.lastError.time}`,
      `- message: ${report.lastError.message.split('\n')[0]}`, '', '```', report.lastError.stack, '```');
  }
  lines.push('', '## Settings', '', report.configKeys.length === 0 ? 'none read' : report.configKeys.map((k) => `- ${k}`).join('\n'),
    '', '## Repo shape', '');
  const s = report.shape;
  if (s === null) {
    lines.push('not readable');
  } else {
    const langs = Object.entries(s.filesByLanguage).sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${k} ${n}`).join(', ');
    lines.push(`- files: ${langs === '' ? 'none' : langs}`, `- plan: ${s.planPresent ? `yes, ${s.elementCount} elements` : 'no'}`,
      `- board: ${s.boardPresent ? `yes, ${s.boardItemCount} items` : 'no'}`, `- simulations: ${s.simPresent ? 'yes' : 'no'}`);
  }
  lines.push('', 'Read this text before you share it. c4mp sent nothing.', '');
  return lines.join('\n');
}

/**
 * b773: save the report text as `reports/<YYYY-MM-DD>-<n>.md` (n = the next free number) in the project's data folder,
 * else the personal folder, else nowhere. Best effort: any failure returns null. Returns the file written.
 */
export function writeReportFile(repo: string, markdown: string, now: Date = new Date()): string | null {
  try {
    const dataDir = projectDataDir(repo);
    const dir = dataDir === null ? userFile('reports') : path.join(dataDir, 'reports');
    if (dir === null) return null;
    fs.mkdirSync(dir, { recursive: true });
    const day = now.toISOString().slice(0, 10);
    let n = 1;
    while (fs.existsSync(path.join(dir, `${day}-${n}.md`))) n++;
    const file = path.join(dir, `${day}-${n}.md`);
    writeAtomic(file, markdown, { mode: 0o600 });
    return file;
  } catch (e) {
    log('bug-report', 'writeReportFile failed', { error: errorText(e) });
    return null;
  }
}
