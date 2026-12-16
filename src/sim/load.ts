import * as fs from 'fs';
import * as path from 'path';
import type { ProjectPaths, SimFileIssue, SimItem } from '../types';
import { parseSim, SIM_ID_RE } from './parse';
import { log } from '../log';

/** `<projectDir>/sim`, next to `board/`: inside `.c4pm/`, so it is committed. */
export function simDirFor(paths: ProjectPaths): string {
  return path.join(paths.projectDir, 'sim');
}

/** `<projectDir>/sim/<id>.json`: one file per s-item. */
export function simFileFor(paths: ProjectPaths, id: string): string {
  return path.join(simDirFor(paths), `${id}.json`);
}

export interface LoadedSims {
  /** Every s-item that parsed without an issue, by number (s-2 before s-10). */
  items: SimItem[];
  /** id -> the exact text read, for every readable `s-<N>.json` (the writer refuses when a file changed since). */
  texts: Map<string, string>;
  /** Per file; a file with an issue is not in `items`. */
  issues: SimFileIssue[];
  /** Tolerated oddities (unknown keys): data was kept; never block a write. */
  notes: SimFileIssue[];
  /** Every `s-<N>` file name, broken or unreadable ones too, by number: minting takes max N + 1 over these. */
  fileIds: string[];
  /** The sim folder when it exists; null when the repo has no project or no sim folder. */
  dir: string | null;
}

const simNumber = (id: string): number => Number(SIM_ID_RE.exec(id)?.[1] ?? 0);
const byNumber = (a: string, b: string): number => simNumber(a) - simNumber(b);

const idOfFile = (name: string): string => name.slice(0, -'.json'.length);

/**
 * Web tier 1 (A1, b1262): the s-items of file texts, no disk. Key = the file name (`s-3.json`). A name that is not
 * `s-<N>.json` is an issue and its text is not read; a broken file is an issue of that file only: the others still load.
 */
export function parseSimFiles(texts: ReadonlyMap<string, string>): Omit<LoadedSims, 'dir'> {
  const out: Omit<LoadedSims, 'dir'> = { items: [], texts: new Map(), issues: [], notes: [], fileIds: [] };
  for (const name of texts.keys()) {
    const id = idOfFile(name);
    if (SIM_ID_RE.test(id)) out.fileIds.push(id);
    else out.issues.push({ file: name, message: 'file name must be s-<N>.json (file skipped)' });
  }
  out.fileIds.sort(byNumber);
  for (const id of out.fileIds) {
    const name = `${id}.json`;
    const text = texts.get(name) as string;
    out.texts.set(id, text);
    const parsed = parseSim(text, name);
    out.issues.push(...parsed.issues);
    out.notes.push(...parsed.notes);
    if (parsed.data) out.items.push(parsed.data);
  }
  log('sim', 'parseSimFiles', { files: out.fileIds.length, items: out.items.length, issues: out.issues.length });
  return out;
}

/**
 * Read-only: every `sim/s-<N>.json` of `project` (the caller found the project). Never creates a folder or a file.
 * No project or no folder -> nothing. Files that are not `.json` are ignored; a `.json` whose name is not `s-<N>.json`
 * is an issue. A broken or unreadable file is an issue of that file only: the others still load (parseSimFiles).
 */
export function loadSims(project: ProjectPaths | null): LoadedSims {
  const none: LoadedSims = { items: [], texts: new Map(), issues: [], notes: [], fileIds: [], dir: null };
  if (!project) return none;
  const dir = simDirFor(project);
  if (!fs.existsSync(dir)) return none;

  let names: string[];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.json')).map((e) => e.name);
  } catch (err) {
    return { ...none, dir, issues: [{ file: '', message: `cannot read ${dir}: ${(err as Error).message}` }] };
  }
  const texts = new Map<string, string>();
  const unreadable: SimFileIssue[] = [];
  for (const name of names) {
    if (!SIM_ID_RE.test(idOfFile(name))) { texts.set(name, ''); continue; }   // only the name is judged: never read
    try {
      texts.set(name, fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch (err) {
      log('sim', 'loadSims read failed', { file: name, error: (err as Error).message });
      unreadable.push({ file: name, message: `cannot read ${path.join(dir, name)}: ${(err as Error).message}` });
    }
  }
  const out: LoadedSims = { ...parseSimFiles(texts), dir };
  if (unreadable.length > 0) {
    // Their ids still count for minting; issues keep their order: bad names first (number 0), then by number.
    out.fileIds = [...out.fileIds, ...unreadable.map((i) => idOfFile(i.file))].sort(byNumber);
    out.issues = [...out.issues, ...unreadable].sort((a, b) => byNumber(idOfFile(a.file), idOfFile(b.file)));
  }
  return out;
}
