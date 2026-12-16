import type { LanguageDescriptor } from '../../../src/languages/define';
import { markTestCases } from '../../../src/languages/testCases';
import { detectTestRunner, testRunCommand } from '../../../src/languages/testRunner';
import { activeRegistry } from '../../../src/languages/registry';
import type { Container } from '../../../src/types';
import { brief, JAVASHOP, loadJava, makeRepo, outlineOf, withTree } from './helpers';

// b596 (LG-6): what the Java pack reads, construct by construct: outline, imports, resolver, calls, test cases, runner and
// the rename rules. Each block names a "must match" and a "must not match" case, as the standing rules ask.

let java: LanguageDescriptor;
beforeAll(async () => { java = await loadJava(); });

describe('descriptor', () => {
  it('states the Java facts in one place', () => {
    expect(java.id).toBe('java');
    expect(java.extensions).toEqual(['.java']);
    expect(java.lineComment).toEqual(['//']);
    expect(java.testFiles).toEqual(['**/*Test.java', '**/*Tests.java', '**/*IT.java', '**/*TestCase.java']);
    expect(Object.keys(java.manifests!)).toEqual(['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts']);
    expect(java.ignoreDirs).toEqual(['target', 'build', 'out', '.gradle']);
    expect(java.outlineTypes).toBe(true);
    expect(java.testCaseNames).toBe('dotted');
    expect(java.pack).toBe('@c4mp/lang-java@0.1.0');
  });

  it('its smoke snippet parses without error and has the wanted nodes', () => {
    const s = java.smoke[0];
    withTree(java, s.snippet, 'Smoke.java', (tree) => {
      expect(tree.rootNode.hasError).toBe(false);
      for (const type of s.want) expect(tree.rootNode.descendantsOfType(type).length).toBeGreaterThan(0);
    });
  });

  it('rename rules: Java identifiers incl. Unicode, $ and _; keywords and literals; contextual keywords are names', () => {
    const id = java.identifier!;
    for (const ok of ['x', '_x', '$x', 'Ünï', 'π2', 'a$b', 'var', 'record', 'yield', 'sealed']) expect(id.rule.test(ok)).toBe(true);
    for (const bad of ['1x', 'a-b', 'a b', '', 'a.b']) expect(id.rule.test(bad)).toBe(false);
    for (const k of ['class', 'int', 'goto', 'const', '_', 'true', 'false', 'null']) expect(id.keywords).toContain(k);
    for (const k of ['var', 'record', 'yield', 'permits']) expect(id.keywords).not.toContain(k);
    expect(['main', 'toString', 'hashCode', 'equals', 'run', 'Main'].map((n) => id.implicit!.test(n))).toEqual([true, true, true, true, false, false]);
  });
});

describe('outline', () => {
  it('classes, interfaces, enums, records and annotation types; members as Type.name; nested types flat; constants as values', () => {
    const o = outlineOf(java, `package p;

/** doc */
@Deprecated
public abstract class A<T extends Comparable<T>> extends B implements Runnable {
    public static final int MAX = 5, MIN = 1;
    private int count;
    static final String NAME = "a";
    public A(int x) { this(x, 2); }
    A(int x, int y) { }
    @Override
    public void run() { }
    public <U> U map(java.util.function.Function<T, U> f, int... xs) throws Exception { return null; }
    abstract void todo();
    enum Kind { X, Y { void f() { } }; Kind() { } void f() { } }
    record Pt(int x, int y) { Pt { } static Pt of() { return null; } }
    @interface Ann { String value() default ""; }
    interface Shape { double area(); default int n() { return 1; } static void s() { } int K = 3; }
    class Inner { void g() { class Local { void h() { } } new Runnable() { public void run() { } }; Runnable r = () -> { }; } }
}
`);
    expect(brief(o)).toEqual([
      'class A 4-20', 'method A.A 9-9', 'method A.A#2 10-10', 'method A.run 11-12', 'method A.map 13-13', 'method A.todo 14-14',
      'type Kind 15-15', 'method Kind.Kind 15-15', 'method Kind.f 15-15', 'class Pt 16-16', 'method Pt.Pt 16-16', 'method Pt.of 16-16',
      'type Ann 17-17', 'type Shape 18-18', 'method Shape.area 18-18', 'method Shape.n 18-18', 'method Shape.s 18-18',
      'class Inner 19-19', 'method Inner.g 19-19',
    ]);
    // the range starts at the annotation (not at the Javadoc above); local and anonymous classes, lambdas and fields are no elements
    expect(o.values!.map((v) => `${v.name} ${v.startLine}`)).toEqual(['A.MAX 6', 'A.MIN 6', 'A.NAME 8', 'Kind.X 15', 'Kind.Y 15', 'Shape.K 18']);
    expect(o.parseError).toBe(false);
  });

  it('stubs: a lone throw of UnsupportedOperationException is throws; a TODO message or comment is todo; empty and real bodies are none', () => {
    const o = outlineOf(java, `package p;
class S {
    void a() { throw new UnsupportedOperationException(); }
    void b() { throw new UnsupportedOperationException("nope"); }
    void c() { throw new IllegalStateException("TODO later"); }
    void d() { throw new IllegalStateException("closed"); }
    void e() { }
    void f() { // TODO
    }
    void g() { throw new org.apache.commons.lang3.NotImplementedException("x"); }
    int h() { return 1; }
    void i() { throw new UnsupportedOperationException(); /* x */ }
    void j() { x(); throw new UnsupportedOperationException(); }
    abstract void k();
    S() { throw new UnsupportedOperationException("not implemented"); }
}
interface I { void m(); default void n() { throw new UnsupportedOperationException(); } }
`);
    expect(brief(o).filter((b) => /todo|throws/.test(b))).toEqual([
      'method S.a 3-3 throws', 'method S.b 4-4 throws', 'method S.c 5-5 todo', 'method S.f 8-9 todo', 'method S.g 10-10 throws',
      'method S.i 12-12 throws', 'method S.S 15-15 todo', 'method I.n 17-17 throws',
    ]);
    expect(brief(o)).toContain('method S.d 6-6');   // a lone IllegalStateException is real code
    expect(brief(o)).toContain('method S.e 7-7');   // an empty body is no stub
    expect(brief(o)).toContain('method S.j 13-13'); // two statements
  });

  it('overloads and a nested type of the same name in two outers get #2', () => {
    const o = outlineOf(java, 'class X { class B { void m() {} } void m() {} void m(int a) {} }\nclass Y { class B { void m() {} } }\n');
    expect(brief(o)).toEqual(['class B 1-1', 'method B.m 1-1', 'class X 1-1', 'method X.m 1-1', 'method X.m#2 1-1', 'class B#2 2-2', 'method B.m#2 2-2', 'class Y 2-2']);
  });

  it('a syntax error is reported and what parses is still listed; an empty file has no elements; CRLF lines count once', () => {
    const bad = outlineOf(java, 'class A { void ok() {} void ( { }\n');
    expect(bad.parseError).toBe(true);
    expect(brief(bad)).toContain('class A 1-1');
    expect(outlineOf(java, '').elements).toEqual([]);
    expect(outlineOf(java, 'class A {\r\n  void a() {\r\n  }\r\n}\r\n').elements.map((e) => `${e.name} ${e.startLine}-${e.endLine}`)).toEqual(['A 1-4', 'A.a 2-3']);
  });
});

describe('imports', () => {
  const importsOf = (code: string) => withTree(java, code, 'A.java', (tree) => java.imports(tree).map((i) => `${i.line} ${i.kind} ${i.spec}`));

  it('single-type, on-demand, static single and static on-demand: the spec is the name as written', () => {
    expect(importsOf(`package p;
import a.b.C;
import a.b.*;
import static a.b.C.m;
import static a.b.C.*;
import a.b.Outer.Inner;
class A { String s = "import x.Y;"; }
`)).toEqual(['2 import a.b.C', '3 import a.b.*', '4 import a.b.C.m', '5 import a.b.C.*', '6 import a.b.Outer.Inner']);
  });

  it('a file without imports and text that looks like one give none', () => {
    expect(importsOf('class A { /* import a.B; */ }\n')).toEqual([]);
  });
});

describe('resolver', () => {
  const resolverOf = (files: Record<string, string>) => {
    const repo = makeRepo(files);
    return { resolve: java.createResolver(repo.root, repo.files), repo };
  };
  const base: Record<string, string> = {
    'pom.xml': '<project><dependencies><dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId></dependency><dependency><artifactId>guava</artifactId><groupId>com.google.guava</groupId></dependency></dependencies></project>',
    'm1/pom.xml': '<project/>',
    'm1/src/main/java/a/b/C.java': 'package a.b;\npublic class C { public static class Inner {} }\nclass Second {}\n',
    'm1/src/main/java/a/b/D.java': 'package a.b;\nclass D {}\n',
    'm1/src/main/java/a/b/package-info.java': '/** x */\npackage a.b;\n',
    'm1/src/test/java/a/b/CTest.java': 'package a.b;\nclass CTest {}\n',
    'm1/src/main/java/a/e/E.java': 'package a.e;\npublic enum E { X }\n',
    'm1/src/main/java/a/e/R.java': 'package a.e;\n// package x.y;\npublic record R(int x) {}\n',
    'm2/pom.xml': '<project/>',
    'm2/src/main/java/a/b/C.java': 'package a.b;\npublic class C {}\n',
    'plain/org/x/P.java': 'package org.x;\npublic class P {}\n',
    'plain/Default.java': 'public class Default {}\n',
  };

  it('a type is the file that declares it in that package; a nested type or a static member ends at the file of its outer type', () => {
    const { resolve, repo } = resolverOf(base);
    try {
      expect(resolve('m1/src/main/java/a/e/E.java', 'a.b.C')).toEqual({ status: 'internal', target: 'm1/src/main/java/a/b/C.java' });   // own module first
      expect(resolve('m2/src/main/java/a/b/C.java', 'a.b.C')).toEqual({ status: 'internal', target: 'm2/src/main/java/a/b/C.java' });
      expect(resolve('plain/org/x/P.java', 'a.b.C')).toMatchObject({ status: 'internal', targets: ['m1/src/main/java/a/b/C.java', 'm2/src/main/java/a/b/C.java'] });
      expect(resolve('plain/org/x/P.java', 'a.b.C.Inner')).toMatchObject({ status: 'internal', target: 'm1/src/main/java/a/b/C.java' });
      expect(resolve('plain/org/x/P.java', 'a.b.Second')).toEqual({ status: 'internal', target: 'm1/src/main/java/a/b/C.java' });   // a second top-level type of a file
      expect(resolve('plain/org/x/P.java', 'a.e.R.x')).toEqual({ status: 'internal', target: 'm1/src/main/java/a/e/R.java' });      // a comment `package` is no package
      expect(resolve('plain/Default.java', 'org.x.P')).toEqual({ status: 'internal', target: 'plain/org/x/P.java' });                 // no manifest: package declarations only
    } finally { repo.cleanup(); }
  });

  it('on-demand: every file of the package (multi-target), a static on-demand import ends at its class; main never sees test', () => {
    const { resolve, repo } = resolverOf(base);
    try {
      expect(resolve('m1/src/main/java/a/e/E.java', 'a.b.*')).toEqual({ status: 'internal', target: 'm1/src/main/java/a/b/C.java', targets: ['m1/src/main/java/a/b/C.java', 'm1/src/main/java/a/b/D.java', 'm1/src/main/java/a/b/package-info.java'] });
      expect(resolve('m1/src/test/java/a/b/CTest.java', 'a.b.*')).toMatchObject({ targets: expect.arrayContaining(['m1/src/main/java/a/b/D.java']) });
      expect(resolve('m1/src/main/java/a/e/E.java', 'a.b.C.*')).toEqual({ status: 'internal', target: 'm1/src/main/java/a/b/C.java' });
      expect(resolve('m1/src/main/java/a/e/E.java', 'a.b.CTest')).toMatchObject({ status: 'unresolved' });   // a test class is not visible from main
      expect(resolve('m1/src/test/java/a/b/CTest.java', 'a.b.CTest')).toEqual({ status: 'internal', target: 'm1/src/test/java/a/b/CTest.java' });
    } finally { repo.cleanup(); }
  });

  it('the JDK is external (pkg = the package); a dependency names its group:artifact; an unknown library is a guess; a missing type of our own package is unresolved', () => {
    const { resolve, repo } = resolverOf(base);
    const from = 'm1/src/main/java/a/e/E.java';
    try {
      expect(resolve(from, 'java.util.List')).toEqual({ status: 'external', pkg: 'java.util' });
      expect(resolve(from, 'java.util.Map.Entry')).toEqual({ status: 'external', pkg: 'java.util' });
      expect(resolve(from, 'javax.swing.*')).toEqual({ status: 'external', pkg: 'javax.swing' });
      expect(resolve(from, 'org.w3c.dom.Node')).toEqual({ status: 'external', pkg: 'org.w3c.dom' });
      expect(resolve(from, 'static java.lang.Math.max'.replace('static ', ''))).toEqual({ status: 'external', pkg: 'java.lang' });
      expect(resolve(from, 'org.slf4j.Logger')).toEqual({ status: 'external', pkg: 'org.slf4j:slf4j-api' });
      expect(resolve(from, 'com.google.guava.Foo')).toEqual({ status: 'external', pkg: 'com.google.guava:guava' });
      expect(resolve(from, 'com.example.lib.deep.Thing')).toEqual({ status: 'external', pkg: 'com.example.lib' });   // not in any build file: a guess
      expect(resolve(from, 'a.b.Missing')).toMatchObject({ status: 'unresolved', reason: expect.stringContaining('no scanned file declares') });
      expect(resolve(from, 'a.b.sub.Missing')).toMatchObject({ status: 'unresolved' });                               // below a package of the repo
    } finally { repo.cleanup(); }
  });

  it('wild: asks which wildcard package declares the type; java.lang-like unknowns are external only when every wildcard is outside the scan', () => {
    const { resolve, repo } = resolverOf(base);
    const from = 'm1/src/main/java/a/e/E.java';
    try {
      expect(resolve(from, 'wild:C@a.b.*,java.util.*')).toMatchObject({ status: 'internal', target: 'm1/src/main/java/a/b/C.java' });
      expect(resolve(from, 'wild:List@java.util.*')).toEqual({ status: 'external', pkg: 'java.util' });
      expect(resolve(from, 'wild:Nope@a.b.*,java.util.*')).toMatchObject({ status: 'unresolved' });
      expect(resolve(from, 'wild:R@java.util.*')).toMatchObject({ status: 'unresolved' });   // a type of our own package: no import names it
    } finally { repo.cleanup(); }
  });
});

describe('calls', () => {
  const callsOf = (code: string, file = 'A.java') => withTree(java, code, file, (tree) => {
    const outline = java.outline(tree, file, code);
    const fc = java.calls!(tree, outline);
    return { fc, calls: fc.calls.map((c) => `${c.caller}: ${c.callee}`) };
  });

  it('methods, this/super, statics, typed variables and fields, creations, casts, imports and java.lang', () => {
    const { fc, calls } = callsOf(`package p;

import static q.Util.helper;
import static r.Tools.*;
import q.Foo;
import q.Outer;
import w.*;
import java.util.List;

public class A extends Base {
    private final List<String> items = new java.util.ArrayList<>();
    private Foo field;
    A(int x) { this(x, 1); }
    A(int x, int y) { super(x); }
    void a(Foo f, Bar b, int n) {
        local();
        local(1);
        this.local();
        super.up();
        inherited();
        helper(1);
        tool();
        Foo.make();
        f.go();
        field.go();
        this.field.go();
        items.add("x");
        Bar.make();
        b.run();
        var v = new Foo();
        v.go();
        new Foo(1).go();
        ((Foo) f).go();
        "s".trim();
        Outer.Inner.deep();
        Outer.Inner oi = null;
        oi.go();
        java.util.Collections.sort(items);
        System.out.println(n);
        Math.max(1, 2);
        a.b().c();
        fn(x -> x.go());
        Runnable r = () -> local();
        new Thread() { public void run() { local(); inherited(); } }.start();
        int[] arr = new int[1];
        arr.clone();
        Foo g = f; g = null;
    }
    void local() { }
    void local(int x) { }
    static class Base2 { void up() { } }
}
class Base { void up() { } void inherited() { } }
`);
    expect(calls).toEqual([
      '<module>: ArrayList.ArrayList',
      'A.A: A.A#2',
      'A.A#2: Base.Base',
      'A.a: A.local',
      'A.a: A.local#2',
      'A.a: A.local',
      'A.a: Base.up',
      'A.a: Base.inherited',
      'A.a: helper',
      'A.a: tool',
      'A.a: Foo.make',
      'A.a: Foo.go',
      'A.a: Foo.go',
      'A.a: Foo.go',
      'A.a: List.add',
      'A.a: Bar.make',
      'A.a: Bar.run',
      'A.a: Foo.Foo',
      'A.a: Foo.go',
      'A.a: Foo.go',
      'A.a: Foo.Foo',
      'A.a: Foo.go',
      'A.a: String.trim',
      'A.a: Inner.deep',
      'A.a: Inner.go',
      'A.a: Collections.sort',
      'A.a: System.out.println',
      'A.a: Math.max',
      'A.a: null',
      'A.a: a.b',
      'A.a: fn',
      'A.a: x.go',
      'A.a: A.local',
      'A.a: Thread.start',
      'A.a: Thread.Thread',
      'A.a: A.local',
      'A.a: Base.inherited',
      'A.a: null',
    ]);
    const b = Object.fromEntries(fc.bindings.map((x) => [x.local, `${x.imported}@${x.spec}${x.byResolver ? ' (resolver)' : ''}${x.external ? ' (external)' : ''}`]));
    expect(b).toMatchObject({
      Foo: 'Foo@q.Foo', helper: 'Util.helper@q.Util.helper', tool: 'Tools.tool@r.Tools.*', Inner: 'Inner@q.Outer',
      Bar: 'Bar@wild:Bar@w.* (resolver)', Collections: 'Collections@java.util.Collections (resolver)',
      System: 'System@<builtin> (external)', Math: 'Math@<builtin> (external)',
    });
    expect(fc.instances).toEqual([]);   // receivers are typed in the callee itself
  });

  it('a type parameter, an array, a primitive and an untyped lambda parameter are no receiver types; a call on a call result has no name', () => {
    const { calls } = callsOf(`package p;
class A<T> {
  void m(T t, int[] xs, int n) { t.go(); xs.clone(); n.go(); f(y -> y.go()); g().h(); new B().c().d(); }
  void f(Object o) { } Object g() { return null; }
}
`);
    expect(calls).toEqual(['A.m: null', 'A.m: null', 'A.m: null', 'A.m: A.f', 'A.m: y.go', 'A.m: null', 'A.m: A.g', 'A.m: null', 'A.m: B.c', 'A.m: B.B']);
  });

  it('a field initializer is called from the module; a method reference is a use of the type, not a call', () => {
    const { calls, fc } = callsOf(`package p;
import q.Foo;
class A { int x = Foo.make(); Runnable r = Foo::run; }
`);
    expect(calls).toEqual(['<module>: Foo.make']);
    expect(fc.uses!.map((u) => `${u.line}:${u.name}`)).toEqual(['3:Foo']);
  });
});

describe('test cases and runner', () => {
  it('JUnit 4/5 and TestNG marks make test cases; helpers, class annotations and commented marks do not', () => {
    const code = `package p;
class T {
  @Test void a() {}
  @org.junit.Test public void b() {}
  @Test(expected = X.class) public void c() {}
  @ParameterizedTest @ValueSource(ints = 1) void d(int i) {}
  @RepeatedTest(2) void e() {}
  @TestFactory Stream<DynamicTest> f() { return null; }
  @TestTemplate void g() {}
  @Test @DisplayName("x") void h() {}

  // @Test
  void i() {}
  @TestInstance(PER_CLASS) void j() {}
  @BeforeEach void k() {}
  void test() {}
  @Test
  @Disabled
  void l() {}
  @Nested class N {
    @Test void m() {}
  }
}
`;
    const o = outlineOf(java, code, 'TTest.java');
    expect(markTestCases(o, code, java.testCases!)).toBe(10);
    expect(o.elements.filter((e) => e.kind === 'test').map((e) => e.name)).toEqual(['T.a', 'T.b', 'T.c', 'T.d', 'T.e', 'T.f', 'T.g', 'T.h', 'T.l', 'N.m']);
  });

  it('the runner: the wrapper first, then Gradle, then Maven; one test is run by Class.method (Gradle) or Class#method (Maven)', () => {
    const container = (p: string): Container => ({ id: p, name: p, path: p, tech: 'Java', manifest: 'pom.xml' });
    const cases: [Record<string, string>, string | null][] = [
      [{ 'gradlew': '', 'build.gradle': '', 'pom.xml': '' }, 'gradlew'], [{ 'build.gradle.kts': '' }, 'gradle'], [{ 'settings.gradle': '' }, 'gradle'],
      [{ 'mvnw': '', 'pom.xml': '' }, 'mvnw'], [{ 'pom.xml': '' }, 'maven'], [{ 'README.md': '' }, null],
    ];
    for (const [files, id] of cases) {
      const repo = makeRepo(files);
      try { expect(detectTestRunner(repo.root, container('.'), 'java').id).toBe(id); } finally { repo.cleanup(); }
    }
    const mvn = makeRepo({ 'pom.xml': '' });
    const gradle = makeRepo({ 'build.gradle': '' });
    try {
      const m = detectTestRunner(mvn.root, container('.'), 'java');
      expect(testRunCommand(m, 'src/test/java/a/FooTest.java', 'FooTest.bar#2')!.command).toBe(`mvn test -Dtest="$(printf '%s' "FooTest.bar" | sed 's/\\./#/')"`);
      const g = detectTestRunner(gradle.root, container('.'), 'java');
      expect(testRunCommand(g, 'src/test/java/a/FooTest.java', 'Inner.bar')).toEqual({ command: 'gradle test --tests "*Inner.bar"', cwd: '.' });
      expect(detectTestRunner(mvn.root, container('.'), 'java', 'mvn -Dtest={name} test').id).toBe('config');
    } finally { mvn.cleanup(); gradle.cleanup(); }
  });

  it('the registry knows the Java test-file globs and the manifests', () => {
    const reg = activeRegistry();
    expect(reg.manifests.java.files?.['pom.xml']).toBe('Java (Maven)');
    expect(reg.ids).toContain('java');
  });
});

describe('the fixture', () => {
  it('javashop is the multi-module project the golden reads', () => {
    expect(require('fs').readFileSync(`${JAVASHOP}/pom.xml`, 'utf8')).toContain('<module>core</module>');
  });
});
