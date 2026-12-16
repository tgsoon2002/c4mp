import * as fs from 'fs';
import * as path from 'path';
import { runSnapshot } from '../src/pipeline';
import { loadConfig } from '../src/config';
import { configOptsFor, pickScanConfig } from '../src/outputs';
import { callIndex } from '../src/callGraph/callResolve';
import type { CallSite } from '../src/callGraph/callResolve';
import { phpHandler } from '../src/languages/php';
import { extractPhpCalls } from '../src/languages/php/calls';
import { attachTests } from '../src/c4/testAttach';
import type { FileCalls, Snapshot } from '../src/types';

// b594 (LG-4, PHP): PHP calls through the kit's calls collector; the judge (callResolve.ts) is unchanged.

const FIXTURE = path.join(__dirname, 'fixtures', 'phpcalls');

let snapshot: Snapshot;
let sites: CallSite[];
beforeAll(() => {
  const config = loadConfig(FIXTURE, { languages: ['php'] }, configOptsFor(FIXTURE));
  snapshot = runSnapshot({ repo: FIXTURE, write: false, quiet: true, config: pickScanConfig(config), collectCalls: true });
  sites = callIndex(snapshot).sites;
});

const verdictText = (s: CallSite): string => (s.verdict.kind === 'edge' ? `edge ${s.verdict.file}#${s.verdict.name}` : s.verdict.kind);
const fileCalls = (file: string): FileCalls => snapshot.calls!.find((c) => c.file === file)!;
const siteOf = (file: string, caller: string, callee: string | null, nth = 0): CallSite =>
  sites.filter((s) => s.file === file && s.caller === caller && s.callee === callee)[nth];

const B = 'src/Services/Billing.php';
const O = 'src/Models/Order.php';

describe('PHP calls: the verdict table (judge unchanged)', () => {
  it.each([
    ['$x->m() after $x = new T', B, 'Billing.charge', '$a.total', `edge ${O}#Order.total`],
    ['$x->m() of a typed parameter', B, 'Billing.charge', '$x.total', `edge ${O}#Order.total`],
    ['$x->m() of a name a foreach also binds: untyped', B, 'Billing.charge', '$item.total', 'unresolved'],
    ['$x->m() after $x = $this->declared()  (return type)', B, 'Billing.charge', '$d.total', `edge ${O}#Order.total`],
    ['$x->m() after $x = f() of another file: unprovable', B, 'Billing.charge', '$b.pay', 'unresolved'],
    ['$x->m() after $x = T::m() of another file: unprovable', B, 'Billing.charge', '$c.total', 'unresolved'],
    ['$x->m() of an untyped parameter', B, 'Billing.charge', '$loose.pay', 'unresolved'],
    ['$x->m() of a union type', B, 'Billing.charge', '$either.rate', 'unresolved'],
    ['$x->m() of a parameter typed by a use-d class', B, 'Billing.charge', '$o.pay', `edge ${O}#Order.pay`],
    ['$o() of an instance of a class with __invoke', B, 'Billing.charge', '$o.__invoke', `edge ${O}#Order.__invoke`],
    ['$this->prop->m() of a typed property (?T)', B, 'Billing.charge', '$this->current.total', `edge ${O}#Order.total`],
    ['$this->prop->m() of a property typed by the constructor promotion or declaration', B, 'Billing.charge', '$this->tax.rate', 'edge src/Services/Tax.php#Tax.rate'],
    ['$this->prop->m() of an untyped property', B, 'Billing.charge', '$this->untyped.go', 'unresolved'],
    ['$this->logger->m() of an external type', B, 'Billing.__construct', '$this->logger.info', 'unresolved'],
    ['$this->m()', B, 'Billing.charge', 'this.helper', 'edge src/Services/Billing.php#Billing.helper'],
    ['self::m() of a method the class inherits: not declared in the class', B, 'Billing.charge', 'this.boot', 'unresolved'],
    ['static::m() of a method the class declares', B, 'Billing.charge', 'this.stat', 'edge src/Services/Billing.php#Billing.stat'],
    ['$this->m() of an inherited method', B, 'Billing.charge', 'this.hello', 'unresolved'],
    ['parent::m()', B, 'Billing.charge', 'Base.boot', 'edge src/Base.php#Base.boot'],
    ['parent::__construct()', B, 'Billing.__construct', 'Base.__construct', 'edge src/Base.php#Base.__construct'],
    ['T::m() of a class of the namespace (no use)', B, 'Billing.charge', 'Tax.vat', 'edge src/Services/Tax.php#Tax.vat'],
    ['A::m() of a use alias', B, 'Billing.charge', 'Ord.free', `edge ${O}#Order.free`],
    ['\\A\\T::m()', B, 'Billing.charge', 'Shop\\Models\\Order.free', `edge ${O}#Order.free`],
    ['Facade::m() (a __callStatic): the class file has no such element', B, 'Billing.charge', 'Cache.get', 'unresolved'],
    ['a class of a package that is not in the repo', B, 'Billing.charge', 'Yaml.parse', 'external'],
    ['new T(..): the constructor', B, 'Billing.charge', 'Order.__construct', `edge ${O}#Order.__construct`],
    ['new T(..) of a class without a constructor', B, 'billing_boot', 'Tax.__construct', 'unresolved'],
    ['new T of the file: the constructor of the file', B, 'billing_boot', 'Billing.__construct', 'edge src/Services/Billing.php#Billing.__construct'],
    ['new \\Vendor\\T', B, 'billing_boot', 'Psr\\Log\\NullLogger.__construct', 'external'],
    ['(new T)->m()', B, 'Billing.charge', 'Order.pay', `edge ${O}#Order.pay`],
    ['$this->declared()->m(): the return type of the method', B, 'Billing.charge', 'Order.total', `edge ${O}#Order.total`],
    ['a function of `use function`', B, 'Billing.charge', 'make_order', `edge ${O}#make_order`],
    ['a function of `use function ... as`', B, 'Billing.charge', 'format', 'edge src/Util/functions.php#fmt'],
    ['a function through a namespace alias', B, 'Billing.charge', 'Shop\\Util\\fmt', 'edge src/Util/functions.php#fmt'],
    ['a global function of another file', B, 'Billing.charge', 'money', 'edge src/helpers.php#money'],
    ['a global function of another file (second)', B, 'Billing.charge', 'slug', 'edge src/helpers.php#slug'],
    ['a function no file declares', B, 'Billing.charge', 'missing_function', 'unresolved'],
    ['a builtin function', B, 'Billing.charge', 'strlen', 'external'],
    ['\\builtin()', B, 'Billing.charge', 'strtoupper', 'external'],
    ['a function declared in the file, called from the top level', B, '<module>', 'billing_boot', 'edge src/Services/Billing.php#billing_boot'],
    ['a function declared inside `if (!function_exists())` is a function of the file', B, 'billing_boot', 'Billing.__construct', 'edge src/Services/Billing.php#Billing.__construct'],
    ['a closure body belongs to the enclosing method: $this', B, 'Billing.charge', 'this.helper', 'edge src/Services/Billing.php#Billing.helper'],
    ['an arrow function parameter is typed', B, 'Billing.charge', '$x.total', `edge ${O}#Order.total`],
    ['new self / new static: the class itself', O, 'Order.free', 'this.__construct', `edge ${O}#Order.__construct`],
    ['new static', O, 'Order.copy', 'this.__construct', `edge ${O}#Order.__construct`],
    ['$this->m() in the class that declares it', O, 'Order.pay', 'this.total', `edge ${O}#Order.total`],
    ['new T of a class declared in the file', O, 'make_order', 'Order.__construct', `edge ${O}#Order.__construct`],
  ])('%s', (_label, file, caller, callee, verdict) => {
    const s = siteOf(file, caller, callee);
    expect(s).toBeDefined();
    expect(verdictText(s)).toBe(verdict);
  });

  it('dynamic calls have no callee: $f(), $o(), $o->$m(), call_user_func(); an anonymous class is no class of the file', () => {
    const nulls = sites.filter((s) => s.file === B && s.caller === 'Billing.charge' && s.callee === null);
    expect(nulls).toHaveLength(6);   // $loose(6) $loose->$o() call_user_func new class{} $this->helper() in it $o->$name()
    expect(nulls.every((s) => s.verdict.kind === 'unresolved')).toBe(true);
  });

  it('isset, empty, die, exit, eval and unset are no calls', () => {
    expect(sites.filter((s) => s.file === B && /isset|empty|die|exit/.test(s.callee ?? '')).length).toBe(0);
    const code = '<?php\nfunction a($x) { if (isset($x) || empty($x)) { unset($x); die("n"); } }\n';
    const tree = phpHandler.parse(code, 'w.php');
    expect(extractPhpCalls(tree, phpHandler.outline(tree, 'w.php', code)).calls).toEqual([]);
  });

  it('__invoke: $f() of an instance of a class', () => {
    const code = '<?php\nclass A { function m(B $f, $g) { $f(1); $g(2); } }\nclass B { function __invoke($n) {} }\n';
    const tree = phpHandler.parse(code, 'w.php');
    expect(extractPhpCalls(tree, phpHandler.outline(tree, 'w.php', code)).calls.map((c) => c.callee)).toEqual(['$f.__invoke', null]);
  });
});

describe('PHP calls: positions, bindings, instances', () => {
  const lineOf = (file: string, text: string): number => fs.readFileSync(path.join(FIXTURE, file), 'utf8').split('\n').findIndex((l) => l.includes(text)) + 1;

  it('at is the line and column of the called name; of a constructor, the class name', () => {
    expect(siteOf(B, 'Billing.charge', '$a.total')!.at).toEqual({ line: lineOf(B, '$a->total()'), column: 13 });
    expect(siteOf(B, 'Billing.charge', 'Tax.vat')!.at).toEqual({ line: lineOf(B, 'Tax::vat'), column: 14 });
    expect(siteOf(B, 'Billing.charge', 'make_order')!.at).toEqual({ line: lineOf(B, '$b = make_order'), column: 14 });
    expect(siteOf(B, 'Billing.charge', 'Order.__construct')!.at).toEqual({ line: lineOf(B, '$a = new Order'), column: 18 });
  });

  it('bindings: a class and a function are asked from the resolver (byResolver); the use alias is the local name, the class name the imported one', () => {
    const b = fileCalls(B).bindings.map((x) => `${x.local}=${x.imported}@${x.spec}>${x.target ?? (x.external ? 'ext' : '-')}${x.byResolver ? ' byResolver' : ''}`);
    expect(b).toEqual(expect.arrayContaining([
      `Order=Order@class Shop\\Models\\Order>${O} byResolver`,
      `Ord=Order@class Shop\\Models\\Order>${O} byResolver`,
      'Tax=Tax@class Shop\\Services\\Tax>src/Services/Tax.php byResolver',
      'Base=Base@class Shop\\Base>src/Base.php byResolver',
      'Yaml=Yaml@class Symfony\\Component\\Yaml\\Yaml>ext byResolver',
      `make_order=make_order@function Shop\\Models\\make_order>${O} byResolver`,
      'format=fmt@function Shop\\Util\\fmt>src/Util/functions.php byResolver',
      'money=money@function money @ Shop\\Services>src/helpers.php byResolver',
      'missing_function=missing_function@function missing_function @ Shop\\Services>- byResolver',
      'strlen=strlen@<builtin>>ext',
    ]));
  });

  it('instances: typed parameters, promoted parameters and properties, new T, calls with a return type; a name that is untyped anywhere is left out', () => {
    const names = fileCalls(B).instances.map((i) => `${i.name}:${i.className}`);
    expect(names).toEqual(expect.arrayContaining(['$a:Order', '$o:Order', '$d:Order', '$this->tax:Tax', '$this->current:Order', '$this->logger:LoggerInterface', '$x:Order']));
    for (const left of ['$loose', '$either', '$e', '$b', '$c', '$item', '$this->untyped']) expect(names.map((n) => n.split(':')[0])).not.toContain(left);
  });
});

describe('PHP calls: rules construct by construct', () => {
  const calls = (code: string): string[] => {
    const tree = phpHandler.parse(code, 'w.php');
    return extractPhpCalls(tree, phpHandler.outline(tree, 'w.php', code)).calls.map((c) => `${c.caller}:${c.line}:${c.callee}`);
  };
  const bindings = (code: string): string[] => {
    const tree = phpHandler.parse(code, 'w.php');
    return extractPhpCalls(tree, phpHandler.outline(tree, 'w.php', code)).bindings.map((b) => `${b.local}=${b.imported}@${b.spec}`);
  };

  it('names: relative, qualified through a use alias, fully qualified, global, builtin', () => {
    const code = '<?php\nnamespace App;\nuse Lib\\Tools as T;\nfunction run() {\n  helper(); namespace\\helper(); T\\x(); \\Lib\\y(); \\z(); sub\\w(); strlen("a");\n}\n';
    expect(calls(code)).toEqual(['run:5:helper', 'run:5:App\\helper', 'run:5:Lib\\Tools\\x', 'run:5:Lib\\y', 'run:5:\\z', 'run:5:App\\sub\\w', 'run:5:strlen']);
    expect(bindings(code)).toEqual([
      'helper=helper@function helper @ App', 'App\\helper=helper@function App\\helper', 'Lib\\Tools\\x=x@function Lib\\Tools\\x',
      'Lib\\y=y@function Lib\\y', '\\z=z@function z', 'App\\sub\\w=w@function App\\sub\\w', 'strlen=strlen@<builtin>',
    ]);
  });

  it('a function of the file wins over the namespace lookup; the same function written with its namespace too', () => {
    expect(calls('<?php\nnamespace App;\nfunction f() {}\nfunction g() { f(); \\App\\f(); }\n')).toEqual(['g:4:f', 'g:4:f']);
  });

  it('class names: use, group use, alias, current namespace, leading backslash; one name with two meanings is not bound', () => {
    const code = '<?php\nnamespace App;\nuse Lib\\{A, B as C};\nfunction f() { A::a(); C::c(); D::d(); \\E::e(); F\\G::g(); namespace\\H::h(); }\n';
    expect(calls(code)).toEqual(['f:4:A.a', 'f:4:C.c', 'f:4:D.d', 'f:4:E.e', 'f:4:App\\F\\G.g', 'f:4:App\\H.h']);
    expect(bindings(code)).toEqual([
      'A=A@class Lib\\A', 'C=B@class Lib\\B', 'D=D@class App\\D', 'E=E@class E', 'App\\F\\G=G@class App\\F\\G', 'App\\H=H@class App\\H',
    ]);
  });

  it('a name used for two classes in one file (two namespaces) is left out', () => {
    expect(bindings('<?php\nnamespace A { function f() { X::a(); } }\nnamespace B { function g() { X::b(); } }\n')).toEqual([]);
  });

  it('instances of the same name with two classes are left out; a reassigned name is untyped', () => {
    const code = '<?php\nfunction f(A $x, B $y) { $x->a(); $y->b(); $x = g(); $z = new C; $z->c(); }\nfunction g(B $y) {}\n';
    const tree = phpHandler.parse(code, 'w.php');
    expect(extractPhpCalls(tree, phpHandler.outline(tree, 'w.php', code)).instances.map((i) => `${i.name}:${i.className}`)).toEqual(['$y:B', '$z:C']);   // $x is typed A and then assigned a call result: untyped
  });

  it('calls in an anonymous class, a closure and an arrow function: the closure belongs to the enclosing method, the anonymous class has no this', () => {
    expect(calls('<?php\nclass A {\n  function m() {\n    $f = function () { return $this->n(); };\n    $g = fn () => self::s();\n    $h = new class { function x() { return $this->n(); } };\n  }\n  function n() {}\n  static function s() {}\n}\n'))
      .toEqual(['A.m:4:this.n', 'A.m:5:this.s', 'A.m:6:null', 'A.m:6:null']);
  });

  it('enum, interface and trait: only the trait is a class of the outline', () => {
    expect(calls('<?php\ntrait T {\n  function a() { $this->b(); }\n  function b() {}\n}\nenum E {\n  function a() { $this->b(); }\n}\n')).toEqual(['T.a:3:this.b', '<module>:7:null']);
  });

  it('a call of a constant expression, a static property and a variable class is no callee', () => {
    expect(calls('<?php\nclass A { function m($c) { new $c; $c::make(); A::$p(); static::$q->r(); A::{"x"}(); } }\n'))
      .toEqual(['A.m:2:null', 'A.m:2:$c.make', 'A.m:2:null', 'A.m:2:null', 'A.m:2:null']);
  });
});

describe('PHP calls: the test attachment goes by the calls ladder', () => {
  it('phpshop: a case that goes through the helper reaches the class it builds', () => {
    const shop = path.join(__dirname, 'fixtures', 'phpshop');
    const config = loadConfig(shop, { languages: ['php'] }, configOptsFor(shop));
    const snap = runSnapshot({ repo: shop, write: false, quiet: true, config: pickScanConfig(config), collectCalls: 'tests' });
    const ix = attachTests({ snapshot: snap, plan: null, ownership: null, tests: config.tests });
    const got = [...ix.attachments.values()].map((a) => [a.testId, a.level, a.target, a.via, a.step]);
    expect(got).toContainEqual(['tests/OrderTest.php#OrderTest.it_is_free', 'element', 'src/Models/Order.php#Order.free', 'calls', 'body']);
    expect(got.find((g) => g[0] === 'tests/OrderTest.php#OrderTest.testPays')![3]).toBe('calls');
  });
});

describe('PHP calls: a repo without composer.json (require, global namespace, .phtml)', () => {
  const LEGACY = path.join(__dirname, 'fixtures', 'phplegacy');
  let legacy: CallSite[];
  beforeAll(() => {
    const config = loadConfig(LEGACY, { languages: ['php'] }, configOptsFor(LEGACY));
    legacy = callIndex(runSnapshot({ repo: LEGACY, write: false, quiet: true, config: pickScanConfig(config), collectCalls: true })).sites;
  });
  const at = (file: string, callee: string): string => verdictText(legacy.find((s) => s.file === file && s.callee === callee)!);

  it.each([
    ['a class declared by one file of the repo (no PSR-4)', 'index.php', 'Database.__construct', 'unresolved'],   // no constructor element
    ['$x->m() after $x = new T of such a class', 'index.php', '$db.query', 'edge lib/db.php#Database.query'],
    ['T::m() of such a class', 'index.php', 'Util.trim_all', 'edge lib/util.php#Util.trim_all'],
    ['a global function of such a file', 'index.php', 'clean_text', 'edge lib/util.php#clean_text'],
    ['a function two files declare: ambiguous', 'index.php', 'dupe', 'unresolved'],
    ['a function call in a .phtml template', 'views/page.phtml', 'clean_text', 'edge lib/util.php#clean_text'],
    ['a static call in a .phtml template', 'views/page.phtml', 'Util.trim_all', 'edge lib/util.php#Util.trim_all'],
    ['array_map is a builtin', 'lib/util.php', 'array_map', 'external'],
  ])('%s', (_label, file, callee, verdict) => {
    expect(at(file, callee)).toBe(verdict);
  });
});
