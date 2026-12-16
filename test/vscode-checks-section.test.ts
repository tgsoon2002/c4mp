// Phase 17 E10 S3: Plan checks section (fileLabel, renderChecks fed by a real ProblemsStore). No `vscode` import.
import { createProblemsStore } from '../editors/vscode/src/problemsStore';
import type { DiagnosticItem } from '../editors/vscode/src/problemsStore';
import { CHECKS_HINT, fileLabel } from '../editors/vscode/src/side/checksSection';
import { renderChecks } from '../editors/vscode/src/side/sideHtml';

const d = (severity: 1 | 2 | 3, message: string, line = 0): DiagnosticItem => ({ line, character: 2, endLine: line, endCharacter: 8, severity, code: 'rule', message, id: `${severity}${line}` });

describe('fileLabel', () => {
  test('last segment, 1-based line, decoded', () => {
    expect(fileLabel('file:///r/src/a%20b.ts', 11)).toBe('a b.ts:12');
    expect(fileLabel('file:///r/x.c4', 0)).toBe('x.c4:1');
  });
  test('a bad escape keeps the raw segment', () => {
    expect(fileLabel('file:///r/%E0%A4%A.ts', 0)).toBe('%E0%A4%A.ts:1');
  });
});

describe('renderChecks', () => {
  const store = createProblemsStore();
  store.set('file:///r/a.ts', [d(1, 'No owner <x>', 4), d(3, 'Info one')]);
  store.set('file:///r/b.ts', [d(2, 'Layer break')]);
  const all = store.all('info');

  test('counts always cover every severity; the list follows the level', () => {
    const h = renderChecks(all, 'warning');
    expect(h).toContain('Critical 1');
    expect(h).toContain('Warning 1');
    expect(h).toContain('Info 1');
    expect(h).toContain('Layer break');
    expect(h).not.toContain('Info one');
    expect(h).toContain('No owner &lt;x&gt;');
    expect(h).not.toContain('<x>');
  });
  test('level critical shows only critical; the pressed button is the level', () => {
    const h = renderChecks(all, 'critical');
    expect(h).not.toContain('Layer break');
    expect(h).toMatch(/aria-pressed="true">Critical 1/);
  });
  test('hint line exactly', () => {
    expect(CHECKS_HINT).toBe('Plan vs code: code with no owner, plan items with no code, layer breaks. Not tests.');
    expect(renderChecks(all, 'info')).toContain(CHECKS_HINT);
  });
  test('row carries uri and 0-based range for the click', () => {
    const h = renderChecks(all, 'critical');
    expect(h).toContain('data-c4mp="problem"');
    expect(h).toContain('&quot;line&quot;:4');
    expect(h).toContain('a.ts:5');
  });
  test('empty', () => {
    expect(renderChecks([], 'warning')).toContain('No findings at this level.');
  });
});
