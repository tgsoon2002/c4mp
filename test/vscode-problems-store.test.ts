// Phase 17 E11 S1: the findings store (no VS Code).
import { createProblemsStore, isKnownProblemUri } from '../editors/vscode/src/problemsStore';
import type { DiagnosticItem } from '../editors/vscode/src/problemsStore';

const it1 = (severity: 1 | 2 | 3, line: number, id = 'x'): DiagnosticItem => ({ line, character: 0, endLine: line, endCharacter: 1, severity, code: 'r', message: 'm', id });

describe('createProblemsStore', () => {
  it('sorts by severity, then file, then line; filters by level', () => {
    const s = createProblemsStore();
    s.set('file:///b', [it1(3, 1), it1(2, 9), it1(2, 2)]);
    s.set('file:///a', [it1(2, 5), it1(1, 7)]);
    expect(s.all('info').map((p) => [p.severity, p.uri.slice(-1), p.line])).toEqual([
      [1, 'a', 7],
      [2, 'a', 5],
      [2, 'b', 2],
      [2, 'b', 9],
      [3, 'b', 1],
    ]);
    expect(s.all('warning')).toHaveLength(4);
    expect(s.all('critical')).toHaveLength(1);
  });
  it('counts every severity whatever the level', () => {
    const s = createProblemsStore();
    s.set('file:///a', [it1(1, 1), it1(2, 1), it1(3, 1), it1(3, 2)]);
    expect(s.counts()).toEqual({ critical: 1, warning: 1, info: 2 });
  });
  it('set replaces per uri; an empty list removes the uri; clear empties; each fires onDidChange', () => {
    const s = createProblemsStore();
    let fired = 0;
    const h = s.onDidChange(() => fired++);
    s.set('file:///a', [it1(2, 1), it1(2, 2)]);
    s.set('file:///a', [it1(2, 3)]);
    expect(s.itemsOf('file:///a').map((i) => i.line)).toEqual([3]);
    s.set('file:///b', [it1(1, 1)]);
    s.set('file:///a', []);
    expect(s.uris()).toEqual(['file:///b']);
    s.clear();
    expect(s.all('info')).toEqual([]);
    expect(fired).toBe(5);
    h.dispose();
    s.set('file:///c', [it1(1, 1)]);
    expect(fired).toBe(5);
  });
});

describe('isKnownProblemUri', () => {
  it('accepts only a URI the store holds', () => {
    const s = createProblemsStore();
    s.set('file:///a.ts', [it1(1, 1)]);
    expect(isKnownProblemUri(s, 'file:///a.ts')).toBe(true);
    expect(isKnownProblemUri(s, 'file:///etc/passwd')).toBe(false);
    expect(isKnownProblemUri(s, 'command:workbench.action.reloadWindow')).toBe(false);
    expect(isKnownProblemUri(s, 5)).toBe(false);
    s.set('file:///a.ts', []);
    expect(isKnownProblemUri(s, 'file:///a.ts')).toBe(false);
  });
});
