import * as fs from 'fs';
import * as path from 'path';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { createPackHost, type LanguagePack } from '../../../src/languages/packApi';
import { cppHandler } from '../../../src/languages/cpp';
import { cppRetryTexts } from '../../../src/languages/cpp/macros';
import { parseErrorCount, releaseTree } from '../../../src/languages/treesitter';
import { markTestCases } from '../../../src/languages/testCases';
import type { LanguageDescriptor } from '../../../src/languages/define';
import type { FileOutline } from '../../../src/types';

// LP-8d (b1064): the C++ pack must give, for every C++ file, what the built-in handler gives, byte for byte: the
// descriptor, the parse (blankMacros and the b573/b1172 macro retry: the error count of the kept tree), the outline
// (b1172 class recovery in ERROR nodes included), the raw imports, each resolve result and the marked test cases.
// b594: the calls too, and the resolver's answers to the names a call reads (`fn f ...`, `type T ...`).
// The whole pipeline is compared in pack-only.test.ts and golden.test.ts. A change to one copy without the other
// fails here.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const FIXTURES = path.join(PROJECT, 'test', 'fixtures');
const CPP_FILE = /\.(?:cpp|cc|cxx|hpp|hh|hxx|h)$/;

/** Folders that are a repo root for the resolver, with every C++ file in them (repo-relative, `/`). */
function cppRoots(): { root: string; files: string[] }[] {
  const walk = (root: string, dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : walk(root, full);
    return CPP_FILE.test(e.name) ? [path.relative(root, full).split(path.sep).join('/')] : [];
  });
  const roots = [path.join(FIXTURES, 'cppshop'),
    path.join(PACK, 'test', 'fixtures', 'ccdb'),   // include dirs from compile_commands.json (arguments and command forms; relative directory: b1192)
    path.join(PACK, 'test', 'fixtures', 'odd'),    // odd files (copied from the b541 corpus): half written, minified, merge conflict, macros, raw strings, 2000 nested blocks
  ];
  return roots.map((root) => ({ root, files: walk(root, root).sort() }));
}

// b573 / b1172 inputs, as in test/cpp-outline.test.ts: namespace macros, export macros, an fmt-like template class with
// attribute macros and FMT_ENABLE_IF, a slice starting inside a doc comment, a json.hpp-like header that the grammar
// wraps in one ERROR node, gtest bodies, enum class, a class closed early by a parse error.
const MEMORY_BUFFER = [
  'template <typename T, size_t SIZE = 500,',
  '          typename Allocator = std::allocator<T>>',
  'class basic_memory_buffer : public buffer<T> {',
  ' private:',
  '  T store_[SIZE];',
  '  FMT_NO_UNIQUE_ADDRESS Allocator alloc_;',
  '  FMT_CONSTEXPR20 void deallocate() { alloc_.deallocate(this->data(), 1); }',
  ' public:',
  '  FMT_CONSTEXPR20 ~basic_memory_buffer() { deallocate(); }',
  ' private:',
  '  template <typename Alloc = Allocator,',
  '            FMT_ENABLE_IF(!std::allocator_traits<Alloc>::',
  '                              propagate_on_container_move_assignment::value)>',
  '  FMT_CONSTEXPR20 auto move_alloc(basic_memory_buffer& other) -> bool {',
  '    return false;',
  '  }',
  ' public:',
  '  FMT_CONSTEXPR20 basic_memory_buffer(basic_memory_buffer&& other) noexcept',
  '      : buffer<T>(grow) {',
  '    move(other);',
  '  }',
  '  auto operator=(basic_memory_buffer&& other) noexcept -> basic_memory_buffer& {',
  '    if (FMT_CONSTEXPR20 (true)) return *this;',
  '    return *this;',
  '  }',
];
const JSON_LIKE = [
  '#ifndef X_HPP', '#define X_HPP', '#include "detail/meta.hpp"', '#include <nlohmann/adl_serializer.hpp>', 'NLOHMANN_JSON_NAMESPACE_BEGIN',
  'NLOHMANN_BASIC_JSON_TPL_DECLARATION',
  'class basic_json // NOLINT',
  '    : public detail::json_base_class<CustomBaseClass>',
  '{',
  '  private:',
  '#if JSON_DIAGNOSTIC_POSITIONS',
  '    friend struct diagnostic_positions;',
  '#endif',
  '  JSON_PRIVATE_UNLESS_TESTED:',
  '    using lexer = int;',
  '    JSON_HEDLEY_WARN_UNUSED_RESULT',
  '    static basic_json meta()',
  '    {',
  '        return basic_json();',
  '    }',
  '    JSON_HEDLEY_NO_RETURN JSON_HEDLEY_NEVER_INLINE',
  '    void throw_it() { throw 1; }',
  '#if JSON_DIAGNOSTICS',
  '    void set_parents() {}',
  '#endif',
  '    template < typename ValueType,',
  '#if defined(JSON_HAS_CPP_17)',
  '               detail::enable_if_t<!std::is_same<ValueType, int>::value, int> = 0,',
  '#endif',
  '               int = 0 >',
  '    ValueType get_value() const { return get<ValueType>(); }',
  '    void dump() const {}',
  '};',
  'std::string to_string(const basic_json& j)',
  '{',
  '    return j.dump();',
  '}',
  'NLOHMANN_JSON_NAMESPACE_END',
  '#endif',
  '',
];
const SYNTHETIC = [
  '#include <vector>', '#include "shop/util.h"', '#include "order.hpp"', '#include "absl/strings/str_cat.h"', '#include MACRO_HEADER',
  'FMT_BEGIN_NAMESPACE',
  'FMT_EXPORT template <typename Context> class store2 { public: void clear() {} };',
  'FMT_EXPORT class store3 { public: void clear() {} };',
  'FMT_END_NAMESPACE',
  'namespace x {',
  'class JSON_API basic2 { public: void dump() {} };',
  'FMT_CONSTEXPR inline void cfn() {}',
  'extern template FMT_API auto vformat<char>(locale_ref) -> std::string;',
  '}',
  'typedef int FOO;',
  'FOO const* get() { return 0; }',
  'struct Pt { int x; struct Inner { int y() { return 1; } }; } pt;',
  'enum class Color { Red, Green };',
  'enum Plain { A, B };',
  'extern "C" { int c_api(void) { return 0; } }',
  'template <typename T> T* make() { return new T(); }',
  'int& ref() { static int r; return r; }',
  'struct R { const R& f() const { return *this; } int*& pr(); };',
  'int*& R::pr() { static int* q; return q; }',
  'int Order::total() const { return 1; }',
  'shop::Order::~Order() {}',
  'TEST(OrderTest, Totals) { EXPECT_EQ(1, 1); }',
  'TEST_F(Fixture,\n   Multi) { }',
  'TYPED_TEST(Typed, Works) {}',
  'auto raw = R"x(a ) " b)x";',
  'struct S { int a; } make_s(void) { struct S s; return s; }',
  '',
].join('\n');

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

/** The pack's spec as create(host) gives it (before defineLanguage): blankMacros and retryMacros are visible only here. */
function packSpec() {
  const entry = require(path.join(PACK, 'dist', 'index.js')) as LanguagePack;
  return entry.create(createPackHost({ cpp: () => ({}) }))[0];
}

describe('the descriptor of the pack equals the built-in one', () => {
  it('every field, regexes and runner names included; only `pack` differs; both have calls', () => {
    const pack = loadPack();
    expect(pack.pack).toBe('@c4mp/lang-cpp@0.1.5');
    expect(cppHandler.pack).toBeUndefined();
    const { pack: _tag, ...rest } = pack;
    const names = ['TEST(OrderTest, Totals)', 'TEST_F( Fixture , Multi )', 'plain', 'Order.total'];
    expect(shape(rest as LanguageDescriptor, names)).toEqual(shape(cppHandler, names));
    expect(Object.keys(rest).sort()).toEqual(Object.keys(cppHandler).sort());
    for (const key of Object.keys(cppHandler) as (keyof LanguageDescriptor)[]) {
      expect(typeof pack[key]).toBe(typeof cppHandler[key]);
    }
    expect([typeof pack.calls, typeof cppHandler.calls]).toEqual(['function', 'function']);   // b594
  });

  it('blankMacros is the built-in regex and retryMacros a function, as in src/languages/cpp/index.ts', () => {
    const spec = packSpec();
    const builtinIndex = fs.readFileSync(path.join(PROJECT, 'src', 'languages', 'cpp', 'index.ts'), 'utf8');
    expect(spec.blankMacros).toBeInstanceOf(RegExp);
    expect(builtinIndex).toContain(`blankMacros: ${String(spec.blankMacros)},`);
    expect(builtinIndex).toContain('retryMacros: cppRetryTexts,');
    expect(typeof spec.retryMacros).toBe('function');
  });
});

describe('every C++ file: parse, outline, imports, calls, resolve, test cases', () => {
  const pack = loadPack();
  const spec = packSpec();
  const retry = spec.retryMacros as (code: string) => string[];
  const roots = cppRoots();
  const inputs: { name: string; root: string; file: string; code: string; files: string[] }[] = [];
  for (const r of roots) {
    for (const f of r.files) inputs.push({ name: `${path.basename(r.root)}/${f}`, root: r.root, file: f, code: fs.readFileSync(path.join(r.root, f), 'utf8'), files: r.files });
  }
  const home = roots.find((r) => path.basename(r.root) === 'cppshop')!;   // include/, src/ and a CMakeLists.txt with target_include_directories
  const add = (name: string, file: string, code: string): void => {
    inputs.push({ name, root: home.root, file, code, files: [...new Set([...home.files, file])] });
  };
  add('synthetic', 'src/synthetic.cpp', SYNTHETIC);
  add('synthetic with CRLF and a tab', 'src/crlf.cpp', SYNTHETIC.replace(/\n/g, '\r\n').replace('FMT_CONSTEXPR inline', '\tFMT_CONSTEXPR inline'));
  add('fmt basic_memory_buffer (b1172)', 'include/format.h', ['/**', ' * A buffer.', ' */', ...MEMORY_BUFFER, '};', 'void after() {}', ''].join('\n'));
  add('slice inside a doc comment (b1172)', 'include/slice.h', [' * **Example**:', ' *', ' *     auto out = fmt::memory_buffer();', ' */', ...MEMORY_BUFFER, ''].join('\n'));
  add('nlohmann basic_json (b1172)', 'include/json.hpp', JSON_LIKE.join('\n'));
  add('syntax error', 'src/broken.cpp', 'class A : public {\n  void f(int x, ) {\n   int a[] = {1,\n  new B(\n#include "order.hpp"\n');
  add('empty', 'src/empty.cpp', '');

  it('has the files of the fixtures and the corpus', () => {
    expect(inputs.length).toBeGreaterThanOrEqual(30);
    expect(inputs.map((i) => i.name)).toEqual(expect.arrayContaining(['cppshop/src/order.cpp', 'cppshop/libs/gtest/gtest/gtest.h', 'ccdb/src/app.cpp', 'odd/macros_b573.cpp', 'synthetic', 'nlohmann basic_json (b1172)']));
  });

  const run = (d: LanguageDescriptor, i: (typeof inputs)[number]) => {
    const tree = d.parse(i.code, i.file);
    try {
      const errors = parseErrorCount(tree);
      const outline = d.outline(tree, i.file, i.code);
      const imports = d.imports(tree);
      const calls = d.calls!(tree, outline);
      const cases: FileOutline = JSON.parse(JSON.stringify(outline));
      const marked = markTestCases(cases, i.code, d.testCases!);
      const resolve = d.createResolver(i.root, i.files);
      const specs = [...new Set([...imports.map((x) => x.spec), '<vector>', '<sys/types.h>', 'shop/util.h', '<shop/util.h>', 'order.hpp', '../src/order.hpp',
        'gtest/gtest.h', '<gtest/gtest.h>', 'absl/strings/str_cat.h', 'missing.h', 'lib/api.h', '<lib/api.h>', 'conf.h', '<sys/posix.h>', './util.h', 'src/../include/shop/util.h',
        ...calls.bindings.map((b) => b.spec), 'fn clampId @ shop', 'fn clampId ? ', 'fn makeId ? shop', 'type Order @ shop', 'type Order @ ', 'fn sort @ std', 'fn printf ? ', 'fn nope ? '])];
      const resolved = specs.map((spec) => [spec, resolve(i.file, spec)]);
      // b1207: the facts the scan keeps for the resolver, and the answers of a resolver handed them (for a file whose text on
      // disk is the input: the resolver reads the other files itself)
      const facts = d.resolverFacts!(tree, outline);
      const onDisk = fs.existsSync(path.join(i.root, i.file)) && fs.readFileSync(path.join(i.root, i.file), 'utf8') === i.code;
      const withFacts = d.createResolver(i.root, i.files, (f) => (onDisk && f === i.file ? facts : undefined));
      const resolvedWithFacts = specs.map((spec) => [spec, withFacts(i.file, spec)]);
      return JSON.stringify({ errors, root: tree.rootNode.type, outline, imports, calls, marked, cases: cases.elements.map((e) => `${e.kind} ${e.name}`), resolved, facts, onDisk, resolvedWithFacts }, null, 1);
    } finally {
      releaseTree(tree);
    }
  };

  it.each(inputs.map((i) => [i.name, i] as const))('%s', (_name, i) => {
    const a = run(cppHandler, i);
    expect(run(pack, i)).toBe(a);
    expect(a.length).toBeGreaterThan(20);
    // b1207: handed the scan's facts, the resolver answers as when it parses the file itself
    const parsed = JSON.parse(a);
    if (parsed.onDisk) expect(parsed.resolvedWithFacts).toEqual(parsed.resolved);
    // the retry texts themselves (b1172): the pack's function gives the built-in's texts, in the same order
    expect(retry(i.code)).toEqual(cppRetryTexts(i.code));
  });

  it('the comparison is not empty: the macro retry and the b1172 recovery are exercised', () => {
    const out = (name: string) => JSON.parse(run(pack, inputs.find((x) => x.name === name)!));
    const syn = out('synthetic');
    const names = syn.outline.elements.map((e: { name: string }) => e.name);
    expect(names).toEqual(expect.arrayContaining(['store2', 'store2.clear', 'store3', 'basic2', 'cfn', 'get', 'Pt', 'Inner', 'Inner.y', 'Color', 'Plain', 'c_api', 'make', 'S', 'make_s',
      'ref', 'R.f', 'R.pr', 'Order.total', 'shop.Order.~Order', 'TEST(OrderTest, Totals)', 'TYPED_TEST(Typed, Works)']));
    expect(syn.marked).toBeGreaterThanOrEqual(3);
    const main = out('cppshop/src/main.cpp');
    expect(main.calls.calls.length).toBeGreaterThanOrEqual(3);   // b594: the calls are compared too
    expect(main.resolved.find(([s]: [string]) => s === 'type Order @ shop')[1]).toMatchObject({ status: 'internal' });
    expect(syn.imports.map((x: { spec: string }) => x.spec)).toEqual(['<vector>', 'shop/util.h', 'order.hpp', 'absl/strings/str_cat.h']);
    const buf = out('fmt basic_memory_buffer (b1172)');
    expect(buf.outline.elements.map((e: { name: string }) => e.name)).toEqual(['basic_memory_buffer', 'basic_memory_buffer.deallocate', 'basic_memory_buffer.~basic_memory_buffer',
      'basic_memory_buffer.move_alloc', 'basic_memory_buffer.basic_memory_buffer', 'basic_memory_buffer.operator=', 'after']);
    const json = out('nlohmann basic_json (b1172)');
    expect(json.outline.elements.map((e: { name: string }) => e.name)).toEqual(['basic_json', 'basic_json.meta', 'basic_json.throw_it', 'basic_json.set_parents',
      'basic_json.get_value', 'basic_json.dump', 'to_string']);
    const statuses = (o: { resolved: [string, { status: string }][] }) => new Set(o.resolved.map(([, r]) => r.status));
    expect([...statuses(syn)].sort()).toEqual(['external', 'internal', 'unresolved']);
    const app = out('ccdb/src/app.cpp');
    const target = (spec: string) => app.resolved.find(([s]: [string]) => s === spec)[1];
    expect(target('lib/api.h')).toMatchObject({ status: 'internal', target: 'third/inc/lib/api.h' });
    expect(target('<sys/posix.h>')).toMatchObject({ status: 'internal', target: 'vendor/sys/sys/posix.h' });
    expect(target('conf.h')).toMatchObject({ status: 'internal', target: 'gen/conf.h' });
    // some inputs need the retry (an error in the first parse), and some of those keep a retry tree
    const retried = inputs.filter((i) => retry(i.code).some((t) => t !== i.code));
    expect(retried.length).toBeGreaterThan(5);
  });
});
