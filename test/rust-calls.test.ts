import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runSnapshot } from '../src/pipeline';
import { loadConfig } from '../src/config';
import { configOptsFor, pickScanConfig } from '../src/outputs';
import { callIndex, judge } from '../src/callGraph/callResolve';
import type { CallSite } from '../src/callGraph/callResolve';
import { rustHandler } from '../src/languages/rust';
import { extractRustCalls } from '../src/languages/rust/calls';
import type { FileCalls, Snapshot } from '../src/types';

// b593 (LG-3, Rust): Rust calls through the kit's calls collector; the judge (callResolve.ts) is unchanged.

const FILES: Record<string, string> = {
  'Cargo.toml': `[package]
name = "shop"
`,
  'src/lib.rs': `mod models;
pub mod util;
pub mod tax {
    pub fn vat(a: f64) -> f64 { a }
    pub fn exempt() -> f64 { 0.0 }
}

use crate::models::{Item as Line, Order};
use crate::util::helper;
use crate::util::fmt as f;
use std::collections::HashMap;
use tax::vat;

pub fn run(items: &Vec<Order>, w: &W) -> f64 {
    helper();
    let o = Order::new(1);
    o.total();
    let l = Line::new();
    l.price();
    crate::util::helper();
    util::fmt::pad(1);
    f::pad(2);
    tax::exempt();
    vat(2.0);
    models::Order::new(3);
    let m: HashMap<u32, u32> = HashMap::new();
    m.insert(1, 2);
    Vec::new();
    println!("{}", helper2());
    assert_eq!(Order::new(1).total(), 1.0);
    std::mem::drop(1);
    serde_json::to_string(&1);
    self::local();
    items[0].total();
    w.a();
    Order::missing();
    helper2().to_string();
    Some(1);
    let cb = |x: u32| x + 1;
    run2(helper2);
    0.0
}

fn run2(f: fn() -> u32) {}
fn uses_demo() { let keep = [helper]; run2(helper2); let local = 1; local; }
fn local() {}
fn helper2() -> u32 { 1 }

pub struct W { x: u32 }
impl W {
    fn a(&self) { self.b(); Self::c(); self.x.y(); helper2(); }
    fn b(&self) {}
    fn c() {}
}
trait Tr { fn p(&self); fn q(&self) { self.p(); } }

#[cfg(test)]
mod tests {
    use super::*;
    use super::local as l2;
    #[test]
    fn t() { local(); super::local(); l2(); assert_eq!(helper2(), 1); }
}
`,
  'src/models.rs': `pub struct Order { pub total: f64 }
pub struct Item;
impl Order {
    pub fn new(id: u32) -> Self { Order { total: 0.0 } }
    pub fn total(&self) -> f64 { self.total }
}
impl Item {
    pub fn new() -> Item { Item }
    pub fn price(&self) -> f64 { 1.0 }
}
`,
  'src/util/mod.rs': `pub mod fmt;
pub fn helper() {}
`,
  'src/util/fmt.rs': `use super::helper;
pub fn pad(a: u32) -> u32 { helper(); a }
`,
  // b1188: fns of inline mods are named by the mod path; a call is resolved by the module it is written in
  'src/nest.rs': `pub fn helper() -> u32 { 0 }
pub mod a {
    pub fn helper() -> u32 { 1 }
    pub fn go() { helper(); self::helper(); super::helper(); b::deep(); }
    pub mod b {
        use super::helper as h;
        pub fn deep() { super::helper(); h(); }
    }
}
use a::go as use_a;
pub fn top() { helper(); a::helper(); a::b::deep(); use_a(); }
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn t() { helper(); a::go(); }
}
`,
};

let repo: string;
let snapshot: Snapshot;
let sites: CallSite[];
beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-rscalls-'));
  for (const [f, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), text);
  }
  const config = loadConfig(repo, { languages: ['rust'] }, configOptsFor(repo));
  snapshot = runSnapshot({ repo, write: false, quiet: true, config: pickScanConfig(config), collectCalls: true });
  sites = callIndex(snapshot).sites;
});
afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

const fileCalls = (file: string): FileCalls => snapshot.calls!.find((c) => c.file === file)!;
const verdictText = (s: CallSite): string => (s.verdict.kind === 'edge' ? `edge ${s.verdict.file}#${s.verdict.name}` : s.verdict.kind);
const siteOf = (file: string, caller: string, callee: string | null, nth = 0): CallSite =>
  sites.filter((s) => s.file === file && s.caller === caller && s.callee === callee)[nth];

const L = 'src/lib.rs';

describe('Rust calls: the verdict table (judge unchanged)', () => {
  it.each([
    ['use of a function', L, 'run', 'helper', 'edge src/util/mod.rs#helper'],
    ['Type::new() of a used type', L, 'run', 'Order.new', 'edge src/models.rs#Order.new'],
    ['x.m() after let x = Type::new()', L, 'run', 'o.total', 'edge src/models.rs#Order.total'],
    ['Type::f() of a type used with `as`', L, 'run', 'Line.new', 'edge src/models.rs#Item.new'],
    ['x.m() after let x = Alias::new()', L, 'run', 'l.price', 'edge src/models.rs#Item.price'],
    ['crate::util::f() with no use', L, 'run', 'crate::util.helper', 'edge src/util/mod.rs#helper'],
    ['a::b::f() through `mod util;`', L, 'run', 'util::fmt.pad', 'edge src/util/fmt.rs#pad'],
    ['m::f() of a module used with `as`', L, 'run', 'f.pad', 'edge src/util/fmt.rs#pad'],
    ['m::f() of an inline module (b1188: named by its mod)', L, 'run', 'tax.exempt', 'edge src/lib.rs#tax.exempt'],
    ['use of a function of an inline module (b1188: the callee is its name)', L, 'run', 'tax.vat', 'edge src/lib.rs#tax.vat'],
    ['module::Type::f() written in full', L, 'run', 'models::Order.new', 'edge src/models.rs#Order.new'],
    ['an external type', L, 'run', 'HashMap.new', 'external'],
    ['a method of an external type', L, 'run', 'm.insert', 'unresolved'],
    ['a prelude type', L, 'run', 'Vec.new', 'external'],
    ['a prelude constructor', L, 'run', 'Some', 'external'],
    ['a call inside println!', L, 'run', 'helper2', 'edge src/lib.rs#helper2'],
    ['a call inside assert_eq!', L, 'run', 'Order.new', 'edge src/models.rs#Order.new'],
    ['std::a::f()', L, 'run', 'std::mem.drop', 'external'],
    ['an extern crate path', L, 'run', 'serde_json.to_string', 'external'],
    ['self::f() (b1188: written by the fn it reaches)', L, 'run', 'local', 'edge src/lib.rs#local'],
    ['x.m() with x: &Type (parameter)', L, 'run', 'w.a', 'edge src/lib.rs#W.a'],
    ['Type::missing(): no such function', L, 'run', 'Order.missing', 'unresolved'],
    ['a function passed on and then called by its own name', L, 'run', 'run2', 'edge src/lib.rs#run2'],
    ['self.m() in a method', L, 'W.a', 'this.b', 'edge src/lib.rs#W.b'],
    ['Self::f() in a method', L, 'W.a', 'this.c', 'edge src/lib.rs#W.c'],
    ['self.field.m(): three names', L, 'W.a', 'this.x.y', 'unresolved'],
    ['self.m() of a trait default method', L, 'Tr.q', 'this.p', 'edge src/lib.rs#Tr.p'],
    ['a call from a test module', L, 'tests.t', 'local', 'edge src/lib.rs#local'],
    ['super::f() from a test module (b1188: written by the fn it reaches)', L, 'tests.t', 'local', 'edge src/lib.rs#local', 1],
    ['use super::f as g; g() (b1188: written by the fn it reaches)', L, 'tests.t', 'local', 'edge src/lib.rs#local', 2],
    ['a call inside assert_eq! in a test', L, 'tests.t', 'helper2', 'edge src/lib.rs#helper2'],
    ['use super::helper', 'src/util/fmt.rs', 'pad', 'helper', 'edge src/util/mod.rs#helper'],
  ] as [string, string, string, string, string, number?][])('%s', (_label, file, caller, callee, verdict, nth = 0) => {
    const s = siteOf(file, caller, callee, nth);
    expect(s).toBeDefined();
    expect(verdictText(s)).toBe(verdict);
  });

  // b1188: before, every one of these reached the first plain `helper` / `deep` of the file (the mod path was dropped)
  const N = 'src/nest.rs';
  it.each([
    ['f() in a mod that has its own f', 'a.go', 'a.helper', `edge ${N}#a.helper`],
    ['self::f() in a mod', 'a.go', 'a.helper', `edge ${N}#a.helper`, 1],
    ['super::f() to the file (unresolved before: two `super` paths of the file clashed)', 'a.go', 'helper', `edge ${N}#helper`],
    ['m::f() of a child mod', 'a.go', 'a.b.deep', `edge ${N}#a.b.deep`],
    ['super::f() to the outer mod', 'a.b.deep', 'a.helper', `edge ${N}#a.helper`],
    ['use super::f as h; h() in a nested mod', 'a.b.deep', 'a.helper', `edge ${N}#a.helper`, 1],
    ['f() at file level is the file\'s own f', 'top', 'helper', `edge ${N}#helper`],
    ['m::f() from the file', 'top', 'a.helper', `edge ${N}#a.helper`],
    ['a::b::f() from the file: three names', 'top', 'a.b.deep', `edge ${N}#a.b.deep`],
    ['use a::f as g; g()', 'top', 'a.go', `edge ${N}#a.go`],
    ['f() in mod tests with use super::*: the file\'s f', 'tests.t', 'helper', `edge ${N}#helper`],
    ['m::f() in mod tests with use super::*', 'tests.t', 'a.go', `edge ${N}#a.go`],
  ] as [string, string, string, string, number?][])('b1188 %s', (_label, caller, callee, verdict, nth = 0) => {
    const s = siteOf(N, caller, callee, nth);
    expect(s).toBeDefined();
    expect(verdictText(s)).toBe(verdict);
  });

  it('b1188: a call into another file reaches a fn of its inline mod by the old plain name (alias)', () => {
    const elements = new Map(callIndex(snapshot).elements);
    const fc: FileCalls = { file: 'x.rs', calls: [{ caller: 'g', line: 1, callee: 'm.go' }], instances: [],
      bindings: [{ local: 'm', imported: '*', spec: 'crate::nest', target: N }] };
    expect(judge(fc, elements).map(verdictText)).toEqual([`edge ${N}#a.go`]);
  });

  it('a callee that is no name chain is a call with a null callee: unresolved', () => {
    const nulls = sites.filter((s) => s.file === L && s.caller === 'run' && s.callee === null);
    expect(nulls).toHaveLength(3);   // Order::new(1).total(), items[0].total(), helper2().to_string()
    expect(nulls.every((s) => s.verdict.kind === 'unresolved' && s.at === undefined)).toBe(true);
  });

  it('a macro invocation is no call: println!, assert_eq! and vec! themselves are never callees', () => {
    expect(sites.filter((s) => /println|assert_eq|vec/.test(s.callee ?? ''))).toEqual([]);
  });
});

describe('Rust calls: positions, bindings, instances', () => {
  const lineOf = (file: string, text: string): number => FILES[file].split('\n').findIndex((l) => l.includes(text)) + 1;

  it('at is the line and column of the called name (the last name)', () => {
    expect(siteOf(L, 'run', 'crate::util.helper').at).toEqual({ line: lineOf(L, 'crate::util::helper()'), column: 18 });
    expect(siteOf(L, 'run', 'o.total').at).toEqual({ line: lineOf(L, 'o.total()'), column: 7 });
    expect(siteOf(L, 'run', 'helper2').at).toEqual({ line: lineOf(L, 'println!'), column: 20 });
    expect(siteOf(L, 'W.a', 'this.b').at).toEqual({ line: lineOf(L, 'self.b()'), column: 24 });
  });

  it('bindings follow imports.ts specs; a path call and a `mod` get theirs; a builtin gets <builtin>', () => {
    const b = fileCalls(L).bindings.map((x) => `${x.local}=${x.imported}@${x.spec}${x.target ? '>' + x.target : ''}${x.external ? ' ext' : ''}${x.byResolver ? ' byResolver' : ''}`);
    expect(b).toEqual(expect.arrayContaining([
      'Line=Item@crate::models::Item>src/models.rs',
      'Order=Order@crate::models::Order>src/models.rs',
      'helper=helper@crate::util::helper>src/util/mod.rs',
      'f=*@crate::util::fmt>src/util/fmt.rs',
      'HashMap=HashMap@std::collections::HashMap ext',
      'vat=vat@tax::vat>src/lib.rs',
      'l2=local@self::local>src/lib.rs',
      'models=*@mod models>src/models.rs',
      'crate::util=*@crate::util>src/util/mod.rs byResolver',
      'models::Order=Order@models::Order>src/models.rs byResolver',
      'std::mem=*@std::mem ext byResolver',
      'Vec=Vec@<builtin> ext',
    ]));
  });

  it('a glob use brings no binding, and no extern-crate guess is made where one may have hidden a module', () => {
    const code = 'use a::*;\nuse b::{c, d::*};\nfn f() { x::y(); c(); }\n';
    const tree = rustHandler.parse(code, 'w.rs');
    const fc = extractRustCalls(tree, rustHandler.outline(tree, 'w.rs', code));
    expect(fc.bindings.map((x) => `${x.local}@${x.spec}`)).toEqual(['c@b::c']);
  });

  it('let x = Type::new(..), Type { .. }, `let x: Type`, a typed parameter; a name two types claim is left out', () => {
    const code = 'fn f(p: &mut P, q: Vec<Q>, s: Self) {\n  let a = A::new();\n  let b = B { x: 1 };\n  let c: C = make();\n  let d = D::build();\n  let e = E::default();\n  let e = F::new();\n}\n';
    const tree = rustHandler.parse(code, 'w.rs');
    expect(extractRustCalls(tree, rustHandler.outline(tree, 'w.rs', code)).instances).toEqual([
      { name: 'p', className: 'P' }, { name: 'a', className: 'A' }, { name: 'b', className: 'B' }, { name: 'c', className: 'C' },
    ]);
  });

  it('Self in an impl is the type of the impl', () => {
    const code = 'struct T;\nimpl T {\n  fn m(&self, o: &Self) { let x = Self::new(); x.go(); o.go(); }\n}\n';
    const tree = rustHandler.parse(code, 'w.rs');
    expect(extractRustCalls(tree, rustHandler.outline(tree, 'w.rs', code)).instances).toEqual([
      { name: 'o', className: 'T' }, { name: 'x', className: 'T' },
    ]);
  });
});

describe('Rust calls: calls inside macros', () => {
  const callsIn = (code: string): string[] => {
    const tree = rustHandler.parse(code, 'w.rs');
    return extractRustCalls(tree, rustHandler.outline(tree, 'w.rs', code)).calls.map((c) => `${c.caller}:${c.line}:${c.callee}`);
  };

  it('are read in the expression macros of std: paths, methods, nested brackets', () => {
    expect(callsIn('fn f() {\n  assert_eq!(a::b(1), x.len());\n  println!("{}", g(h(2)).k());\n  vec![Foo::new(); n()];\n  write!(out, "{}", self.name()).unwrap();\n}\n'))
      .toEqual(['f:2:a.b', 'f:2:x.len', 'f:3:g', 'f:3:h', 'f:3:null', 'f:4:Foo.new', 'f:4:n', 'f:5:null', 'f:5:this.name']);
  });

  it('are not read in a macro of the user or another crate, in a pattern macro, or in an attribute', () => {
    expect(callsIn('#[derive(Debug)]\n#[cfg(test)]\nfn f() {\n  mine!(a(1));\n  matches!(x, Some(_));\n  log::info!("{}", b(2));\n}\n')).toEqual([]);
  });

  it('the macro name itself, a tuple and a keyword before parentheses are no calls', () => {
    expect(callsIn('fn f() {\n  println!("{}", (a, b));\n  assert!(if x { 1 } else { 2 } == 1);\n}\n')).toEqual([]);
  });
});

describe('Rust calls: value uses', () => {
  const usesIn = (fc: FileCalls, key: 'uses' | 'ownUses'): string[] => (fc[key] ?? []).map((u) => `${u.name}@${u.line}:${u.column}`);
  const lineOf = (text: string): number => FILES[L].split('\n').findIndex((l) => l.includes(text)) + 1;

  it('an imported name passed as a value is a use; a callee, a path member and a shadowed name are not', () => {
    expect(usesIn(fileCalls(L), 'uses')).toEqual([`helper@${lineOf('let keep = [helper]')}:30`]);
  });

  it('an own function passed as a value is an ownUse; a call, a definition and a path member are not', () => {
    expect(usesIn(fileCalls(L), 'ownUses')).toEqual([`helper2@${lineOf('    run2(helper2);')}:10`, `helper2@${lineOf('fn uses_demo')}:44`]);
  });
});
