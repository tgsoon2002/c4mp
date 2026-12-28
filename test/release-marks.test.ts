import { formatReleaseMarks, parseReleaseMarks, RELEASE_MARKS_FILE } from '../src/release/marks';
import { ReleaseMark } from '../src/types';

const parse = (lines: string[]) => parseReleaseMarks(lines.join('\n'), RELEASE_MARKS_FILE);
const plain = (marks: Map<string, Map<string, ReleaseMark>>) =>
  Object.fromEntries([...marks].map(([release, items]) => [release, Object.fromEntries(items)]));

describe('release marks file', () => {
  it('reads marks, notes, comments, blank lines, commits and targets', () => {
    const out = parse(['# header', '', 'next b1336 in\r', 'next b1340 skip # waits for the token spec',
      'next commit:1a2b3c4d skip', 'v0.15.0 target:open-vsx skip', '   # indented comment']);
    expect(out.problems).toEqual([]);
    expect(plain(out.marks)).toEqual({
      next: { b1336: 'in', b1340: 'skip', 'commit:1a2b3c4d': 'skip' },
      '0.15.0': { 'target:open-vsx': 'skip' },
    });
  });

  it('lets the last line win and names it', () => {
    const out = parse(['next b1 in', 'next b1 skip']);
    expect(out.marks.get('next')?.get('b1')).toBe('skip');
    expect(out.problems).toEqual(['release-marks.txt:2: b1 is marked twice for next; this line wins']);
  });

  it.each([
    'next b1',
    'next b1 maybe',
    'next b1 skip extra',
    'soon b1 skip',
    'next 1340 skip',
    '<<<<<<< HEAD',
  ])('reports the line %j and reads no mark from it', (line) => {
    const out = parse([line]);
    expect(out.marks.size).toBe(0);
    expect(out.problems).toEqual([`release-marks.txt:1: not "<release> <item> <in|skip>": "${line}"`]);
  });

  it('writes sorted lines that read back to the same text', () => {
    const marks = parse(['next b10 skip', 'next b2 in', '0.10.0 b1 skip', '0.9.0 b1 skip', 'next target:npm skip']).marks;
    const text = formatReleaseMarks(marks);
    expect(text.split('\n')).toEqual([
      '# C4MP release marks: <release> <item> <in|skip> [# note]. <release> = a version or "next".',
      '0.9.0 b1 skip', '0.10.0 b1 skip', 'next b2 in', 'next b10 skip', 'next target:npm skip', '',
    ]);
    const again = parseReleaseMarks(text, RELEASE_MARKS_FILE);
    expect(again.problems).toEqual([]);
    expect(formatReleaseMarks(again.marks)).toBe(text);
  });
});
