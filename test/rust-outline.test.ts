import * as fs from 'fs';
import * as path from 'path';
import { rustHandler } from '../src/languages/rust';
import { extractRustOutline } from '../src/languages/rust/outline';
import { loadQueryContext } from '../src/query/context';
import { findElements, outlineFile } from '../src/query/find';
import { showTarget } from '../src/query/show';
import { elementsNamed } from '../src/languages/treesitter';
import type { QueryContext } from '../src/query/context';
import { resolveLinks } from '../src/plan/resolve';
import type { Plan, PlanElement } from '../src/types';

const outlineOf = (ctx: QueryContext, f: string) => ctx.snapshot.files.find((x) => x.file === f)!;

const parseRust = (code: string) => rustHandler.parse(code, '');

const repo = path.join(__dirname, 'fixtures/rustshop');
const file = 'src/shop.rs';
const code = fs.readFileSync(path.join(repo, file), 'utf8');

describe('rust handler', () => {
  const tree = parseRust(code);
  const outline = extractRustOutline(tree, file, code);
  const row = (name: string) => outline.elements.find((e) => e.name === name)!;

  it('parses the fixture without error', () => {
    expect(tree.rootNode.hasError).toBe(false);
    expect(outline.parseError).toBe(false);
    expect(outline.lineCount).toBe(55);
  });

  it('lists types, functions and impl/trait methods with kinds and ranges', () => {
    expect(outline.elements.map((e) => `${e.kind}:${e.name}`)).toEqual([
      'class:Order',
      'type:Status',
      'type:Priced',
      'method:Priced.price',
      'method:Priced.is_free',
      'method:Order.new',
      'method:Order.refund',
      'method:Order.price',
      'method:Order.fmt',
      'function:make_order',
      'function:tax.vat',
      'function:tax.exempt',
    ]);
    expect(row('Order')).toEqual({ name: 'Order', kind: 'class', startLine: 3, endLine: 6, lineCount: 4 });
    expect(row('Order.new')).toMatchObject({ startLine: 22, endLine: 24, lineCount: 3 });
  });

  it('flags todo!() and unimplemented!() bodies as stubs only', () => {
    expect(row('Order.refund').stub).toBe('todo');
    expect(row('tax.exempt').stub).toBe('todo');
    expect(row('tax.vat').stub).toBeUndefined();
    expect(row('Priced.is_free').stub).toBeUndefined();
  });

  it('yields its one use declaration as an import', () => {
    expect(rustHandler.imports(tree)).toEqual([{ spec: 'std::fmt', kind: 'import', line: 1 }]);
  });

  it('names a fn of an inline mod by the mod path (b1188) and suffixes a name repeated in impl blocks with #2', () => {
    const dup = `mod a { pub fn new() {} }
mod b { pub fn new() {} }
struct X;
impl A for X { fn f(&self) {} }
impl B for X { fn f(&self) {} }
`;
    const elements = extractRustOutline(parseRust(dup), 'dup.rs', dup).elements;
    expect(elements.map((e) => e.name)).toEqual(['a.new', 'b.new', 'X', 'X.f', 'X.f#2']);
    // the old names, the way the flat listing suffixed them
    expect(elements.map((e) => e.alias ?? null)).toEqual(['new', 'new#2', null, null, null]);
  });
});

describe('rust find / outline / show', () => {
  const ctx = loadQueryContext(repo, { cli: { languages: ['rust'] } });

  it('outlineFile nests methods under their type', () => {
    const out = outlineFile(ctx, file);
    const order = out.elements.find((e) => e.name === 'Order')!;
    expect(order.children!.map((c) => c.name)).toEqual(['Order.new', 'Order.refund', 'Order.price', 'Order.fmt']);
  });

  it('find locates a method and a function', () => {
    expect(findElements(ctx, { query: 'Order.refund' }).results.map((r) => r.name)).toContain('Order.refund');
    expect(findElements(ctx, { query: 'make_order', kind: 'function' }).results[0]).toMatchObject({ name: 'make_order' });
  });

  it('show returns the element lines', () => {
    const r = showTarget(ctx, `${file}#make_order`);
    expect(JSON.stringify(r)).toContain('Order::new(id)');
  });

  it('b1188: a fn of an inline mod is found by its mod path and still by its old plain name (alias)', () => {
    expect(findElements(ctx, { query: 'tax.vat' }).results.map((r) => r.name)).toContain('tax.vat');
    expect(JSON.stringify(showTarget(ctx, `${file}#tax.vat`))).toBe(JSON.stringify(showTarget(ctx, `${file}#vat`)));
    expect(elementsNamed(outlineOf(ctx, file), 'vat').map((e) => e.name)).toEqual(['tax.vat']);
    expect(elementsNamed(outlineOf(ctx, file), 'Order.new').map((e) => e.name)).toEqual(['Order.new']);
  });

  it('b1188: a plan link written before (`shop.rs#vat`) still resolves, to the same lines as `shop.rs#tax.vat`', () => {
    const link = (name: string): PlanElement => ({
      id: `app.${name}`, kind: 'function', title: name, description: null, technology: null,
      links: [{ raw: `../${file}#${name}`, path: file, name, lines: null, title: null }],
      metadata: { status: 'done' }, parent: null, source: { file: 'test.c4', line: 1 },
    });
    const plan: Plan = { files: [], elements: [link('vat'), link('tax.vat'), link('nope')], relations: [], issues: [] };
    const found = resolveLinks(plan, repo, ctx.snapshot.files).map((r) => [r.elementId, r.found, r.range?.start ?? null]);
    const start = outlineOf(ctx, file).elements.find((e) => e.name === 'tax.vat')!.startLine;
    expect(found).toEqual([['app.vat', true, start], ['app.tax.vat', true, start], ['app.nope', false, null]]);
  });
});

describe('macro_rules! (b571)', () => {
  const MACROS = [
    'macro_rules! my_macro {',                                         // 1
    '    ($x:expr) => { fn generated() { println!("{}", $x); } };',    // 2
    '    ($($y:tt)*) => { $($y)* };',                                  // 3
    '}',                                                               // 4
    'my_macro!(1);',                                                   // 5
    'pub mod a {',                                                     // 6
    '    pub mod b {',                                                 // 7
    '        pub fn inner_fn() -> i32 { 1 }',                          // 8
    '        macro_rules! in_mod { () => {} }',                        // 9
    '    }',                                                           // 10
    '}',                                                               // 11
    'macro_rules! shared_impl {',                                      // 12
    '    ($app: ty) => {',                                             // 13
    '        impl<R: Runtime> $app {',                                 // 14
    '            pub fn config(&self) -> &Config {',                   // 15
    '                self.manager.config()',                           // 16
    '            }',                                                   // 17
    '            fn $name(&self) {}',                                  // 18
    '            fn sig(&self);',                                      // 19
    '            fn hook(&self, f: fn(i32) -> i32) -> Box<dyn Fn()> { Box::new(|| {}) }',   // 20
    '        }',                                                       // 21
    '    };',                                                          // 22
    '}',                                                               // 23
    'shared_impl!(App);',                                              // 24
    'pub struct Thing;',                                               // 25
    '',
  ].join('\n');
  const outline = extractRustOutline(parseRust(MACROS), 'macros.rs', MACROS);

  it('lists a macro as a function, also inside a mod (by its plain name), and each fn written in its rules as macro.fn', () => {
    expect(outline.parseError).toBe(false);
    expect(outline.elements.map((e) => [e.name, e.kind, e.startLine, e.endLine])).toEqual([
      ['my_macro', 'function', 1, 4], ['my_macro.generated', 'function', 2, 2], ['a.b.inner_fn', 'function', 8, 8],
      ['in_mod', 'function', 9, 9], ['shared_impl', 'function', 12, 23], ['shared_impl.config', 'function', 15, 17],
      ['shared_impl.hook', 'function', 20, 20], ['Thing', 'class', 25, 25],
    ]);
  });

  it('a macro invocation is no element; `fn $name`, a body-less `fn sig;` and a `fn(i32)` type are not read', () => {
    const names = outline.elements.map((e) => e.name);
    expect(names.filter((n) => /sig|\$|i32/.test(n))).toEqual([]);
    expect(names.filter((n) => n === 'my_macro')).toHaveLength(1);
  });
});
