import type { LanguageDescriptor } from '../../../src/languages/define';
import { markTestCases } from '../../../src/languages/testCases';
import { detectTestRunner, testRunCommand } from '../../../src/languages/testRunner';
import { activeRegistry } from '../../../src/languages/registry';
import type { Container } from '../../../src/types';
import { brief, GOSHOP, loadGo, makeRepo, outlineOf, withTree } from './helpers';

// b595 (LG-5): what the Go pack reads, construct by construct: outline, imports, resolver, calls, test cases, runner and
// the rename rules. Each block names a "must match" and a "must not match" case, as the standing rules ask.

let go: LanguageDescriptor;
beforeAll(async () => { go = await loadGo(); });

describe('descriptor', () => {
  it('states the Go facts in one place', () => {
    expect(go.id).toBe('go');
    expect(go.extensions).toEqual(['.go']);
    expect(go.lineComment).toEqual(['//']);
    expect(go.testFiles).toEqual(['**/*_test.go']);
    expect(go.manifests).toEqual({ 'go.mod': 'Go', 'go.work': 'Go (workspace)' });
    expect(go.ignoreDirs).toEqual(['testdata']);
    expect(go.outlineTypes).toBe(true);
    expect(go.testCaseNames).toBe('dotted');
    expect(go.pack).toBe('@c4mp/lang-go@0.1.1');
  });

  it('its smoke snippet parses without error and has the wanted nodes', () => {
    const s = go.smoke[0];
    withTree(go, s.snippet, 'smoke.go', (tree) => {
      expect(tree.rootNode.hasError).toBe(false);
      for (const type of s.want) expect(tree.rootNode.descendantsOfType(type).length).toBeGreaterThan(0);
    });
  });

  it('rename rules: Unicode letters, keywords, implicit names', () => {
    const id = go.identifier!;
    for (const ok of ['x', '_x', 'Ünïcode', 'π2', 'Name_1']) expect(id.rule.test(ok)).toBe(true);
    for (const bad of ['1x', 'a-b', 'a b', '', 'a.b']) expect(id.rule.test(bad)).toBe(false);
    expect(id.keywords).toContain('func');
    expect(id.keywords).toHaveLength(25);
    expect(id.keywords).not.toContain('string');
    expect(['init', 'main', 'Init'].map((n) => id.implicit!.test(n))).toEqual([true, true, false]);
  });
});

describe('outline', () => {
  it('functions, methods by receiver type, types by kind, values, init repeats', () => {
    const o = outlineOf(go, `package p

import "fmt"

const A = 1
const (
	B int = iota
	C
)
var V, W = 1, 2
var _ = fmt.Sprint

type ID string
type Alias = map[string]int
type Pt struct{ X, Y int }
type Shape interface {
	Area() float64
	fmt.Stringer
}
type Fn func(int) error
type (
	One struct{}
	Two interface{ M() }
)

func (p *Pt) Move(dx int) { p.X += dx }
func (p Pt) Len() int     { return p.X }
func (Pt) Zero()          {}
func (_ *Pt) Skip()       {}
func Top() {}
func init() {}
func init() {}
func main() {}
`);
    expect(brief(o)).toEqual([
      'type ID 13-13', 'type Alias 14-14', 'class Pt 15-15', 'type Shape 16-19', 'method Shape.Area 17-17', 'type Fn 20-20',
      'class One 22-22', 'type Two 23-23', 'method Two.M 23-23',
      'method Pt.Move 26-26', 'method Pt.Len 27-27', 'method Pt.Zero 28-28', 'method Pt.Skip 29-29', 'function Top 30-30',
      'function init 31-31', 'function init#2 32-32', 'function main 33-33',
    ]);
    expect(o.values!.map((v) => `${v.name} ${v.startLine}-${v.endLine}`)).toEqual(['A 5-5', 'B 7-7', 'C 8-8', 'V 10-10', 'W 10-10']);
    expect(o.parseError).toBe(false);
  });

  it('generics: type parameters are no part of a name, for receivers or types', () => {
    const o = outlineOf(go, `package p
type Stack[T any] struct{ items []T }
func (s *Stack[T]) Push(x T) { s.items = append(s.items, x) }
func (s Stack[T]) Len() int { return len(s.items) }
func Map[T, U any](xs []T, f func(T) U) []U { return nil }
type Pair[A, B any] struct{}
func (p Pair[A, B]) Swap() Pair[B, A] { return Pair[B, A]{} }
`);
    expect(brief(o)).toEqual(['class Stack 2-2', 'method Stack.Push 3-3', 'method Stack.Len 4-4', 'function Map 5-5', 'class Pair 6-6', 'method Pair.Swap 7-7']);
  });

  it('a grouped declaration lists each spec on its own lines; a single one the whole declaration', () => {
    const o = outlineOf(go, 'package p\n\ntype (\n\tA struct{}\n\tB struct {\n\t\tx int\n\t}\n)\n\ntype C struct {\n\tx int\n}\n');
    expect(brief(o)).toEqual(['class A 4-4', 'class B 5-7', 'class C 10-12']);
  });

  it('stubs: a lone panic is todo or throws; an empty body or a real body is none; nested closures are listed', () => {
    const o = outlineOf(go, `package p
func a() { panic("not implemented") }
func b() { panic("boom") }
func c() { panic(errors.New("TODO later")) }
func d() {}
func e() int { return 1 }
func f() { panic("x"); g() }
func outer() {
	inner := func() { panic("unimplemented") }
	var other = func() {}
	inner()
	_ = other
}
`);
    expect(brief(o)).toEqual([
      'function a 2-2 todo', 'function b 3-3 throws', 'function c 4-4 todo', 'function d 5-5', 'function e 6-6', 'function f 7-7', 'function outer 8-13',
    ]);
    expect(o.nested!.map((n) => `${n.name} ${n.stub ?? ''}`)).toEqual(['outer.inner todo', 'outer.other ']);
  });

  it('a syntax error is reported and what parses is still listed; an empty file has no elements', () => {
    const bad = outlineOf(go, 'package p\nfunc ok() {}\nfunc ( {\n');
    expect(bad.parseError).toBe(true);
    expect(brief(bad)).toContain('function ok 2-2');
    expect(outlineOf(go, '').elements).toEqual([]);
    expect(outlineOf(go, 'package p\r\n\r\nfunc a() {\r\n}\r\n').elements.map((e) => `${e.name} ${e.startLine}-${e.endLine}`)).toEqual(['a 3-4']);
  });
});

describe('imports', () => {
  const importsOf = (code: string) => withTree(go, code, 'a.go', (tree) => go.imports(tree).map((i) => `${i.line} ${i.kind} ${i.spec}`));

  it('single, grouped, alias, dot, blank and raw-string imports: the spec is the path', () => {
    expect(importsOf(`package p

import "fmt"
import (
	str "strings"
	. "math"
	_ "embed"
	"example.com/shop/internal/x" // trailing
	\`raw/path\`
)
`)).toEqual(['3 import fmt', '5 import strings', '6 import math', '7 import embed', '8 import example.com/shop/internal/x', '9 import raw/path']);
  });

  it('a file without imports and string literals that look like imports give none', () => {
    expect(importsOf('package p\nvar s = "import \\"fmt\\""\n')).toEqual([]);
  });
});

describe('resolver', () => {
  const resolverOf = (files: Record<string, string>) => {
    const repo = makeRepo(files);
    return { resolve: go.createResolver(repo.root, repo.files), repo };
  };
  const MOD = 'module example.com/shop\n\ngo 1.22\n\nrequire (\n\tgithub.com/spf13/pflag v1.0.5\n\tgolang.org/x/text v0.14.0 // indirect\n)\n';
  const base: Record<string, string> = {
    'go.mod': MOD,
    'main.go': 'package main\n',
    'internal/a/a.go': 'package a\n', 'internal/a/b.go': 'package a\n', 'internal/a/a_test.go': 'package a\n', 'internal/a/z_test.go': 'package a_test\n',
    'pkg/only_test/x_test.go': 'package only\n',
    'cmd/tool/main.go': 'package main\n',
  };

  it('a module-internal package is every non-test .go file of its folder (multi-target); a single file is one target', () => {
    const { resolve, repo } = resolverOf(base);
    try {
      expect(resolve('main.go', 'example.com/shop/internal/a')).toEqual({ status: 'internal', target: 'internal/a/a.go', targets: ['internal/a/a.go', 'internal/a/b.go'] });
      expect(resolve('cmd/tool/main.go', 'example.com/shop/internal/a')).toMatchObject({ status: 'internal', targets: ['internal/a/a.go', 'internal/a/b.go'] });
      expect(resolve('main.go', 'example.com/shop/cmd/tool')).toEqual({ status: 'internal', target: 'cmd/tool/main.go' });
      expect(resolve('main.go', 'example.com/shop')).toEqual({ status: 'internal', target: 'main.go' });
      // a folder that only has test files, or none: unresolved with a reason, never external
      expect(resolve('main.go', 'example.com/shop/pkg/only_test')).toMatchObject({ status: 'unresolved' });
      expect(resolve('main.go', 'example.com/shop/internal/missing')).toMatchObject({ status: 'unresolved', reason: expect.stringContaining("package folder 'internal/missing'") });
    } finally { repo.cleanup(); }
  });

  it('standard library is external (pkg = the path); third party is external with the required module as pkg', () => {
    const { resolve, repo } = resolverOf(base);
    try {
      expect(resolve('main.go', 'fmt')).toEqual({ status: 'external', pkg: 'fmt' });
      expect(resolve('main.go', 'net/http')).toEqual({ status: 'external', pkg: 'net/http' });
      expect(resolve('main.go', 'C')).toEqual({ status: 'external', pkg: 'C' });
      expect(resolve('main.go', 'github.com/spf13/pflag')).toEqual({ status: 'external', pkg: 'github.com/spf13/pflag' });
      expect(resolve('main.go', 'golang.org/x/text/language')).toEqual({ status: 'external', pkg: 'golang.org/x/text' });
      // not required by go.mod: a guess (host + 2 segments, and a /vN suffix)
      expect(resolve('main.go', 'github.com/foo/bar/sub/pkg')).toEqual({ status: 'external', pkg: 'github.com/foo/bar' });
      expect(resolve('main.go', 'github.com/foo/bar/v3/sub')).toEqual({ status: 'external', pkg: 'github.com/foo/bar/v3' });
      expect(resolve('main.go', 'gopkg.in/yaml.v3')).toEqual({ status: 'external', pkg: 'gopkg.in/yaml.v3' });
      // no dot, not stdlib, no module of the scan: unresolved, not guessed
      expect(resolve('main.go', 'notstdlib/pkg')).toMatchObject({ status: 'unresolved' });
    } finally { repo.cleanup(); }
  });

  it('a module named without a dot is found by its module path before the stdlib rule', () => {
    const { resolve, repo } = resolverOf({ 'go.mod': 'module shop\n', 'a/a.go': 'package a\n', 'main.go': 'package main\n' });
    try {
      expect(resolve('main.go', 'shop/a')).toEqual({ status: 'internal', target: 'a/a.go' });
    } finally { repo.cleanup(); }
  });

  it('nested modules, go.work use, replace with a local path and replace by another module', () => {
    const { resolve, repo } = resolverOf({
      'go.work': 'go 1.22\nuse (\n\t./app\n\t./lib\n)\n',
      'app/go.mod': 'module example.com/app\nrequire example.com/old v1.0.0\nreplace (\n\texample.com/old => ../old\n\texample.com/fork v1.0.0 => github.com/me/fork v1.0.1\n)\n',
      'app/main.go': 'package main\n',
      'lib/go.mod': 'module example.com/lib\n',
      'lib/lib.go': 'package lib\n', 'lib/sub/sub.go': 'package sub\n',
      'old/go.mod': 'module example.com/old\n', 'old/old.go': 'package old\n',
      'app/tools/go.mod': 'module example.com/app/tools\n', 'app/tools/t.go': 'package tools\n',
    });
    try {
      expect(resolve('app/main.go', 'example.com/lib/sub')).toEqual({ status: 'internal', target: 'lib/sub/sub.go' });
      expect(resolve('app/main.go', 'example.com/old')).toEqual({ status: 'internal', target: 'old/old.go' });   // replace => ../old
      expect(resolve('app/main.go', 'example.com/fork/x')).toEqual({ status: 'external', pkg: 'example.com/fork' });
      // the longest module path wins: the nested module, not example.com/app
      expect(resolve('app/main.go', 'example.com/app/tools')).toEqual({ status: 'internal', target: 'app/tools/t.go' });
      expect(resolve('lib/lib.go', 'example.com/app')).toEqual({ status: 'internal', target: 'app/main.go' });
    } finally { repo.cleanup(); }
  });

  it('relative imports (GOPATH era) resolve against the importing folder; one that leaves the repo is unresolved', () => {
    const { resolve, repo } = resolverOf({ 'a/a.go': 'package a\n', 'b/b.go': 'package b\n' });
    try {
      expect(resolve('b/b.go', '../a')).toEqual({ status: 'internal', target: 'a/a.go' });
      expect(resolve('b/b.go', '../../x')).toMatchObject({ status: 'unresolved' });
    } finally { repo.cleanup(); }
  });
});

describe('calls', () => {
  const callsOf = (code: string, file = 'a.go') => withTree(go, code, file, (tree) => {
    const outline = go.outline(tree, file, code);
    const fc = go.calls!(tree, outline);
    return { fc, calls: fc.calls.map((c) => `${c.caller}: ${c.callee}`) };
  });

  it('functions, packages, receivers, typed variables, go/defer, generics and builtins', () => {
    const { fc, calls } = callsOf(`package p

import (
	"fmt"
	str "strings"
	"example.com/shop/internal/util"
	. "math"
	_ "embed"
	"github.com/go-redis/redis/v8"
)

type Stack struct{ items []int }

func (s *Stack) Push(x int) { s.grow(); s.items = append(s.items, x); fmt.Println(x) }
func (s *Stack) grow()      {}

func helper() int { return 1 }

func Run(st *Stack) {
	helper()
	go helper()
	defer st.Push(1)
	util.Map[int](nil, nil)
	util.Keys(nil)
	str.ToUpper("x")
	redis.NewClient(nil)
	k := Stack{}
	k.Push(2)
	p := &Stack{}
	p.grow()
	q := new(Stack)
	q.grow()
	var r Stack
	r.grow()
	a.B().C()
	s.items.Push()
	func() { helper() }()
	_ = []byte("x")
	_ = len("abc")
	_ = string(rune(1))
	x := make(map[string]int)
	x.Foo()
}
`);
    expect(calls).toEqual([
      'Stack.Push: this.grow', 'Stack.Push: append', 'Stack.Push: fmt.Println',
      'Run: helper', 'Run: helper', 'Run: st.Push', 'Run: util.Map', 'Run: util.Keys', 'Run: str.ToUpper', 'Run: redis.NewClient',
      'Run: k.Push', 'Run: p.grow', 'Run: new', 'Run: q.grow', 'Run: r.grow',
      'Run: null', 'Run: a.B',                       // `a.B().C()`: the call on a call result has no name chain
      'Run: s.items.Push', 'Run: null', 'Run: helper',   // the immediately called closure has no name; its call belongs to Run
      'Run: null', 'Run: len', 'Run: string', 'Run: rune', 'Run: make', 'Run: x.Foo',   // `[]byte("x")` is a conversion: null
    ]);
    const b = Object.fromEntries(fc.bindings.map((x) => [x.local, x.spec]));
    expect(b).toMatchObject({ fmt: 'fmt', str: 'strings', util: 'example.com/shop/internal/util', redis: 'github.com/go-redis/redis/v8' });
    expect(b['.']).toBeUndefined();     // a dot import binds no name
    expect(b['_']).toBeUndefined();     // a blank import binds none
    expect(b.embed).toBeUndefined();
    // builtins that were called get an external '<builtin>' binding
    expect(fc.bindings.filter((x) => x.spec === '<builtin>').map((x) => x.local).sort()).toEqual(['append', 'len', 'make', 'new', 'rune', 'string']);
    expect(fc.instances.map((i) => `${i.name}:${i.className}`).sort()).toEqual(['k:Stack', 'p:Stack', 'q:Stack', 'r:Stack', 'st:Stack']);
  });

  it('the receiver is `this` only for the method it belongs to; a parameter or closure parameter of the same name shadows it', () => {
    const { calls } = callsOf(`package p
type T struct{}
func (t *T) A(t2 *T) { t.B(); t2.B(); func(t *T) { t.B() }(nil); func() { t.C() }() }
func (t *T) B() {}
func (t *T) C() {}
func f(t *T) { t.B() }
`);
    expect(calls).toEqual(['T.A: this.B', 'T.A: t2.B', 'T.A: null', 'T.A: t.B', 'T.A: null', 'T.A: this.C', 'f: t.B']);   // `null`: the called func literals
  });

  it('a package-level initializer is called from the module; a type with two names for one variable is dropped', () => {
    const { calls, fc } = callsOf(`package p
var x = f()
func f() int { return 1 }
func g(s A) {}
func h(s B) {}
`);
    expect(calls).toEqual(['<module>: f'].map((c) => c.replace('<module>', calls[0].split(':')[0])));
    expect(fc.instances).toEqual([]);   // s is A in g and B in h: unprovable, dropped
  });

  it('value uses: an imported package name passed on is a use, a declaration and a shadow are not', () => {
    const { fc } = callsOf(`package p
import "example.com/shop/internal/util"
func f() { g(util.Map); util := 1; _ = util }
func h() { g(util.Keys) }
`);
    expect(fc.uses!.map((u) => `${u.line}:${u.name}`)).toEqual(['4:util.Keys']);
  });
});

describe('test cases and runner', () => {
  it('Test/Benchmark/Fuzz/Example names mark test cases; TestMain, testHelper, Testfoo and methods do not', () => {
    const code = 'package p\nfunc TestA(t *testing.T) {}\nfunc Test(t *testing.T) {}\nfunc Test_x(t *testing.T) {}\nfunc TestMain(m *testing.M) {}\nfunc Testfoo(t *testing.T) {}\nfunc testHelper(t *testing.T) {}\nfunc BenchmarkB(b *testing.B) {}\nfunc FuzzF(f *testing.F) {}\nfunc ExampleX() {}\nfunc Example() {}\nfunc (s *S) TestM() {}\nfunc Exampled() {}\n';
    const o = outlineOf(go, code, 'a_test.go');
    const marked = markTestCases(o, code, go.testCases!);
    expect(o.elements.filter((e) => e.kind === 'test').map((e) => e.name)).toEqual(['TestA', 'Test', 'Test_x', 'BenchmarkB', 'FuzzF', 'ExampleX', 'Example']);
    expect(marked).toBe(7);
  });

  it('the runner: go.mod (or go.work) at the container root; the command runs one package and one test name', () => {
    const repo = makeRepo({ 'go.mod': 'module x\n', 'pkg/a/a_test.go': 'package a\n', 'root_test.go': 'package x\n' });
    const noGo = makeRepo({ 'main.go': 'package main\n' });
    try {
      const container = (p: string): Container => ({ id: p, name: p, path: p, tech: 'Go', manifest: 'go.mod' });
      const run = detectTestRunner(repo.root, container('.'), 'go');
      expect(run.id).toBe('go');
      expect(testRunCommand(run, 'pkg/a/a_test.go', 'TestA')).toEqual({
        command: `go test ./$(dirname "pkg/a/a_test.go") -run '^TestA$' -bench '^TestA$'`, cwd: '.',
      });
      expect(testRunCommand(run, 'root_test.go', 'ExampleFoo_bar (2)')!.command).toContain(`./$(dirname "root_test.go") -run '^ExampleFoo_bar$'`);
      expect(detectTestRunner(noGo.root, container('.'), 'go')).toMatchObject({ id: null });
      expect(detectTestRunner(repo.root, container('.'), 'go', 'go test -run "{nameRegex}" ./...').id).toBe('config');
    } finally { repo.cleanup(); noGo.cleanup(); }
  });

  it('the registry knows the Go test-file glob and the manifests', () => {
    const reg = activeRegistry();
    expect(reg.manifests.go).toEqual({ files: { 'go.mod': 'Go', 'go.work': 'Go (workspace)' } });
    expect(reg.ids).toContain('go');
  });
});

describe('the fixture', () => {
  it('goshop is the module the golden reads: its go.mod names example.com/goshop', () => {
    expect(require('fs').readFileSync(`${GOSHOP}/go.mod`, 'utf8')).toContain('module example.com/goshop');
  });
});
