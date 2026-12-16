// FIND-3 (b326, K2(b)): the ack file `<projectDir>/acknowledged.json` (committed). Read, validate, serialize, edit and the
// guarded write. Acks are presentation only: the plan write gate never reads this file.
import * as fs from 'fs';
import * as path from 'path';
import type { PlanFinding, ProjectPaths } from '../types';
import { writeAtomic } from '../util/fsAtomic';
import type { AckEntry } from './types';

/** The file name, in the project folder next to `plan/`, `board/` and `sim/`. */
export const ACK_FILE_NAME = 'acknowledged.json';

/** The whole file: `{ "schemaVersion": 1, "entries": [...] }`. */
export interface AckFile { schemaVersion: 1; entries: AckEntry[] }

/** `<projectDir>/acknowledged.json`. */
export function ackFileFor(project: ProjectPaths): string {
  return path.join(project.projectDir, ACK_FILE_NAME);
}

const ENTRY_KEYS = ['rule', 'id', 'glob', 'reason', 'added'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** What an entry targets: `id <id>` or `glob <pattern>`. */
export function ackTarget(a: AckEntry): string {
  return a.id !== undefined ? `id ${a.id}` : `glob ${a.glob}`;
}

/** Parse and validate the file text. Throws one Error: the first line names the file problem, later lines one problem each. */
export function parseAckFile(text: string): AckFile {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (err) { throw new Error(`${ACK_FILE_NAME} is not valid JSON: ${(err as Error).message}`); }
  const problems: string[] = [];
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${ACK_FILE_NAME} must be a JSON object`);
  const o = raw as Record<string, unknown>;
  if (o.schemaVersion !== 1) problems.push(`schemaVersion must be 1 (got ${JSON.stringify(o.schemaVersion)})`);
  for (const k of Object.keys(o)) if (k !== 'schemaVersion' && k !== 'entries') problems.push(`unknown key '${k}'`);
  const entries: AckEntry[] = [];
  if (!Array.isArray(o.entries)) problems.push('entries must be an array');
  else {
    o.entries.forEach((e, i) => {
      const at = `entries[${i}]`;
      if (typeof e !== 'object' || e === null || Array.isArray(e)) { problems.push(`${at} must be an object`); return; }
      const r = e as Record<string, unknown>;
      for (const k of Object.keys(r)) if (!ENTRY_KEYS.includes(k)) problems.push(`${at}: unknown key '${k}'`);
      const str = (k: string): boolean => typeof r[k] === 'string' && (r[k] as string).trim() !== '';
      if (!str('rule')) problems.push(`${at}: rule must be a non-empty string`);
      if (!str('reason')) problems.push(`${at}: reason must be a non-empty string`);
      if (typeof r.added !== 'string' || !DATE_RE.test(r.added)) problems.push(`${at}: added must be a date YYYY-MM-DD`);
      const hasId = r.id !== undefined;
      const hasGlob = r.glob !== undefined;
      if (hasId === hasGlob) problems.push(`${at}: needs exactly one of id or glob`);
      if (hasId && !str('id')) problems.push(`${at}: id must be a non-empty string`);
      if (hasGlob && !str('glob')) problems.push(`${at}: glob must be a non-empty string`);
      entries.push({
        rule: String(r.rule), ...(hasId ? { id: String(r.id) } : {}), ...(hasGlob ? { glob: String(r.glob) } : {}),
        reason: String(r.reason), added: String(r.added),
      });
    });
  }
  if (problems.length > 0) throw new Error([`${ACK_FILE_NAME} is invalid`, ...problems].join('\n'));
  return { schemaVersion: 1, entries };
}

/** The file text: keys in a fixed order (rule, id|glob, reason, added), two-space indent, one newline at the end. */
export function serializeAckFile(f: AckFile): string {
  const entries = f.entries.map((e) => ({
    rule: e.rule, ...(e.id !== undefined ? { id: e.id } : {}), ...(e.glob !== undefined ? { glob: e.glob } : {}),
    reason: e.reason, added: e.added,
  }));
  return `${JSON.stringify({ schemaVersion: 1, entries }, null, 2)}\n`;
}

/** The read ack file: `file` null without a project; `text` null when the file is missing; `error` when it does not parse. */
export interface LoadedAcks { file: string | null; text: string | null; entries: AckEntry[]; error: string | null }

/** Read the project's ack file. No project or no file = no entries. A bad file gives `error` and no entries (never throws). */
export function loadAcks(project: ProjectPaths | null): LoadedAcks {
  if (!project) return { file: null, text: null, entries: [], error: null };
  const file = ackFileFor(project);
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { file, text: null, entries: [], error: null };
    return { file, text: null, entries: [], error: `${ACK_FILE_NAME} is not readable: ${(err as Error).message}` };
  }
  try { return { file, text, entries: parseAckFile(text).entries, error: null }; } catch (err) {
    return { file, text, entries: [], error: (err as Error).message };
  }
}

/** Same rule and the same id, or the same glob. */
export function sameAck(a: AckEntry, b: AckEntry): boolean {
  return a.rule === b.rule && a.id === b.id && a.glob === b.glob;
}

/** A finding the check marked as acknowledged (runCheck adds `acknowledged: true`; JSON and MCP output carry it). */
export type AckedFinding = PlanFinding & { acknowledged?: true };

export function isAcknowledged(f: PlanFinding): boolean {
  return (f as AckedFinding).acknowledged === true;
}

/**
 * The guarded write of the ack file: refused when the file changed since `before` was read (null = it did not exist),
 * written atomically, read back and parsed; a bad read-back restores the old text (or removes the new file) and throws.
 */
export function writeAckFileGuarded(file: string, before: string | null, next: string): void {
  let now: string | null = null;
  try { now = fs.readFileSync(file, 'utf8'); } catch { now = null; }
  if (now !== before) throw new Error(`${ACK_FILE_NAME} changed since it was read; run the command again`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomic(file, next);
  try {
    parseAckFile(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (before === null) fs.rmSync(file, { force: true }); else writeAtomic(file, before);
    throw new Error(`rolled back ${ACK_FILE_NAME}: ${(err as Error).message}`);
  }
}
