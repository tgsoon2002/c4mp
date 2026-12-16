import * as fs from 'fs';
import * as path from 'path';
import { runSnapshot } from '../src/pipeline';
import { loadConfig } from '../src/config';
import { configOptsFor, pickScanConfig } from '../src/outputs';
import { callIndex } from '../src/callGraph/callResolve';
import type { CallSite } from '../src/callGraph/callResolve';
import { cppHandler } from '../src/languages/cpp';
import { extractCppCalls } from '../src/languages/cpp/calls';
import { parseSymbolSpec, fnSpecBare, fnSpecQualified, typeSpec } from '../src/languages/cpp/symbols';
import { attachTests } from '../src/c4/testAttach';
import { releaseTree } from '../src/languages/treesitter';
import type { FileCalls, Snapshot } from '../src/types';

// b594 (LG-4, C++): C++ calls through the kit's calls collector; the judge (callResolve.ts) is unchanged.

const FIXTURE = path.join(__dirname, 'fixtures', 'cppcalls');

let snapshot: Snapshot;
let sites: CallSite[];
beforeAll(() => {
  const config = loadConfig(FIXTURE, { languages: ['cpp'] }, configOptsFor(FIXTURE));
  snapshot = runSnapshot({ repo: FIXTURE, write: false, quiet: true, config: pickScanConfig(config), collectCalls: true });
  sites = callIndex(snapshot).sites;
});

const verdictText = (s: CallSite): string => (s.verdict.kind === 'edge' ? `edge ${s.verdict.file}#${s.verdict.name}` : s.verdict.kind);
const fileCalls = (file: string): FileCalls => snapshot.calls!.find((c) => c.file === file)!;
const siteOf = (file: string, caller: string, callee: string | null, nth = 0): CallSite =>
  sites.filter((s) => s.file === file && s.caller === caller && s.callee === callee)[nth];

const MAIN = 'src/main.cpp';
const LEDGER = 'src/ledger.cpp';
const LEDGER_H = 'include/shop/ledger.h';
const MONEY = 'src/money.cpp';
const MONEY_H = 'include/shop/money.h';
const UTIL = 'src/util.cpp';
const UTIL_H = 'include/shop/util.h';

describe('C++ calls: the verdict table (judge unchanged)', () => {
  it.each([
    // free functions
    ['ns::f(): declared in a header, defined in the .cpp of the same stem', MAIN, 'main2', 'util::clamp', `edge ${UTIL}#clamp`],
    ['ns::f() of an overload set: the first element of the name', MAIN, 'main2', 'util::format', `edge ${UTIL}#format`],
    ['ns::f<int>(): a template-id reads the primary template', MAIN, 'main2', 'util::maxOf', `edge ${UTIL_H}#maxOf`],
    ['ns::f(): declared in a header, defined in a file of another stem', MAIN, 'main2', 'util::declaredOnly', 'unresolved'],
    ['a::b::f(): an inline function of a header, two namespaces deep', MAIN, 'main2', 'util::detail::hidden', `edge ${UTIL_H}#hidden`],
    ['f(): bare, of the namespace the call sits in (a .cpp definition)', MAIN, 'main2', 'twiceGlobal', `edge ${UTIL}#twiceGlobal`],
    ['::ns::f()', MAIN, 'main2', '::shop::twiceGlobal', `edge ${UTIL}#twiceGlobal`],
    ['f(): a function of the file', MAIN, 'main2', 'helper', `edge ${MAIN}#helper`],
    ['f(): a function declared nowhere', MAIN, 'main2', 'missing', 'unresolved'],
    ['f(): a name that is a local (function pointer parameter) has no callee', MAIN, 'main2', null, 'unresolved'],
    ['std::f()', MAIN, 'main2', 'std::sort', 'external'],
    ['lib::f() of a namespace no file of the repo opens', MAIN, 'main2', 'absl::StrCat', 'external'],
    ['a C library function', MAIN, 'main2', 'abs', 'external'],
    ['a C library function in a method', MONEY, 'Money.plus', 'printf', 'external'],
    ['using ns::f; f()', MAIN, 'main', 'shop::util::clamp', `edge ${UTIL}#clamp`],
    ['using namespace ns; f(): an inline function of the header', MAIN, 'main', 'twice', `edge ${UTIL_H}#twice`],
    ['f() in a namespace: a .cpp-defined function of the same unit', UTIL, 'format', 'clamp', `edge ${UTIL}#clamp`],
    ['f(): a static function of the file', LEDGER, 'Ledger.post', 'bump', `edge ${LEDGER}#bump`],
    ['a call inside a macro argument is a call', LEDGER, 'Ledger.post', 'util::clamp', `edge ${UTIL}#clamp`],
    ['a call inside a lambda belongs to the enclosing function', MAIN, 'main2', 'util::twice', `edge ${UTIL_H}#twice`],
    ['std::to_string()', UTIL, 'format#2', 'std::to_string', 'external'],
    // members
    ['x.m() of a local `T x(..)`', LEDGER, 'Ledger.total', 'acc.plus', `edge ${MONEY}#Money.plus`],
    ['p->m() of `T* p`', LEDGER, 'Ledger.total', 'p.cents', `edge ${MONEY}#Money.cents`],
    ['p->m() of `auto* p = new T(..)`', LEDGER, 'Ledger.total', 'q.cents', `edge ${MONEY}#Money.cents`],
    ['x.m() of `auto x = f()`: unprovable', LEDGER, 'Ledger.total', null, 'unresolved'],
    ['this->m() of a method the class declares (header, defined inline there)', LEDGER, 'Ledger.total', 'Ledger.peek', `edge ${LEDGER_H}#Ledger.peek`],
    ['m() of a member of the enclosing class (declared in the header, defined in the .cpp)', LEDGER_H, 'Ledger.flush', 'Ledger.resetCount', `edge ${LEDGER}#Ledger.resetCount`],
    ['m() of a member, inline in the class', MONEY_H, 'Money.isZero', 'Money.cents', `edge ${MONEY}#Money.cents`],
    ['m() of a member, in an out-of-line method whose class is in a header', MONEY, 'Money.plus', 'Money.cents', `edge ${MONEY}#Money.cents`],
    ['x.m() of a parameter `const T&`', MONEY, 'Money.plus', 'other.cents', `edge ${MONEY}#Money.cents`],
    ['T::m(): a static member', LEDGER, 'Ledger.total', 'Money.zero', `edge ${MONEY}#Money.zero`],
    ['::ns::T::m() through a namespace-qualified type', MAIN, 'main', 'shop::Money.zero', `edge ${MONEY}#Money.zero`],
    ['x.m() of a member declared in the same file (`T* last_`, `T sum_`)', LEDGER_H, 'Ledger.peek', 'last_.cents', `edge ${MONEY}#Money.cents`],
    ['p->m() through a base type: the declared (static) target, not the overrider', MAIN, 'main2', 'base.speak', `edge ${MONEY_H}#Auditable.speak`],
    ['m() of an inherited member: unresolved', LEDGER, 'Ledger.speak', 'Ledger.audit', 'unresolved'],
    ['Base::m()', LEDGER, 'Ledger.speak', 'Auditable.speak', `edge ${MONEY_H}#Auditable.speak`],
    ['a free function of the header called from a method of a class declared in a header: not found as a member', LEDGER, 'Ledger.resetCount', 'Ledger.stamp', 'unresolved'],
    ['x.m() of a member of an unseen class: untyped', LEDGER, 'Ledger.post', null, 'unresolved'],
    // constructors and destructors
    ['T x(..): the constructor', MAIN, 'main2', 'Money.Money', `edge ${MONEY}#Money.Money`],
    ['T x{..}', LEDGER, 'Ledger.total', 'Money.Money', `edge ${MONEY}#Money.Money`],
    ['new T(..)', LEDGER, 'Ledger.total', 'Money.Money', `edge ${MONEY}#Money.Money`],
    ['T(..) in an out-of-line method of another class', LEDGER, 'Ledger.total', 'Money.Money', `edge ${MONEY}#Money.Money`],
    ['std::vector<int> v(3): a constructor of a library type', MAIN, 'main2', 'std::vector.vector', 'external'],
    ['delete p: no destructor is defined, so no element', LEDGER, 'Ledger.total', 'Money.~Money', 'unresolved'],
  ])('%s', (_label, file, caller, callee, verdict) => {
    const s = siteOf(file, caller, callee);
    expect(s).toBeDefined();
    expect(verdictText(s)).toBe(verdict);
  });

  it('operators, function pointers, lambdas and call results have no callee', () => {
    const nulls = sites.filter((s) => s.file === MAIN && s.caller === 'main2' && s.callee === null);
    expect(nulls.map((s) => s.line)).toEqual([17, 17, 24, 26, 27]);   // v.begin(), v.end(): `v` is declared with two types; fp(2); lam(1); ledger.total().cents()
    expect(nulls.every((s) => s.verdict.kind === 'unresolved')).toBe(true);
  });

  it('LOG(..), static_cast<>(..) and sizeof are no calls; `Money sum = m + m` has none', () => {
    expect(sites.filter((s) => /LOG|static_cast|sizeof/.test(s.callee ?? '')).length).toBe(0);
    expect(sites.filter((s) => s.file === LEDGER && s.caller === 'Ledger.post').map((s) => s.line)).toEqual([11, 12, 13, 14, 15]);
  });
});

describe('C++ calls: positions, bindings, instances', () => {
  const lineOf = (file: string, text: string): number => fs.readFileSync(path.join(FIXTURE, file), 'utf8').split('\n').findIndex((l) => l.includes(text)) + 1;

  it('at is the line and column of the called name; of a constructor, the type name', () => {
    expect(siteOf(MAIN, 'main2', 'util::clamp')!.at).toEqual({ line: lineOf(MAIN, 'util::clamp(5'), column: 19 });
    expect(siteOf(LEDGER, 'Ledger.total', 'p.cents')!.at).toEqual({ line: lineOf(LEDGER, 'p->cents'), column: 17 });
    expect(siteOf(MAIN, 'main2', 'Money.Money')!.at).toEqual({ line: lineOf(MAIN, 'ledger.post(Money(3))'), column: 17 });
  });

  it('bindings: functions and types are asked from the resolver (byResolver), with their namespaces as written', () => {
    const b = fileCalls(MAIN).bindings.map((x) => `${x.local}=${x.imported}@${x.spec}>${x.target ?? (x.external ? 'ext' : '-')}${x.byResolver ? ' byResolver' : ''}`);
    expect(b).toEqual(expect.arrayContaining([
      `util::clamp=clamp@fn clamp @ util>${UTIL} byResolver`,
      `util::declaredOnly=declaredOnly@fn declaredOnly @ util>- byResolver`,
      'std::sort=sort@fn sort @ std>ext byResolver',
      `::shop::twiceGlobal=twiceGlobal@fn twiceGlobal @ shop>${UTIL} byResolver`,
      `Money=Money@type Money @ >${MONEY_H} byResolver`,
      'std::vector=vector@type vector @ std>ext byResolver',
    ]));
    expect(b.find((x) => x.startsWith('twiceGlobal='))).toMatch(/^twiceGlobal=twiceGlobal@fn twiceGlobal \? shop \| shop::util>/);
  });

  it('a type declared in several files of the unit gives the judge each of them (header and the .cpp of its members)', () => {
    const money = fileCalls(LEDGER).bindings.find((x) => x.local === 'Money')!;
    expect(money.targets).toEqual([MONEY_H, MONEY]);
  });

  it('instances: only the receivers the calls use; a name that is untyped or two types anywhere is left out', () => {
    const names = fileCalls(LEDGER).instances.map((i) => `${i.name}:${i.className}`);
    expect(names).toEqual(expect.arrayContaining(['acc:Money', 'p:Money', 'q:Money']));
    expect(fileCalls(MAIN).instances.map((i) => i.name)).not.toContain('v');
    expect(fileCalls(MAIN).instances.map((i) => i.name)).toContain('ledger');
  });
});

describe('C++ calls: rules construct by construct', () => {
  const calls = (code: string, file = 'w.cpp'): string[] => {
    const tree = cppHandler.parse(code, file);
    return extractCppCalls(tree, cppHandler.outline(tree, file, code)).calls.map((c) => `${c.caller}:${c.line}:${c.callee}`);
  };
  const result = (code: string, file = 'w.cpp'): FileCalls => {
    const tree = cppHandler.parse(code, file);
    return extractCppCalls(tree, cppHandler.outline(tree, file, code));
  };

  it('forms of the callee: bare, qualified, global, template-id, member, this, static', () => {
    const code = 'void g() {}\nstruct A { void m(); static void s(); void n() { m(); this->m(); A::s(); } };\nvoid f(A a, A* p) {\n  g(); ns::h(); ::k(); t<int>(1); a.m(); p->m(); A::s(); a.tm<int>(); ns::T<int>::z();\n}\n';
    expect(calls(code)).toEqual([
      'A.n:2:A.m', 'A.n:2:A.m', 'A.n:2:A.s',
      'f:4:g', 'f:4:ns::h', 'f:4:::k', 'f:4:t', 'f:4:a.m', 'f:4:p.m', 'f:4:A.s', 'f:4:a.tm', 'f:4:ns::T.z',
    ]);
  });

  it('a dot on a pointer, an arrow on a value and a call of a member that is a field have no callee', () => {
    expect(calls('struct A { void m(); };\nvoid f(A a, A* p) { a->m(); p.m(); }\n')).toEqual(['f:2:null', 'f:2:null']);
    expect(calls('struct A { void (*cb)(int); void run() { cb(1); } };\n')).toEqual(['A.run:1:null']);
  });

  it('a name two declarations type differently is untyped; a template parameter and an alias are no class', () => {
    expect(calls('struct A { void m(); };\nstruct B { void m(); };\nvoid f(A x) { x.m(); }\nvoid g(B x) { x.m(); }\n')).toEqual(['f:3:null', 'g:4:null']);
    expect(calls('template <typename T> void f(T x) { x.m(); }\nusing V = Foo;\nvoid g(V v) { v.m(); }\n')).toEqual(['f:1:null', 'g:3:null']);
    expect(calls('template <typename T> struct S { T v; void f() { v.m(); } };\n')).toEqual(['S.f:1:null']);
  });

  it('a name a function declares anywhere in it is a local through the whole function; a macro name is no call', () => {
    expect(calls('int g(int);\nint f(int (*g)(int)) { return g(1); }\nvoid h() { CHECK(g(1)); int g = 0; g(2); }\n')).toEqual(['f:2:null', 'h:3:null', 'h:3:null']);
  });

  it('a namespace alias is expanded: the alias of a namespace the repo does not open is external, the specs say where', () => {
    const r = result('namespace fs = std::filesystem;\nvoid f() { fs::exists("a"); }\n');
    expect(r.calls.map((c) => c.callee)).toEqual(['std::filesystem::exists']);
    expect(r.bindings.map((b) => b.spec)).toEqual(['fn exists @ std::filesystem']);
  });

  it('smart pointers and `auto` of a call are untyped; `auto p = &x` and `static_cast<T*>` are typed', () => {
    const code = 'struct A { void m(); };\nvoid f(A x, std::unique_ptr<A> u) {\n  u->m(); auto y = make(); y.m(); auto p = &x; p->m(); auto* q = static_cast<A*>(nullptr); q->m();\n}\n';
    expect(calls(code)).toEqual(['f:3:null', 'f:3:make', 'f:3:null', 'f:3:p.m', 'f:3:q.m']);
  });

  it('a call written with a destructor, an operator or a conversion name has no callee', () => {
    expect(calls('struct A { ~A(); };\nvoid f(A* p) { p->~A(); ::operator delete(p); }\n')).toEqual(['f:2:null', 'f:2:null']);
  });

  it('the symbol specs round-trip', () => {
    expect(parseSymbolSpec(fnSpecQualified('f', ['a', 'b']))).toEqual({ kind: 'fn', name: 'f', qual: ['a', 'b'], ctx: [], usings: [] });
    expect(parseSymbolSpec(fnSpecQualified('f', 'global'))).toEqual({ kind: 'fn', name: 'f', qual: [''], ctx: [], usings: [] });
    expect(parseSymbolSpec(fnSpecBare('f', ['a'], [['x', 'y']]))).toEqual({ kind: 'fn', name: 'f', qual: null, ctx: ['a'], usings: [['x', 'y']] });
    expect(parseSymbolSpec(typeSpec('T', []))).toEqual({ kind: 'type', name: 'T', qual: null });
    expect(parseSymbolSpec(typeSpec('T', ['a']))).toEqual({ kind: 'type', name: 'T', qual: ['a'] });
    expect(parseSymbolSpec('<vector>')).toBeNull();
  });
});

describe('C++ calls: the test attachment goes by the calls ladder', () => {
  it('cppshop: a TEST body that calls a method of a typed local attaches by its calls', () => {
    const shop = path.join(__dirname, 'fixtures', 'cppshop');
    const config = loadConfig(shop, { languages: ['cpp'] }, configOptsFor(shop));
    const snap = runSnapshot({ repo: shop, write: false, quiet: true, config: pickScanConfig(config), collectCalls: 'tests' });
    const ix = attachTests({ snapshot: snap, plan: null, ownership: null, tests: config.tests });
    const got = [...ix.attachments.values()].map((a) => [a.testId, a.level, a.target, a.via, a.step]);
    expect(got).toContainEqual(['test/order_test.cpp#TEST(OrderTest, IsFree)', 'component', '_root/_root', 'calls', 'body']);
    expect(got.find((g) => g[0] === 'test/order_test.cpp#TEST_F(OrderFixture, Total)')![3]).toBe('calls');
  });
});

describe('b1207: the resolver reads what each file defines from the scan (resolverFacts), not from a second parse', () => {
  const files = ['include/shop/ledger.h', 'include/shop/money.h', 'include/shop/util.h', 'src/elsewhere.cpp', 'src/ledger.cpp', 'src/main.cpp', 'src/money.cpp', 'src/util.cpp'];
  const facts = new Map<string, unknown>();
  beforeAll(() => {
    for (const f of files) {
      const code = fs.readFileSync(path.join(FIXTURE, f), 'utf8');
      const tree = cppHandler.parse(code, f);
      try { facts.set(f, cppHandler.resolverFacts!(tree, cppHandler.outline(tree, f, code))); } finally { releaseTree(tree); }
    }
  });

  it('every spec of every file gets the same answer with the facts as with the resolver\'s own parse', () => {
    const own = cppHandler.createResolver(FIXTURE, files);
    let asked = 0;
    const withFacts = cppHandler.createResolver(FIXTURE, files, (f) => { asked++; return facts.get(f); });
    const specs = files.flatMap((f) => fileCalls(f).bindings.map((b) => [f, b.spec] as const));
    expect(specs.length).toBeGreaterThan(20);
    for (const [f, spec] of specs) expect([f, spec, withFacts(f, spec)]).toEqual([f, spec, own(f, spec)]);
    expect(asked).toBeGreaterThan(0);
  });

  it('a scan from the parse cache parses nothing: not in the scan, not in the resolver; the snapshot is the same', () => {
    const config = loadConfig(FIXTURE, { languages: ['cpp'] }, configOptsFor(FIXTURE));
    const scan = () => runSnapshot({ repo: FIXTURE, write: false, quiet: true, config: pickScanConfig(config), collectCalls: true });
    scan();   // fills the in-process parse cache (the cppshop scan above swept it)
    const spy = jest.spyOn(cppHandler, 'parse');
    const again = scan();
    const parses = spy.mock.calls.length;
    spy.mockRestore();
    expect(parses).toBe(0);   // before b1207 the resolver parsed each file of a unit again
    expect(JSON.stringify(again.calls)).toBe(JSON.stringify(snapshot.calls));
    expect(callIndex(again).sites.map(verdictText)).toEqual(sites.map(verdictText));
  });
});
