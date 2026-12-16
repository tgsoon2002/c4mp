import { judge, scopeIndex } from '../src/callGraph/callResolve';
import type { CodeElement, FileCalls, PackageScope } from '../src/types';

// b1130 (LG-2c): the judge's package-scope rule, on hand-made data (the languages' own tests are in packs/go and packs/java).

const el = (name: string, kind = 'function'): CodeElement => ({ name, kind, startLine: 1, endLine: 2 } as CodeElement);
const files: Record<string, CodeElement[]> = {
  'p/a.go': [el('A'), el('T.Run', 'method')],
  'p/b.go': [el('helper'), el('T.Other', 'method'), el('Cls', 'class')],
  'p/c.go': [el('dup')],
  'p/d.go': [el('dup')],
  'p/b_test.go': [el('fix')],
  'q/z.go': [el('far')],
};
const elements = new Map<string, CodeElement>();
for (const [f, els] of Object.entries(files)) for (const e of els) elements.set(`${f}#${e.name}`, e);
const scopes: Record<string, PackageScope> = {
  'p/a.go': { key: 'p\0p' }, 'p/b.go': { key: 'p\0p' }, 'p/c.go': { key: 'p\0p' }, 'p/d.go': { key: 'p\0p' },
  'p/b_test.go': { key: 'p\0p', hidden: true }, 'q/z.go': { key: 'q\0q' },
};
const index = scopeIndex(scopes, Object.entries(files).map(([file, elements]) => ({ file, elements })));
const fc = (file: string, callees: (string | null)[], extra: Partial<FileCalls> = {}): FileCalls =>
  ({ file, bindings: [], instances: [], calls: callees.map((callee, i) => ({ caller: 'T.Run', line: i + 1, callee })), ...extra });
const verdicts = (f: FileCalls, scope = index) => judge(f, elements, scope).map((s) => s.verdict.kind === 'edge' ? `${s.verdict.file}#${s.verdict.name}` : s.verdict.kind);

describe('judge with a package scope', () => {
  it('a bare name, `this.m` and a typed variable are looked up in the other files of the scope', () => {
    const f = fc('p/a.go', ['helper', 'this.Other', 'x.Other', 'far', 'dup', 'Cls'], { instances: [{ name: 'x', className: 'T' }] });
    expect(verdicts(f)).toEqual(['p/b.go#helper', 'p/b.go#T.Other', 'p/b.go#T.Other', 'unresolved', 'unresolved', 'unresolved']);
  });

  it('a hidden (test) file is offered to hidden files only', () => {
    expect(verdicts(fc('p/a.go', ['fix']))).toEqual(['unresolved']);
    expect(verdicts(fc('p/b_test.go', ['fix', 'helper']))).toEqual(['p/b_test.go#fix', 'p/b.go#helper']);
  });

  it('what the file or its bindings resolve is not overridden', () => {
    const own = fc('p/b.go', ['helper']);
    expect(verdicts(own)).toEqual(['p/b.go#helper']);
    const bound = fc('p/a.go', ['helper'], { bindings: [{ local: 'helper', imported: 'helper', spec: 'ext', external: true }] });
    expect(verdicts(bound)).toEqual(['external']);
    const builtin = fc('p/a.go', ['helper'], { bindings: [{ local: 'helper', imported: 'helper', spec: '<builtin>', external: true }] });
    expect(verdicts(builtin)).toEqual(['p/b.go#helper']);
  });

  it('`types` limits what a file offers to the members of the listed top-level types', () => {
    const typed = scopeIndex({ ...scopes, 'p/b.go': { key: 'p\0p', types: ['T'] } }, Object.entries(files).map(([file, elements]) => ({ file, elements })));
    expect(verdicts(fc('p/a.go', ['helper', 'this.Other']), typed)).toEqual(['unresolved', 'p/b.go#T.Other']);
  });

  it('without a scope index the judge answers as before (no scopes: no index, same verdicts)', () => {
    expect(scopeIndex(undefined, [])).toBeNull();
    expect(scopeIndex({}, [])).toBeNull();
    const f = fc('p/a.go', ['helper', 'this.Other', 'A']);
    expect(judge(f, elements, null)).toEqual(judge(f, elements));
    expect(verdicts(f, null as never)).toEqual(['unresolved', 'unresolved', 'p/a.go#A']);
  });
});
