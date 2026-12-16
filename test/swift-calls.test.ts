import * as path from 'path';
import { runSnapshot } from '../src/pipeline';
import { loadConfig } from '../src/config';
import { configOptsFor, pickScanConfig } from '../src/outputs';
import { callIndex } from '../src/callGraph/callResolve';
import type { CallSite } from '../src/callGraph/callResolve';
import { swiftHandler } from '../src/languages/swift';
import { extractSwiftCalls, packageScope } from '../src/languages/swift/calls';
import { releaseTree } from '../src/languages/treesitter';
import type { FileCalls, Snapshot } from '../src/types';

// b594 (LG-4, Swift): Swift calls through the kit's calls collector; the judge (callResolve.ts) is unchanged. The other files of
// the module are reached through the package scope (b1130): the module of a file is read from its path (packageScope).

const FIXTURE = path.join(__dirname, 'fixtures', 'swiftcalls');

let snapshot: Snapshot;
let sites: CallSite[];
beforeAll(() => {
  const config = loadConfig(FIXTURE, { languages: ['swift'] }, configOptsFor(FIXTURE));
  snapshot = runSnapshot({ repo: FIXTURE, write: false, quiet: true, config: pickScanConfig(config), collectCalls: true });
  sites = callIndex(snapshot).sites;
});

const verdictText = (s: CallSite): string => (s.verdict.kind === 'edge' ? `edge ${s.verdict.file}#${s.verdict.name}` : s.verdict.kind);
const siteOf = (file: string, caller: string, callee: string | null, nth = 0): CallSite =>
  sites.filter((s) => s.file === file && s.caller === caller && s.callee === callee)[nth];

const ORDER = 'Sources/Shop/Order.swift';
const LEDGER = 'Sources/Shop/Ledger.swift';
const MAIN = 'Sources/App/main.swift';
const TESTS = 'Tests/ShopTests/OrderTests.swift';

/** The calls of one snippet, read as `file`. */
function callsOf(code: string, file = 'Sources/X/a.swift'): FileCalls {
  const tree = swiftHandler.parse(code, file);
  try { return extractSwiftCalls(tree, swiftHandler.outline(tree, file, code)); } finally { releaseTree(tree); }
}
const callees = (code: string): (string | null)[] => callsOf(code).calls.map((c) => c.callee);

describe('Swift calls: the verdict table (judge unchanged)', () => {
  it.each([
    ['f(): a free function of the file', ORDER, 'Order.audit', 'log', `edge ${ORDER}#log`],
    ['f(): a free function of another file of the module (package scope)', LEDGER, 'Ledger.post', 'log', `edge ${ORDER}#log`],
    ['m(): implicit self, a method of the enclosing type', ORDER, 'Order.init', 'this.reset', `edge ${ORDER}#Order.reset`],
    ['self.m()', ORDER, 'Order.reset', 'this.audit', `edge ${ORDER}#Order.audit`],
    ['m() in an extension: the extended type', LEDGER, 'Order.doubled', 'this.price', `edge ${LEDGER}#Order.price`],
    ['x.m() of a typed property (`var p: T = T()`)', ORDER, 'Order.reset', 'ledger.post', `edge ${LEDGER}#Ledger.post`],
    ['self.p.m() of a typed property', ORDER, 'Order.reset', 'ledger.post', `edge ${LEDGER}#Ledger.post`, 1],
    ['T(..) in a property initializer: T.init of another file', ORDER, '<module>', 'Ledger.init', `edge ${LEDGER}#Ledger.init`],
    ['T(..): the initializer of the file', ORDER, 'Order.make', 'Order.init', `edge ${ORDER}#Order.init`],
    ['T.m(): a static method of another file', LEDGER, 'Ledger.check', 'Order.make', `edge ${ORDER}#Order.make`],
    ['T.init(..)', LEDGER, 'Ledger.check', 'Order.init', `edge ${ORDER}#Order.init`, 1],
    ['x.m() of `var x = T.init(..)`', LEDGER, 'Ledger.check', 'built.reset', `edge ${ORDER}#Order.reset`],
    ['x.m() of `let x = T(..)`', LEDGER, 'Ledger.check', 'copy.audit', `edge ${ORDER}#Order.audit`],
    ['x.m() of a parameter `x: T`', LEDGER, 'Ledger.check', 'order.audit', `edge ${ORDER}#Order.audit`],
    ['x?.m() of a parameter `x: T?`', LEDGER, 'Ledger.check', 'other.audit', `edge ${ORDER}#Order.audit`],
    ['x.m() of `let x = T.make()`: unprovable', LEDGER, 'Ledger.check', 'fresh.audit', 'unresolved'],
    ['x.m() of a `for` variable: untyped', LEDGER, 'Ledger.check', 'o.audit', 'unresolved'],
    ['a standard library function and type', LEDGER, 'Ledger.check', 'max', 'external'],
    ['Double(..)', LEDGER, 'Ledger.check', 'Double', 'external'],
    ['print()', ORDER, 'Order.audit', 'print', 'external'],
    ['Module.f() after `import Module`: the files of its target', MAIN, 'run', 'Shop.format', `edge ${LEDGER}#format`],
    ['T.m() of another module (no module name): unresolved', MAIN, 'run', 'Order.make', 'unresolved'],
    ['f() declared nowhere', MAIN, 'run', 'missing', 'unresolved'],
    ['a top-level call', MAIN, '<module>', 'run', `edge ${MAIN}#run`],
    ['XCTAssertEqual', TESTS, 'OrderTests.testMake', 'XCTAssertEqual', 'external'],
    ['implicit self in a test case', TESTS, 'OrderTests.testMake', 'this.helper', `edge ${TESTS}#OrderTests.helper`],
  ] as [string, string, string, string, string, number?][])('%s', (_label, file, caller, callee, verdict, nth = 0) => {
    const s = siteOf(file, caller, callee, nth);
    expect(s).toBeDefined();
    expect(verdictText(s)).toBe(verdict);
  });

  it('the module of a test target is its own: a test does not reach the module under test without the module name', () => {
    expect(packageScope(null as never, { file: TESTS } as never)).toEqual({ key: 'Tests/ShopTests' });
    expect(packageScope(null as never, { file: 'Sources/Shop/Util/Money.swift' } as never)).toEqual({ key: 'Sources/Shop' });
    expect(packageScope(null as never, { file: 'swift/Sources/FlatBuffers/Int+extension.swift' } as never)).toEqual({ key: 'swift/Sources/FlatBuffers' });
    expect(packageScope(null as never, { file: 'App/Views/Home.swift' } as never)).toEqual({ key: 'App/Views' });
    expect(packageScope(null as never, { file: 'main.swift' } as never)).toEqual({ key: '' });
  });
});

describe('Swift calls: forms of the callee', () => {
  it('bare, self, implicit self, types, initializers, modules', () => {
    const code = [
      'import Foundation',
      'import struct Foundation.URL',
      'struct A {',
      '  init() {}',
      '  func m() { n(); self.n(); self.init(); A.make(); A(); A.Inner.go(); A.Inner(); Foo<Int>(); Foundation.exit(1); super.m(); g() }',
      '  func n() {}',
      '}',
      'func g() { a.b.c(); f()(); xs.map { $0 }.count(); A.init() }',
    ].join('\n');
    expect(callees(code)).toEqual(['this.n', 'this.n', 'this.init', 'A.make', 'A.init', 'Inner.go', 'Inner.init', 'Foo.init', 'Foundation.exit', null, 'g',
      'a.b.c', null, 'f', null, 'xs.map', 'A.init']);
  });

  it('bindings: one per plain `import Module`; no binding for `import struct M.T`; builtins are external', () => {
    const fc = callsOf('import Foundation\n@testable import Shop\nimport struct Foundation.URL\nfunc f() { print(1); max(1, 2) }\n');
    expect(fc.bindings).toEqual([
      { local: 'Foundation', imported: '*', spec: 'Foundation' },
      { local: 'Shop', imported: '*', spec: 'Shop' },
      { local: 'print', imported: 'print', spec: '<builtin>', external: true },
      { local: 'max', imported: 'max', spec: '<builtin>', external: true },
    ]);
  });

  it('instances: a name every declaration of which agrees on one type; untyped anywhere or two types is none', () => {
    const fc = callsOf([
      'func a(x: Cart, y: Cart?, z: [Cart], w: Shop.Cart) { let c = Cart(); var d: Cart = c; let e = Cart.init(); let f = make() }',
      'func b(x: Cart, c: Order) { for d in xs {} ; xs.forEach { e in } }',
    ].join('\n'));
    expect(Object.fromEntries(fc.instances.map((i) => [i.name, i.className]))).toEqual({ x: 'Cart', y: 'Cart', w: 'Cart' });
  });

  it('at is the called name: the last name of a chain, the type name of an initializer', () => {
    const fc = callsOf('func f() {\n  Order(id: 1)\n  a.b.run()\n}\n');
    expect(fc.calls.map((c) => [c.callee, c.at])).toEqual([['Order.init', { line: 2, column: 3 }], ['a.b.run', { line: 3, column: 7 }]]);
  });
});
