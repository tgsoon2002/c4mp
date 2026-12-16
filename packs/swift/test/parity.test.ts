import * as fs from 'fs';
import * as path from 'path';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { swiftHandler } from '../../../src/languages/swift';
import { releaseTree } from '../../../src/languages/treesitter';
import { markTestCases } from '../../../src/languages/testCases';
import { isStackOverflow } from '../../../src/languages/deepTree';
import { extractParsed } from '../../../src/parseCache';
import type { LanguageDescriptor } from '../../../src/languages/define';
import type { FileOutline } from '../../../src/types';

// LP-8e (b1065): the Swift pack must give, for every Swift file, what the built-in handler gives, byte for byte: the
// descriptor, the outline, the raw imports, each resolve result, the calls (b594) and
// the package scope, and the marked test cases. The test runner and the whole pipeline are compared in pack-only.test.ts (a run where the
// built-in swift is not registered) and golden.test.ts. A change to one of the two copies without the other fails here.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const FIXTURES = path.join(PROJECT, 'test', 'fixtures');

/** Folders that are a repo root for the resolver, with every .swift file in them (repo-relative, `/`). */
function swiftRoots(): { root: string; files: string[] }[] {
  const walk = (root: string, dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === '.build' ? [] : walk(root, full);
    return e.name.endsWith('.swift') ? [path.relative(root, full).split(path.sep).join('/')] : [];
  });
  const roots = [path.join(FIXTURES, 'swiftshop'),
    path.join(PACK, 'test', 'fixtures', 'swiftpkgs'),   // every target kind, `path:`, a target with no files, a binary target, a nested package declaring a module again
    path.join(PACK, 'test', 'fixtures', 'odd'),   // odd files (copied from the b541 corpus): half written, minified, merge conflict, #if, 2000 nested blocks (b1189: the corpus depth again, now that b1100 catches a stack overflow of the core walks)
  ].filter((r) => fs.existsSync(r));
  return roots.map((root) => ({ root, files: walk(root, root).sort() }));
}

/** Swift that uses every construct the readers have a rule for (imports with attributes and kinds, every type kind, extensions, nested types, #if, tests). */
const SYNTHETIC = `@testable import Shop
@_spi(Internal) import Kit
@_exported import Foundation
@preconcurrency internal import Dispatch
import struct Kit.Format
import class   UIKit.UIView
import func Darwin.sqrt
#if canImport(Combine)
import Combine
#endif

protocol Priced { func price() -> Int; init(raw: Int) }
public final class Order: Priced {
  init(raw: Int) {}
  convenience init() { self.init(raw: 0) }
  func price() -> Int { 1 }
  static func make() -> Order { Order() }
  class Line { func total() -> Int { 2 } }
  deinit {}
  subscript(i: Int) -> Int { i }
}
struct Box<T> where T: Equatable { var v: T; mutating func set(_ v: T) { self.v = v } }
actor Counter { var n = 0; func incr() async { n += 1 } }
enum State: String { case open, shut; func label() -> String { rawValue } }
extension Order { func discount() -> Int { 0 } }
extension Kit.Format { func pad() {} }
extension Array where Element == Int { func sum() -> Int { reduce(0, +) } }
typealias Money = Int
let rate = 2
#if os(macOS)
func platform() -> String { "mac" }
#else
func platform() -> String { "other" }
#endif
func add(x: Int, y: Int) -> Int { x + y }
@Test func pricesAdd() { #expect(add(x: 1, y: 2) == 3) }
final class OrderTests: XCTestCase { func testPrice() { XCTAssertEqual(Order().price(), 1) }; func helper() {} }
`;

type Shaped = unknown;
const kindOf = (v: unknown): string => Object.prototype.toString.call(v).slice(8, -1);
/** A descriptor as comparable text: regexes as their source and flags, functions as a marker. */
function shape(d: LanguageDescriptor, sampleNames: string[]): Shaped {
  const text = JSON.stringify(d, (_k, v) => (kindOf(v) === 'RegExp' ? String(v) : typeof v === 'function' ? 'fn' : v), 2);
  const nameFn = d.testRunner?.name;
  return { text, names: nameFn ? sampleNames.map((n) => nameFn(n)) : null };
}

function loadPack(): LanguageDescriptor {
  const res = loadPackFromDir(PACK, [{ entry: `path:${PACK}` }], null);
  if ('problems' in res) throw new Error(res.problems.join('\n'));
  expect(res.descriptors).toHaveLength(1);
  return res.descriptors[0];
}

describe('the descriptor of the pack equals the built-in one', () => {
  it('every field, regexes and runner names included; only `pack` differs', () => {
    const pack = loadPack();
    expect(pack.pack).toBe('@c4mp/lang-swift@0.1.1');
    expect(swiftHandler.pack).toBeUndefined();
    const { pack: _tag, ...rest } = pack;
    const names = ['ShopTests.testOrder', 'a.b.c', 'plain', 'x (2)'];
    expect(shape(rest as LanguageDescriptor, names)).toEqual(shape(swiftHandler, names));
    expect(Object.keys(rest).sort()).toEqual(Object.keys(swiftHandler).sort());
    // the hooks the built-in has, the pack has (a function-valued field is the same name, not the same function)
    for (const key of Object.keys(swiftHandler) as (keyof LanguageDescriptor)[]) {
      expect(typeof pack[key]).toBe(typeof swiftHandler[key]);
    }
    expect([typeof pack.calls, typeof swiftHandler.calls, typeof pack.packageScope, typeof swiftHandler.packageScope]).toEqual(['function', 'function', 'function', 'function']);   // b594
  });
});

describe('every Swift file: outline, imports, resolve, calls, test cases', () => {
  const pack = loadPack();
  const roots = swiftRoots();
  const inputs: { name: string; root: string; file: string; code: string; files: string[] }[] = [];
  for (const r of roots) {
    for (const f of r.files) inputs.push({ name: `${path.basename(r.root)}/${f}`, root: r.root, file: f, code: fs.readFileSync(path.join(r.root, f), 'utf8'), files: r.files });
  }
  const home = roots.find((r) => path.basename(r.root) === 'swiftshop')!;   // a Package.swift with a target, a test target and a `path:` target
  inputs.push({ name: 'synthetic', root: home.root, file: 'Sources/Shop/Synthetic.swift', code: SYNTHETIC, files: [...home.files, 'Sources/Shop/Synthetic.swift'] });
  inputs.push({ name: 'synthetic with CRLF and a tab', root: home.root, file: 'Sources/Shop/Crlf.swift', code: SYNTHETIC.replace(/\n/g, '\r\n').replace('  func price() -> Int { 1 }', '\tfunc price() -> Int { 1 }'), files: [...home.files, 'Sources/Shop/Crlf.swift'] });
  inputs.push({ name: 'syntax error', root: home.root, file: 'Sources/Shop/Broken.swift', code: 'import Shop\nclass A: {\n  func f(x: ) {\n  let a = [1,\n  struct\n@testable import\n', files: home.files });
  inputs.push({ name: 'empty', root: home.root, file: 'Sources/Shop/Empty.swift', code: '', files: home.files });
  inputs.push({ name: 'Package.swift itself', root: home.root, file: 'Package.swift', code: fs.readFileSync(path.join(home.root, 'Package.swift'), 'utf8'), files: home.files });

  it('has the files of the fixtures and the corpus', () => {
    expect(inputs.length).toBeGreaterThanOrEqual(20);
    expect(inputs.map((i) => i.name)).toEqual(expect.arrayContaining(['swiftshop/Sources/Shop/Shop.swift', 'swiftshop/Tests/ShopTests/ShopTests.swift', 'swiftshop/Kit/Kit.swift', 'odd/protocols_ext.swift', 'odd/ifdef.swift', 'swiftpkgs/Apps/Tool/main.swift', 'swiftpkgs/Sub/Sources/Core/Extra.swift', 'synthetic']));
  });

  const run = (d: LanguageDescriptor, i: (typeof inputs)[number]) => {
    const tree = d.parse(i.code, i.file);
    try {
      const outline = d.outline(tree, i.file, i.code);
      const imports = d.imports(tree);
      const calls = d.calls!(tree, outline);
      const scope = d.packageScope!(tree, outline);
      const cases: FileOutline = JSON.parse(JSON.stringify(outline));
      const marked = markTestCases(cases, i.code, d.testCases!);
      const resolve = d.createResolver(i.root, i.files);
      // the spec forms the resolver knows: package targets (default folder, `path:`, test target), sub-modules, external modules
      const specs = [...new Set([...imports.map((x) => x.spec), 'Shop', 'Shop.Util', 'ShopKit', 'Kit', 'Kit.Format', 'ShopTests', 'Empty', 'Old', 'Core', 'Core.Engine', 'Tool', 'Gen', 'Macros', 'Ghost', 'Blob', 'Gone', 'SubLib', 'CoreTests', 'Foundation', 'XCTest', 'Missing', ''])];
      const resolved = specs.map((spec) => [spec, resolve(i.file, spec)]);
      return JSON.stringify({ outline, imports, calls, scope, marked, cases: cases.elements.map((e) => `${e.kind} ${e.name}`), resolved }, null, 1);
    } finally {
      releaseTree(tree);
    }
  };

  /** The scan's parse step of one input; the depth limit a deep file was read at depends on the stack left, so it is dropped. */
  const scanned = (d: LanguageDescriptor, i: (typeof inputs)[number]) => {
    const parsed = extractParsed(d, i.file, i.code, true);
    if (parsed.outline.tooDeep) parsed.outline.tooDeep = { ...parsed.outline.tooDeep, limit: -1 };
    return parsed;
  };

  /** run(), or null when a walk overflows the stack (the 2000-deep odd file may, depending on the stack left in the run). */
  const runOrOverflow = (d: LanguageDescriptor, i: (typeof inputs)[number]): string | null => {
    try {
      return run(d, i);
    } catch (err) {
      if (isStackOverflow(err)) return null;
      throw err;
    }
  };

  it.each(inputs.map((i) => [i.name, i] as const))('%s', (_name, i) => {
    const a = runOrOverflow(swiftHandler, i);
    const b = runOrOverflow(pack, i);
    if (a === null || b === null) {
      // b1189: the scan's parse step (b1100 deep-tree fallback) is what a command runs; it must agree for both copies
      expect(JSON.stringify(scanned(pack, i))).toBe(JSON.stringify(scanned(swiftHandler, i)));
      return;
    }
    expect(b).toBe(a);
    expect(a.length).toBeGreaterThan(20);
  });

  it('b1189: the 2000-deep odd file reads through the scan with its two functions, built-in and pack alike', () => {
    const i = inputs.find((x) => x.name === 'odd/deep_blocks_2000.swift')!;
    expect(i.code.split('{').length - 1).toBeGreaterThanOrEqual(2000);
    const p = scanned(pack, i);
    expect(JSON.stringify(p)).toBe(JSON.stringify(scanned(swiftHandler, i)));
    expect(p.outline.elements.map((e) => e.name)).toEqual(['top', 'deep']);
  });

  it('the synthetic file reads as much as it should (the comparison is not empty)', () => {
    const i = inputs.find((x) => x.name === 'synthetic')!;
    const out = JSON.parse(run(pack, i));
    const names = out.outline.elements.map((e: { name: string }) => e.name);
    expect(names).toEqual(expect.arrayContaining(['Priced', 'Priced.init', 'Priced.price', 'Order', 'Order.init', 'Order.init#2', 'Order.price', 'Order.make', 'Line', 'Line.total', 'Box', 'Box.set',
      'Counter', 'Counter.incr', 'State', 'State.label', 'Order.discount', 'Format.pad', 'Array.sum', 'platform', 'platform#2', 'add', 'pricesAdd', 'OrderTests', 'OrderTests.testPrice', 'OrderTests.helper']));
    expect(out.imports.map((x: { spec: string }) => x.spec)).toEqual(['Shop', 'Kit', 'Foundation', 'Dispatch', 'Kit.Format', 'UIKit.UIView', 'Darwin.sqrt', 'Combine']);
    expect(out.marked).toBeGreaterThanOrEqual(2);
    expect(out.calls.calls.length).toBeGreaterThan(3);   // b594: the calls are compared too
    expect(out.scope).toEqual({ key: 'Sources/Shop' });
    expect(out.cases).toEqual(expect.arrayContaining(['test OrderTests.testPrice', 'test pricesAdd', 'function add', 'class OrderTests']));
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'unresolved')).toBe(true);   // swiftshop's target Empty has no files
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'external')).toBe(true);
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'internal')).toBe(true);
  });

  it('the resolver reads every target kind, `path:`, a nested package, and leaves out a binary or commented-out target', () => {
    const r = roots.find((x) => path.basename(x.root) === 'swiftpkgs')!;
    const resolve = pack.createResolver(r.root, r.files);
    const from = 'Tests/CoreTests/CoreTests.swift';
    expect(resolve(from, 'Core')).toMatchObject({ status: 'internal', targets: ['Sources/Core/Core.swift', 'Sub/Sources/Core/Extra.swift'] });
    expect(resolve(from, 'Tool')).toMatchObject({ status: 'internal', target: 'Apps/Tool/main.swift' });
    expect(resolve(from, 'Gen')).toMatchObject({ status: 'internal', target: 'Plugins/Gen/Gen.swift' });
    expect(resolve(from, 'Macros')).toMatchObject({ status: 'internal', target: 'Sources/Macros/Macros.swift' });
    expect(resolve(from, 'SubLib')).toMatchObject({ status: 'internal', target: 'Sub/Sources/SubLib/Lib.swift' });
    expect(resolve(from, 'Ghost')).toMatchObject({ status: 'unresolved', reason: 'target-has-no-files' });
    expect(resolve(from, 'Blob')).toMatchObject({ status: 'external', pkg: 'Blob' });
    expect(resolve(from, 'Gone')).toMatchObject({ status: 'external', pkg: 'Gone' });
    expect(resolve(from, 'CoreTests')).toMatchObject({ status: 'internal', target: from });   // the importing file itself only when it is the only one
  });
});
