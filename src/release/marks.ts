/**
 * The include / skip marks of a release: `plan/release-marks.txt`, one `<release> <item> <in|skip> [# note]` line per
 * mark (b1373 R1, spec 2.4). Pure: no Node imports, so C4MP Lite bundles it.
 */
import { ReleaseMark } from '../types';

export const RELEASE_MARKS_FILE = 'release-marks.txt';

const HEADER = '# C4MP release marks: <release> <item> <in|skip> [# note]. <release> = a version or "next".';
const MARK_LINE = /^(next|v?\d+(?:\.\d+){1,2}(?:-[0-9A-Za-z.]+)?)\s+(b\d+|commit:[0-9a-fA-F]+|target:[^\s#]+)\s+(in|skip)(?:\s+#.*)?$/;

/** marks: release ('next' or a version without 'v') -> item ('b12', 'commit:<sha>', 'target:<id>') -> mark. */
export function parseReleaseMarks(text: string, file: string): { marks: Map<string, Map<string, ReleaseMark>>; problems: string[] } {
  const marks = new Map<string, Map<string, ReleaseMark>>();
  const problems: string[] = [];
  text.replace(/^\uFEFF/, '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const m = MARK_LINE.exec(line);
    if (!m) { problems.push(`${file}:${i + 1}: not "<release> <item> <in|skip>": "${line}"`); return; }
    const release = m[1].replace(/^v/, '');
    let items = marks.get(release);
    if (!items) marks.set(release, items = new Map());
    if (items.has(m[2])) problems.push(`${file}:${i + 1}: ${m[2]} is marked twice for ${release}; this line wins`);
    items.set(m[2], m[3] as ReleaseMark);
  });
  return { marks, problems };
}

/** The order of release names and of item refs in the file. */
export const compareMarkKeys = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

const inOrder = <T>(map: Map<string, T>): [string, T][] => [...map].sort(([a], [b]) => compareMarkKeys(a, b));

/** The canonical text: the header, then the marks sorted by release and item, so two branches change different lines. */
export function formatReleaseMarks(marks: Map<string, Map<string, ReleaseMark>>): string {
  const lines = inOrder(marks).flatMap(([release, items]) => inOrder(items).map(([item, mark]) => `${release} ${item} ${mark}`));
  return [HEADER, ...lines].join('\n') + '\n';
}
