import * as fs from 'fs';
import * as path from 'path';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { rustHandler } from '../../../src/languages/rust';
import { releaseTree } from '../../../src/languages/treesitter';
import { markTestCases } from '../../../src/languages/testCases';
import type { LanguageDescriptor } from '../../../src/languages/define';
import type { FileOutline } from '../../../src/types';

// LP-7 (b1060): the Rust pack must give, for every Rust file, what the built-in handler gives, byte for byte: the
// descriptor, the outline, the raw imports, each resolve result, the calls and the marked test cases. The test runner
// and the whole pipeline are compared in pack-only.test.ts (a run where the built-in rust is not registered) and
// golden.test.ts. A change to one of the two copies without the other fails here.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const REPO = path.resolve(PROJECT, '..');
const FIXTURES = path.join(PROJECT, 'test', 'fixtures');

/** Folders that are a repo root for the resolver, with every .rs file in them (repo-relative, `/`). */
function rustRoots(): { root: string; files: string[] }[] {
  const walk = (root: string, dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'target' ? [] : walk(root, full);
    return e.name.endsWith('.rs') ? [path.relative(root, full).split(path.sep).join('/')] : [];
  });
  const roots = [
    path.join(FIXTURES, 'rustshop'), path.join(PACK, 'test', 'fixtures', 'cargoshop'), path.join(PACK, 'test', 'fixtures', 'callshop'),
    path.join(REPO, 'WebService'),
  ].filter((r) => fs.existsSync(r));   // the last one exists in the private repo only
  return roots.map((root) => ({ root, files: walk(root, root).sort() }));
}

/** Rust that uses every construct the readers have a rule for (items, impls, traits, modules, use trees, stubs, calls). */
const SYNTHETIC = `extern crate serde;
extern crate self as me;
mod outer;
mod inline {
    mod deeper;
    use self::x::y as z;
    use super::sibling::{self, f, g as h, k::*};
    pub fn in_mod() { z(); }
}
use std::{fmt, io::{self, Read}, collections::HashMap as Map};
use crate::a::b::C;
use ::global::item;
use super::super::up;
use self::here::there;

pub struct Order { pub id: u32 }
pub union Bits { a: u32, b: f32 }
pub enum Status { Open, Paid(u32) }
pub trait Priced {
    fn price(&self) -> f64;
    fn is_free(&self) -> bool { self.price() == 0.0 }
    fn again(&self) -> bool { Self::helper(self) }
    fn helper(&self) -> bool;
}
impl Order {
    pub fn new(id: u32) -> Self { Order { id } }
    pub fn refund(&mut self) { todo!() }
    pub async fn later(&self) { unimplemented!("x") }
    fn chain(&self) -> u32 { self.id.checked_add(1).unwrap().max(self.other()) }
    fn other(&self) -> u32 { Self::new(1).id + helper(self.id) + crate::util::f() + self::g() + super::h() }
}
impl<T: Clone> Priced for Wrapper<T> {
    fn price(&self) -> f64 { 0.0 }
    fn helper(&self) -> bool { true }
}
impl fmt::Display for &Order {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result { write!(f, "order {}", self.id) }
}
impl a::b::Trait for a::b::Thing {}

pub fn helper(n: u32) -> u32 {
    let a = Order::new(n);
    let b: Order = make();
    let c = Order { id: 1 };
    let (d, e) = (a.price(), b.price());
    let g = |x: u32, y| x + y + helper(y);
    let h = Map::<u32, u32>::new();
    let v = Vec::<u8>::with_capacity(4);
    let w = <Order as Priced>::price(&a);
    items[0].go();
    (self_cb)(1);
    std::mem::swap(&mut x, &mut y);
    models::Order::new(3).total();
    assert_eq!(helper(1), 2, "msg {}", other(3));
    println!("{} {}", g(1, 2), a.price());
    vec![Order::new(1); n()];
    debug_assert!(matches!(c, Order { id: 1 }));
    mine!(not_read(1));
    match status { Status::Paid(n) if check(n) => run(n), Status::Open => idle(), _ => {} }
    if let Some(q) = lookup(1) { q.go(); }
    for (i, j) in pairs() { step(i, j); }
    x?.y();
    n
}

fn shadow(helper: u32, g: fn()) -> u32 { helper + g() }
async fn run_it() { later().await; other.await; }
fn nested() { fn inner() { deep(); } inner(); }
const LIMIT: u32 = 3;
static NAME: &str = "x";
type Alias = Vec<Order>;
macro_rules! mine { ($e:expr) => { $e(1) }; }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::helper as hh;
    use super::{Order, Status::*};

    #[test]
    fn total_doubles() { assert_eq!(hh(2), 4); super::helper(1); }

    /// doc
    #[tokio::test(flavor = "multi_thread")]
    async fn total_async() { Order::new(1).refund(); }

    #[test]
    #[should_panic]
    fn total_overflows() { helper(u32::MAX); }
}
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
    expect(pack.pack).toBe('@c4mp/lang-rust@0.1.0');
    expect(rustHandler.pack).toBeUndefined();
    const { pack: _tag, ...rest } = pack;
    const names = ['tests.total_doubles', 'a.b.c', 'plain', 'x (2)'];
    expect(shape(rest as LanguageDescriptor, names)).toEqual(shape(rustHandler, names));
    expect(Object.keys(rest).sort()).toEqual(Object.keys(rustHandler).sort());
    // the hooks the built-in has, the pack has (a function-valued field is the same name, not the same function)
    for (const key of Object.keys(rustHandler) as (keyof LanguageDescriptor)[]) {
      expect(typeof pack[key]).toBe(typeof rustHandler[key]);
    }
  });
});

describe('every Rust file: outline, imports, resolve, calls, test cases', () => {
  const pack = loadPack();
  const roots = rustRoots();
  const inputs: { name: string; root: string; file: string; code: string; files: string[] }[] = [];
  for (const r of roots) {
    for (const f of r.files) inputs.push({ name: `${path.basename(r.root)}/${f}`, root: r.root, file: f, code: fs.readFileSync(path.join(r.root, f), 'utf8'), files: r.files });
  }
  const home = roots.find((r) => path.basename(r.root) === 'callshop')!;   // a repo root with a crate root, a module tree and `mod x;` files
  inputs.push({ name: 'synthetic', root: home.root, file: 'src/synthetic.rs', code: SYNTHETIC, files: [...home.files, 'src/synthetic.rs'] });
  inputs.push({ name: 'synthetic with CRLF and a tab', root: home.root, file: 'src/crlf.rs', code: SYNTHETIC.replace(/\n/g, '\r\n').replace('    pub fn new', '\tpub fn new'), files: [...home.files, 'src/crlf.rs'] });
  inputs.push({ name: 'syntax error', root: home.root, file: 'src/broken.rs', code: 'fn f(: {\n  let x = [1,\nimpl K\nuse a::{b,\n', files: home.files });
  inputs.push({ name: 'empty', root: home.root, file: 'src/empty.rs', code: '', files: home.files });

  it('has the files of the fixtures and the repo', () => {
    expect(inputs.length).toBeGreaterThanOrEqual(24);
    expect(inputs.map((i) => i.name)).toEqual(expect.arrayContaining(['rustshop/src/shop.rs', 'cargoshop/crates/app/src/main.rs', 'callshop/src/lib.rs', 'synthetic']));
  });

  const run = (d: LanguageDescriptor, i: (typeof inputs)[number]) => {
    const tree = d.parse(i.code, i.file);
    try {
      const outline = d.outline(tree, i.file, i.code);
      const imports = d.imports(tree);
      const calls = d.calls!(tree, outline);
      const cases: FileOutline = JSON.parse(JSON.stringify(outline));
      const marked = markTestCases(cases, i.code, d.testCases!);
      const resolve = d.createResolver(i.root, i.files);
      // the spec forms the resolver knows, and names a file may declare itself (the resolver parses the file to know)
      const specs = [...new Set([...imports.map((x) => x.spec), 'crate', 'self', 'super', 'self::super', 'crate::shop', 'crate::models::Order', 'models::Order', 'mod models',
        'mod util::fmt', 'mod nothing', 'std::fmt', 'shop_lib::pricing', 'shop_lib', 'serde', '::serde::Serialize', 'tax', 'Order', 'Align', 'tests', 'util::helper', 'super::super'])];
      const resolved = specs.map((spec) => [spec, resolve(i.file, spec)]);
      return JSON.stringify({ outline, imports, calls, marked, cases: cases.elements.map((e) => `${e.kind} ${e.name}`), resolved }, null, 1);
    } finally {
      releaseTree(tree);
    }
  };

  it.each(inputs.map((i) => [i.name, i] as const))('%s', (_name, i) => {
    const a = run(rustHandler, i);
    expect(run(pack, i)).toBe(a);
    expect(a.length).toBeGreaterThan(20);
  });

  it('the synthetic file reads as much as it should (the comparison is not empty)', () => {
    const i = inputs.find((x) => x.name === 'synthetic')!;
    const out = JSON.parse(run(pack, i));
    const names = out.outline.elements.map((e: { name: string }) => e.name);
    expect(names).toEqual(expect.arrayContaining(['Order', 'Bits', 'Status', 'Priced', 'Priced.is_free', 'Order.new', 'Order.refund', 'Wrapper.price', 'Order.fmt', 'helper', 'tests.total_doubles', 'tests.total_async', 'tests.total_overflows', 'inline.in_mod']));
    expect(out.outline.elements.some((e: { stub?: string }) => e.stub !== undefined)).toBe(true);
    expect(out.imports.length).toBeGreaterThan(14);
    expect(out.calls.calls.length).toBeGreaterThan(40);
    expect(out.calls.bindings.length).toBeGreaterThan(8);
    expect(out.calls.instances.length).toBeGreaterThan(2);
    expect(out.calls.calls.some((c: { callee: string | null }) => c.callee === 'this.price')).toBe(true);
    expect(out.calls.calls.some((c: { callee: string | null }) => c.callee === null)).toBe(true);
    expect(out.marked).toBe(3);
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'unresolved')).toBe(true);
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'external')).toBe(true);
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'internal')).toBe(true);
  });

  it('the resolver reads Cargo workspaces: a crate named by [lib] name is found from another crate of the workspace', () => {
    const i = inputs.find((x) => x.name === 'cargoshop/crates/app/src/main.rs')!;
    const resolve = pack.createResolver(i.root, i.files);
    expect(resolve(i.file, 'shop_lib::pricing::Price')).toMatchObject({ status: 'internal', target: 'crates/core/src/pricing.rs' });
    expect(resolve(i.file, 'mod a')).toMatchObject({ status: 'internal', target: 'crates/app/src/a/mod.rs' });
    expect(resolve('crates/app/src/cli.rs', 'crate::a::b')).toMatchObject({ status: 'internal', target: 'crates/app/src/a/b.rs' });
    expect(resolve('crates/app/src/cli.rs', 'serde::Serialize')).toMatchObject({ status: 'external' });
  });
});
