/**
 * Release notes file -> releases with sections and b-id mentions (b1373 R0, spec 2.2.1). Pure: no Node imports, so
 * C4MP Lite bundles it. Nothing is guessed: a level-2 heading that names no version is a problem line.
 */
import { ReleaseNoteSection } from '../types';

export interface NotesRelease {
  version: string | null;      // without the leading 'v'; null = Unreleased
  unreleased: boolean;
  date: string | null;         // the first YYYY-MM-DD on the heading line
  heading: string;             // the heading line as written (trailing blanks cut)
  line: number;                // 1-based
  sections: ReleaseNoteSection[];
  url?: string;                // from a Keep a Changelog link line
}

/** The notes file names tried, best first, when the config names none. */
export const NOTES_NAMES = ['CHANGELOG.md', 'CHANGES.md', 'HISTORY.md', 'RELEASES.md'];
const MAX_RANGE = 200;
export const VERSION = String.raw`v?\d+(?:\.\d+){1,2}(?:-[0-9A-Za-z.]+)?`;
const HEADING_VERSION = new RegExp(String.raw`^\[?(?:version\s+)?(${VERSION})(?=$|[\]\s(,:\u2013\u2014-])`, 'i');
const HEADING_UNRELEASED = /^\[?unreleased(?!\w)/i;
const LINK_LINE = new RegExp(String.raw`^\[(unreleased|${VERSION})\]:\s*<?(https?://[^\s>]+)>?`, 'i');

const linkKey = (label: string): string => label.toLowerCase().replace(/^v/, '');

function scanMentions(text: string): { ids: string[]; wide: string[] } {
  const ids = new Set<string>();
  const wide: string[] = [];
  for (const m of text.matchAll(/\bb(\d+)\b(?:-b(\d+)\b)?/g)) {
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    if (to > from && to - from < MAX_RANGE) {
      for (let n = from; n <= to; n++) ids.add(`b${n}`);
      continue;
    }
    if (to - from >= MAX_RANGE) wide.push(m[0]);
    ids.add(`b${m[1]}`);
    if (m[2] !== undefined) ids.add(`b${m[2]}`);
  }
  return { ids: [...ids], wide };
}

/** The board ids a text names: b12 and ranges b770-b777 (a range over 200 ids gives only its two ends). */
export function expandMentions(text: string): string[] {
  return scanMentions(text).ids;
}

function trimBlank(lines: string[]): string[] {
  let from = 0;
  let to = lines.length;
  while (from < to && !lines[from].trim()) from++;
  while (to > from && !lines[to - 1].trim()) to--;
  return lines.slice(from, to);
}

export function parseReleaseNotes(text: string, file: string): { releases: NotesRelease[]; intro: string; problems: string[] } {
  const releases: NotesRelease[] = [];
  const intro: string[] = [];
  const problems: string[] = [];
  const urls = new Map<string, string>();
  let current: NotesRelease | null = null;
  let section: ReleaseNoteSection | null = null;
  let skipping = false;          // inside a level-2 heading that names no version
  let fenced = false;

  text.replace(/^\uFEFF/, '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trimEnd();
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const link = fenced ? null : LINK_LINE.exec(line);
    if (link) { urls.set(linkKey(link[1]), link[2]); return; }
    for (const range of scanMentions(line).wide) {
      problems.push(`${file}:${i + 1}: ${range} is wider than ${MAX_RANGE} ids; only its two ends are read`);
    }
    const h2 = fenced ? null : /^##(?!#)\s*(.*)$/.exec(line);
    if (h2) {
      const unreleased = HEADING_UNRELEASED.test(h2[1]);
      const version = unreleased ? null : HEADING_VERSION.exec(h2[1])?.[1].replace(/^v/i, '') ?? null;
      current = null;
      section = null;
      skipping = !unreleased && version === null;
      if (skipping) { problems.push(`${file}:${i + 1}: heading "${line}" names no version; skipped`); return; }
      const date = /\d{4}-\d{2}-\d{2}/.exec(h2[1])?.[0] ?? null;
      current = { version, unreleased, date, heading: line, line: i + 1, sections: [] };
      releases.push(current);
      return;
    }
    if (!current) { if (!skipping) intro.push(line); return; }
    const h3 = fenced ? null : /^###(?!#)\s*(.*?)(?:\s+#+)?$/.exec(line);
    if (h3) { section = { heading: h3[1], lines: [] }; current.sections.push(section); return; }
    if (!section) {
      if (!line.trim()) return;
      section = { heading: '', lines: [] };
      current.sections.push(section);
    }
    section.lines.push(line);
  });

  for (const release of releases) {
    for (const s of release.sections) s.lines = trimBlank(s.lines);
    const url = urls.get(release.version === null ? 'unreleased' : linkKey(release.version));
    if (url) release.url = url;
  }
  return { releases, intro: trimBlank(intro).join('\n'), problems };
}
