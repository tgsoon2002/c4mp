import { formatCheckText, hiddenInfoLine } from '../src/findings';
import { formatFindings } from '../src/query/format';
import type { PlanFinding } from '../src/types';

// FIND-2 (b323, K2(g)): the text of `c4mp check`: grouped by file, info hidden behind one summary line, --all shows it.

const f = (severity: PlanFinding['severity'], rule: string, id: string): PlanFinding => ({ severity, rule, id, message: `${rule} ${id}` });

const raw: PlanFinding[] = [
  f('critical', 'unassigned-code', 'src/c.ts#q'),
  f('warning', 'duplicate-fqn', 'shop.api'),
  f('warning', 'unplanned-code', 'src/w.ts#a'),
  f('warning', 'unplanned-code', 'src/w.ts#b'),
  f('info', 'shared-auto', 'src/render/a.ts#x'),
  f('info', 'shared-auto', 'src/render/a.ts#y'),
  f('info', 'shared-auto', 'src/tags.ts#z'),
  f('info', 'planned-not-built', 'shop.api.fn'),
];

describe('formatCheckText (FIND-2)', () => {
  it('hides info behind one summary line, rules by count; the header still counts every finding', () => {
    const lines = formatCheckText(raw, 'shop').split('\n');
    expect(lines[0]).toBe('c4mp check · shop · 8 findings (1 critical, 3 warning, 4 info)');
    expect(lines.filter((l) => l.startsWith('info'))).toEqual([]);
    expect(lines[lines.length - 1]).toBe('4 info hidden: shared-auto x3, planned-not-built x1 - use --all to show');
    expect(lines).toHaveLength(1 + 3 + 1);   // header, 3 rows (the two unplanned-code share one), hidden line
  });

  it('groups file#name findings of one severity + rule + file on one line; other ids stay one line each', () => {
    const text = formatCheckText(raw, 'shop');
    expect(text).toContain('critical unassigned-code src/c.ts#q  unassigned-code src/c.ts#q');
    expect(text).toContain('warning  unplanned-code  src/w.ts  2 findings: a, b');
    expect(text).toContain('warning  duplicate-fqn   shop.api  duplicate-fqn shop.api');
  });

  it('--all shows the info findings (grouped too) and no hidden line', () => {
    const lines = formatCheckText(raw, 'shop', { all: true }).split('\n');
    expect(lines).toContain('info     shared-auto     src/render/a.ts  2 findings: x, y');
    expect(lines).toContain('info     shared-auto     src/tags.ts#z  shared-auto src/tags.ts#z');
    expect(lines).toContain('info     planned-not-built shop.api.fn  planned-not-built shop.api.fn');
    expect(lines.some((l) => l.includes('hidden'))).toBe(false);
  });

  it('a long group lists 8 names then +N more; --all lists every name', () => {
    const many = Array.from({ length: 11 }, (_, i) => f('warning', 'unplanned-code', `src/big.ts#n${i}`));
    expect(formatCheckText(many, 'r')).toContain('src/big.ts  11 findings: n0, n1, n2, n3, n4, n5, n6, n7 (+3 more)');
    expect(formatCheckText(many, 'r', { all: true })).toContain('n7, n8, n9, n10');
  });

  it('no info: no hidden line; nothing at all: only the header', () => {
    expect(formatCheckText(raw.filter((x) => x.severity !== 'info'), 'shop')).not.toContain('hidden');
    expect(formatCheckText([], 'shop')).toBe('c4mp check · shop · 0 findings (0 critical, 0 warning, 0 info)');
    expect(hiddenInfoLine([])).toBeNull();
  });

  it('all + group:false is exactly formatFindings (the raw one-line-per-finding text)', () => {
    expect(formatCheckText(raw, 'shop', { all: true, group: false })).toBe(formatFindings(raw, 'shop'));
  });

  it('does not change the input', () => {
    const copy = JSON.stringify(raw);
    formatCheckText(raw, 'shop');
    expect(JSON.stringify(raw)).toBe(copy);
  });
});

// Recorded `check --format json` of C4PM itself (2026-11-03): 79 critical, 140 info (136 shared-auto in 14 files).
describe('C4PM own findings (recorded): text check before/after FIND-2', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const recorded: PlanFinding[] = require('./findings-data/c4pm-check.json');

  it('219 raw lines become the criticals grouped by file plus one hidden-info line', () => {
    const before = formatFindings(recorded, 'c4pm').split('\n');
    const after = formatCheckText(recorded, 'c4pm').split('\n');
    expect(before).toHaveLength(1 + 219);
    expect(after.filter((l) => l.startsWith('info'))).toEqual([]);
    expect(after[after.length - 1]).toBe('140 info hidden: shared-auto x136, planned-but-built x2, board-doc-missing x2 - use --all to show');
    expect(after.length).toBeLessThan(1 + 79 + 1);   // the 79 criticals share lines per file
    // --all: the 136 shared-auto findings take one line per file (14 files)
    const all = formatCheckText(recorded, 'c4pm', { all: true }).split('\n');
    expect(all.filter((l) => l.startsWith('info     shared-auto'))).toHaveLength(14);
  });
});
