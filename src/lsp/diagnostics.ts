/**
 * Phase 17 E6 (b816): check findings as LSP 3.17 diagnostics. Pure except the default line reader (it reads the files
 * that hold a finding, once per call, to give the range its real end). The check runner (./checker.ts) keeps the last
 * map and publishes only what changed (diffPublish).
 */
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import type { LocatedFinding } from '../query/check';
import type { Severity } from '../types';

/** LSP Position: 0-based line and character. */
export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

/** LSP DiagnosticSeverity: 1 Error, 2 Warning, 3 Information (4 Hint is not used). */
export type LspSeverity = 1 | 2 | 3;

/** One LSP Diagnostic of a c4mp finding. `code` is the rule, `data.id` the finding id (a later code action reads it). */
export interface LspDiagnostic {
  range: LspRange;
  severity: LspSeverity;
  source: 'c4mp';
  code: string;
  message: string;
  data: { id: string };
}

/** One textDocument/publishDiagnostics to send: an empty list clears the file in the editor. */
export interface LspFilePublish {
  uri: string;
  diagnostics: LspDiagnostic[];
}

/** The text of a 1-based line of an absolute file, null when the file or the line cannot be read. */
export type LineText = (absFile: string, line: number) => string | null;

const SEVERITY: Record<Severity, LspSeverity> = { critical: 1, warning: 2, info: 3 };

/** c4mp severity to LSP DiagnosticSeverity: critical 1 (Error), warning 2 (Warning), info 3 (Information). */
export function lspSeverity(s: Severity): LspSeverity {
  const v = SEVERITY[s];
  if (v === undefined) throw new Error(`unknown severity '${String(s)}'`);
  return v;
}

/** A line reader that reads each file once (a missing or binary-unreadable file gives null for every line). */
function cachedLineText(): LineText {
  const files = new Map<string, string[] | null>();
  return (absFile, line) => {
    let lines = files.get(absFile);
    if (lines === undefined) {
      try {
        lines = fs.readFileSync(absFile, 'utf8').split(/\r?\n/);
      } catch {
        lines = null;
      }
      files.set(absFile, lines);
    }
    return lines !== null && line >= 1 && line <= lines.length ? lines[line - 1] : null;
  };
}

/**
 * The located findings grouped per file URI (`pathToFileURL` of the file resolved against `repoRoot`: repo-relative,
 * `../` and absolute paths alike), in finding order. Range: start = the first character of `line`, end = the end of
 * `endLine` (else of `line`); lines are 0-based, the end character is the line's length (0 when it cannot be read).
 * A finding without a location is left out (locateFindings gives one whenever the plan has a file).
 */
export function toDiagnostics(
  located: readonly LocatedFinding[],
  repoRoot: string,
  lineText: LineText = cachedLineText(),
): Map<string, LspDiagnostic[]> {
  const out = new Map<string, LspDiagnostic[]>();
  for (const f of located) {
    const loc = f.location;
    if (loc === null) continue;
    const abs = path.resolve(repoRoot, loc.file);
    const startLine = Math.max(1, loc.line);
    const endLine = Math.max(startLine, loc.endLine ?? startLine);
    const diagnostic: LspDiagnostic = {
      range: {
        start: { line: startLine - 1, character: 0 },
        end: { line: endLine - 1, character: lineText(abs, endLine)?.length ?? 0 },
      },
      severity: lspSeverity(f.severity),
      source: 'c4mp',
      code: f.rule,
      message: f.message,
      data: { id: f.id },
    };
    const uri = pathToFileURL(abs).href;
    const list = out.get(uri);
    if (list) list.push(diagnostic);
    else out.set(uri, [diagnostic]);
  }
  return out;
}

const sameList = (a: readonly LspDiagnostic[], b: readonly LspDiagnostic[]): boolean =>
  a.length === b.length && JSON.stringify(a) === JSON.stringify(b);

/**
 * What to publish to go from `prev` to `next`, sorted by URI: a new or changed file with its diagnostics, a file that
 * lost all its findings with `[]` (clears it in the editor); an unchanged file is not sent.
 */
export function diffPublish(
  prev: ReadonlyMap<string, readonly LspDiagnostic[]>,
  next: ReadonlyMap<string, readonly LspDiagnostic[]>,
): LspFilePublish[] {
  const out: LspFilePublish[] = [];
  for (const [uri, list] of next) {
    const before = prev.get(uri);
    if (!before || !sameList(before, list)) out.push({ uri, diagnostics: [...list] });
  }
  for (const uri of prev.keys()) if (!next.has(uri)) out.push({ uri, diagnostics: [] });
  return out.sort((a, b) => (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0));
}
