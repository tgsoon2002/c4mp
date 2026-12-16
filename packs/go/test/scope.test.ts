import { runSnapshot } from '../../../src/pipeline';
import { callIndex } from '../../../src/callGraph/callResolve';
import { loadGo, makeRepo } from './helpers';

// b1130 (LG-2c): the Go package scope (descriptor field `packageScope`): files of one folder and package clause see each
// other's functions and methods without an import. Each rule has a "must resolve" and a "must stay unresolved" case.

beforeAll(async () => { await loadGo(); });

/** `file: caller -> callee` verdicts of a scan of `files` (edges as `file#name`). */
function verdicts(files: Record<string, string>): Record<string, string> {
  const repo = makeRepo({ 'go.mod': 'module example.com/m\n\ngo 1.22\n', ...files });
  try {
    const snap = runSnapshot({ repo: repo.root, write: false, quiet: true, collectCalls: true, config: { languages: ['go'], ignore: ['.none'] } });
    const out: Record<string, string> = {};
    for (const s of callIndex(snap).sites) out[`${s.file}: ${s.caller} -> ${s.callee}`] = s.verdict.kind === 'edge' ? `${s.verdict.file}#${s.verdict.name}` : s.verdict.kind;
    return out;
  } finally { repo.cleanup(); }
}

describe('go package scope', () => {
  it('a function, a method of a type declared elsewhere, and a typed variable reach the other files of the package', () => {
    const v = verdicts({
      'p/a.go': 'package p\n\ntype T struct{}\n\nfunc (t *T) Run() { t.helper(); util() }\n\nfunc Main() { x := T{}; x.helper(); top() }\n',
      'p/b.go': 'package p\n\nfunc (t *T) helper() {}\n\nfunc util() {}\n\nfunc top() {}\n',
    });
    expect(v['p/a.go: T.Run -> this.helper']).toBe('p/b.go#T.helper');
    expect(v['p/a.go: T.Run -> util']).toBe('p/b.go#util');
    expect(v['p/a.go: Main -> x.helper']).toBe('p/b.go#T.helper');
    expect(v['p/a.go: Main -> top']).toBe('p/b.go#top');
  });

  it('another folder, another package clause, a method name no file declares: unresolved', () => {
    const v = verdicts({
      'p/a.go': 'package p\n\nfunc A() { other(); missing() }\n',
      'q/b.go': 'package q\n\nfunc other() {}\n',
      'p/c.go': 'package p_other\n\nfunc missing() {}\n',
    });
    expect(v['p/a.go: A -> other']).toBe('unresolved');
    expect(v['p/a.go: A -> missing']).toBe('unresolved');
  });

  it('a name two files declare (build variants) is ambiguous: unresolved', () => {
    const v = verdicts({
      'p/a.go': 'package p\n\nfunc A() { plat() }\n',
      'p/x_linux.go': 'package p\n\nfunc plat() {}\n',
      'p/x_windows.go': 'package p\n\nfunc plat() {}\n',
    });
    expect(v['p/a.go: A -> plat']).toBe('unresolved');
  });

  it('a _test.go file sees the package, the package never sees the _test.go file, a _test package has its own scope', () => {
    const v = verdicts({
      'p/a.go': 'package p\n\nfunc A() { onlyInTest(); lib() }\n\nfunc lib() {}\n',
      'p/a_test.go': 'package p\n\nfunc TestA() { lib(); onlyInTest(); ext() }\n\nfunc onlyInTest() {}\n',
      'p/ext_test.go': 'package p_test\n\nfunc ext() {}\n\nfunc TestE() { lib(); ext() }\n',
    });
    expect(v['p/a.go: A -> onlyInTest']).toBe('unresolved');
    expect(v['p/a.go: A -> lib']).toBe('p/a.go#lib');
    expect(v['p/a_test.go: TestA -> lib']).toBe('p/a.go#lib');
    expect(v['p/a_test.go: TestA -> onlyInTest']).toBe('p/a_test.go#onlyInTest');
    expect(v['p/a_test.go: TestA -> ext']).toBe('unresolved');          // `package p_test` is another scope
    expect(v['p/ext_test.go: TestE -> lib']).toBe('unresolved');
    expect(v['p/ext_test.go: TestE -> ext']).toBe('p/ext_test.go#ext');
  });

  it('a local variable or parameter named like a package function is the local: unresolved, never an edge', () => {
    const v = verdicts({
      'p/a.go': 'package p\n\nfunc A(run func()) { run(); fn := func() {}; fn() }\n\nfunc B() { fn := fn(); _ = fn }\n',
      'p/b.go': 'package p\n\nfunc run() {}\n\nfunc fn() int { return 1 }\n',
    });
    expect(v['p/a.go: A -> run']).toBeUndefined();     // the callee is dropped (null) where a parameter shadows it
    expect(v['p/a.go: A -> fn']).toBeUndefined();
    expect(v['p/a.go: B -> fn']).toBe('p/b.go#fn');     // `fn := fn()`: the right-hand side is the package function
  });

  it('a package function named like a builtin wins over the builtin; an import binding wins over the package', () => {
    const v = verdicts({
      'p/a.go': 'package p\n\nimport "strings"\n\nfunc A() { max(1, 2); strings.ToUpper("x") }\n',
      'p/b.go': 'package p\n\nfunc max(a, b int) int { return a }\n\nfunc strings() {}\n',
    });
    expect(v['p/a.go: A -> max']).toBe('p/b.go#max');
    expect(v['p/a.go: A -> strings.ToUpper']).toBe('external');
  });

  it('snapshot.scopes is set with the calls only (a scan without calls carries none)', () => {
    const repo = makeRepo({ 'go.mod': 'module example.com/m\n', 'a.go': 'package p\n\nfunc A() {}\n' });
    try {
      const snap = runSnapshot({ repo: repo.root, write: false, quiet: true, collectCalls: true, config: { languages: ['go'], ignore: ['.none'] } });
      expect(Object.keys(snap.scopes ?? {})).toEqual(['a.go']);
      const noCalls = runSnapshot({ repo: repo.root, write: false, quiet: true, config: { languages: ['go'], ignore: ['.none'] } });
      expect(noCalls.scopes).toBeUndefined();
    } finally { repo.cleanup(); }
  });
});
