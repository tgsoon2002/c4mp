import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { diffPublish, lspSeverity, toDiagnostics, type LspDiagnostic } from '../src/lsp/diagnostics';
import type { LocatedFinding } from '../src/query/check';
import type { Severity } from '../src/types';

// Phase 17 E6 (b816): findings to LSP diagnostics (pure; one case reads a real tmp file for the default line reader).

const ROOT = '/repo/Project';
const C4 = '../.c4mp/projects/p/plan/p.c4';
const uri = (file: string): string => pathToFileURL(path.resolve(ROOT, file)).href;

const located = (file: string | null, line = 1, endLine: number | null = null, extra: Partial<LocatedFinding> = {}): LocatedFinding => ({
  severity: 'info',
  rule: 'planned-not-built',
  id: 'p.api',
  message: 'm',
  location: file === null ? null : { file, line, endLine },
  ...extra,
});

/** A line reader that gives a line of `len(line)` characters and records what was asked. */
function fakeLines(len: (line: number) => number | null = (n) => 10 + n) {
  const asked: [string, number][] = [];
  const read = (abs: string, line: number): string | null => {
    asked.push([abs, line]);
    const n = len(line);
    return n === null ? null : 'x'.repeat(n);
  };
  return { asked, read };
}

describe('lspSeverity', () => {
  it.each([
    ['critical', 1],
    ['warning', 2],
    ['info', 3],
  ] as [Severity, number][])('%s -> %d', (s, n) => {
    expect(lspSeverity(s)).toBe(n);
  });

  it('an unknown severity throws', () => {
    expect(() => lspSeverity('hint' as Severity)).toThrow(/unknown severity 'hint'/);
  });
});

describe('toDiagnostics', () => {
  it('groups per file URI in finding order; relative, ../ and absolute paths resolve against the repo', () => {
    const { read } = fakeLines();
    const map = toDiagnostics(
      [
        located('src/a.ts', 3, null, { id: 'src/a.ts#one' }),
        located(C4, 4, null, { id: 'p.api' }),
        located('src/a.ts', 9, null, { id: 'src/a.ts#two' }),
        located('/abs/board/board.json', 2, null, { id: 'b12' }),
      ],
      ROOT,
      read,
    );
    expect([...map.keys()]).toEqual([uri('src/a.ts'), uri(C4), 'file:///abs/board/board.json']);
    expect(uri(C4)).toBe('file:///repo/.c4mp/projects/p/plan/p.c4');
    expect(map.get(uri('src/a.ts'))!.map((d) => d.data.id)).toEqual(['src/a.ts#one', 'src/a.ts#two']);
  });

  it('range: 0-based lines from line to endLine, the end character is the length of the last line', () => {
    const { asked, read } = fakeLines();
    const [one, span] = toDiagnostics([located('src/a.ts', 3), located('src/a.ts', 7, 19)], ROOT, read).get(uri('src/a.ts'))!;
    expect(one.range).toEqual({ start: { line: 2, character: 0 }, end: { line: 2, character: 13 } });
    expect(span.range).toEqual({ start: { line: 6, character: 0 }, end: { line: 18, character: 29 } });
    expect(asked).toEqual([[path.resolve(ROOT, 'src/a.ts'), 3], [path.resolve(ROOT, 'src/a.ts'), 19]]);
  });

  it('an unreadable line ends at character 0; an endLine before the line is clamped to the line', () => {
    const { read } = fakeLines(() => null);
    const [d, back] = toDiagnostics([located('gone.ts', 5), located('gone.ts', 8, 2)], ROOT, read).get(uri('gone.ts'))!;
    expect(d.range).toEqual({ start: { line: 4, character: 0 }, end: { line: 4, character: 0 } });
    expect(back.range).toEqual({ start: { line: 7, character: 0 }, end: { line: 7, character: 0 } });
  });

  it('the fields: severity mapped, source c4mp, code = rule, message, data.id; a finding without a location is left out', () => {
    const { read } = fakeLines();
    const map = toDiagnostics(
      [
        located(C4, 4, null, { severity: 'critical', rule: 'parse-error', id: 'x.c4', message: 'x.c4:4 bad' }),
        located(C4, 5, null, { severity: 'warning', rule: 'missing-store', id: 'p.db', message: 'no store' }),
        located(null, 1, null, { id: 'lost' }),
      ],
      ROOT,
      read,
    );
    expect(map.size).toBe(1);
    expect(map.get(uri(C4))!.map(({ range: _r, ...rest }) => rest)).toEqual([
      { severity: 1, source: 'c4mp', code: 'parse-error', message: 'x.c4:4 bad', data: { id: 'x.c4' } },
      { severity: 2, source: 'c4mp', code: 'missing-store', message: 'no store', data: { id: 'p.db' } },
    ]);
  });

  it('the default line reader reads the real file (CRLF too); a missing file gives 0', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-lsp-diag-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.ts'), 'first\r\nsecond line\n');
      const map = toDiagnostics([located('a.ts', 2), located('a.ts', 1, 2), located('none.ts', 3)], dir);
      expect(map.get(pathToFileURL(path.join(dir, 'a.ts')).href)!.map((d) => d.range.end)).toEqual([
        { line: 1, character: 11 },
        { line: 1, character: 11 },
      ]);
      expect(map.get(pathToFileURL(path.join(dir, 'none.ts')).href)![0].range.end).toEqual({ line: 2, character: 0 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('diffPublish', () => {
  const diag = (message: string, line = 0): LspDiagnostic => ({
    range: { start: { line, character: 0 }, end: { line, character: 4 } },
    severity: 3,
    source: 'c4mp',
    code: 'r',
    message,
    data: { id: 'i' },
  });

  it('a new file and a changed file are sent; an unchanged file is not; a file that lost its findings gets []; sorted by URI', () => {
    const prev = new Map([
      ['file:///c', [diag('same')]],
      ['file:///a', [diag('old')]],
      ['file:///d', [diag('gone')]],
    ]);
    const next = new Map([
      ['file:///c', [diag('same')]],
      ['file:///a', [diag('old'), diag('added', 3)]],
      ['file:///b', [diag('new')]],
    ]);
    expect(diffPublish(prev, next)).toEqual([
      { uri: 'file:///a', diagnostics: [diag('old'), diag('added', 3)] },
      { uri: 'file:///b', diagnostics: [diag('new')] },
      { uri: 'file:///d', diagnostics: [] },
    ]);
  });

  it('a moved range counts as a change; equal maps send nothing; the first publish sends every file', () => {
    const prev = new Map([['file:///a', [diag('m', 1)]]]);
    expect(diffPublish(prev, new Map([['file:///a', [diag('m', 2)]]]))).toEqual([{ uri: 'file:///a', diagnostics: [diag('m', 2)] }]);
    expect(diffPublish(prev, new Map(prev))).toEqual([]);
    expect(diffPublish(new Map(), prev)).toEqual([{ uri: 'file:///a', diagnostics: [diag('m', 1)] }]);
  });
});
