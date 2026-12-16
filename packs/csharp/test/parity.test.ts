import * as fs from 'fs';
import * as path from 'path';
import { loadPackFromDir } from '../../../src/languages/packs/loader';
import { csharpHandler } from '../../../src/languages/csharp';
import { releaseTree } from '../../../src/languages/treesitter';
import { markTestCases } from '../../../src/languages/testCases';
import type { LanguageDescriptor } from '../../../src/languages/define';
import type { FileOutline } from '../../../src/types';

// LP-8b (b1062): the C# pack must give, for every C# file, what the built-in handler gives, byte for byte: the
// descriptor, the outline, the raw imports, each resolve result, the calls and the marked test cases. The test runner
// and the whole pipeline are compared in pack-only.test.ts (a run where the built-in csharp is not registered) and
// golden.test.ts. A change to one of the two copies without the other fails here.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const REPO = path.resolve(PROJECT, '..');
const FIXTURES = path.join(PROJECT, 'test', 'fixtures');

/** Folders that are a repo root for the resolver, with every .cs file in them (repo-relative, `/`). */
function csRoots(): { root: string; files: string[] }[] {
  const walk = (root: string, dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'bin' || e.name === 'obj' ? [] : walk(root, full);
    return e.name.endsWith('.cs') ? [path.relative(root, full).split(path.sep).join('/')] : [];
  });
  const roots = [path.join(FIXTURES, 'csharpshop'), path.join(FIXTURES, 'csharpcalls'), path.join(PACK, 'test', 'fixtures', 'extras')]
    .filter((r) => fs.existsSync(r));
  return roots.map((root) => ({ root, files: walk(root, root).sort() }));
}

/** C# that uses every construct the readers have a rule for (types, members, #if, usings, stubs, calls, instances, tests). */
const SYNTHETIC = `using System;
using System.Collections.Generic;
global using Shop.Models;
using static Shop.Services.Tax;
using Json = Newtonsoft.Json.JsonConvert;
using Alias = Shop.Models.Order;
using Missing.Thing;

namespace Shop.App.Deep
{
    using Services;

    public interface IPriced { decimal Price(); }
    public enum Status { Open, Paid }
    public record Receipt(int OrderId, decimal Total);
    public record struct Pt(int X);
    public struct Money { public decimal Amount; }
    public class Empty;
    public partial class Big { public void A() { } }
    public partial class Big { public void B() { } }

    public abstract class Base { public virtual void Hello() { } public Base(int x) { } }

    public class Checkout : Base, IPriced, IDisposable
    {
        private readonly IRepo _repo;
        private Order current = new Order();
        public int Id { get; set; }
        public string Name => Helper().ToString();
        public event EventHandler Changed;
        public event EventHandler Other { add { } remove { } }
        public int this[int i] => i;
        public Checkout(IRepo repo) : base(1) { _repo = repo; }
        public Checkout() : this(null) { }
        ~Checkout() { }
        public static Checkout operator +(Checkout a, Checkout b) => a;

        public decimal Price() { return Vat(2m); }
        public void Refund() { throw new NotImplementedException(); }
        public void Dispose() => throw new NotImplementedException("x");

        public void Run(Order o, string[] names, Alias al)
        {
            var a = new Order(1) { Id = 2 };
            Order b = new();
            Order c = (Order)o;
            var d = o as Order;
            var e = Make();
            a.Total(); b.Refund(); o.Total(); c.X(); d.Y(); e.Z();
            _repo.Save(a); this._repo.Save(b); this.Helper(); Helper(); base.Hello();
            Order.Make(2); Models.Order.Make(3); Shop.Models.Order.Make(4); Tax.Vat(1m);
            Console.WriteLine("x"); string.Join(",", names); Json.SerializeObject(a); al.Total();
            names.Select(n => n.Trim()).ToList();
            nameof(Run); var t = typeof(Order); var df = default(Order);
            int Local() => 1; Local();
            Func<int> f = () => 1; f();
            ((Order)o).Total(); new Order(5).Total(); o?.Total(); o!.Total();
            System.IO.File.ReadAllText("x"); Inner.Go(); Outer(); Unknown.Thing(); x.y.Z(); this.p.q.R();
            var big = new Big(); big.A(); big.B();
            foreach (Order q in orders) q.Total();
            foreach (var r in orders) r.Total();
            if (o is Order z) z.Total();
            using (var w = new System.IO.StringWriter()) { w.Flush(); }
            using var u = new Order(); u.Total();
            try { } catch (Exception ex) { ex.ToString(); }
            Action act = delegate { Helper(); };
            var q2 = from x in names where x.Length > 1 select x.Trim();
            Changed?.Invoke(this, null);
        }

#if FEATURE_X
        private void Helper() { }
        public int Extra { get; }
#else
        private int Helper() => 1;
#endif
        private static void Outer() { }
        private Order Make() => new Order();
        public class Inner { public static void Go() { Outer(); } }
    }
}

namespace Shop.Tests
{
    public class CheckoutTests
    {
        [Fact] public void A() { Assert.True(true); }
        [Theory, InlineData(1)] public void B(int i) { }
        [Xunit.Fact] public void C() { }
        [Test] public void D() { }
        [TestCase(1)] public void E(int i) { }
        [TestMethod] public void F() { }
        [DataTestMethod] public void G() { }
        [FactAttribute] public void H() { }
        [Trait("k", "v")] public void NotATest() { }
    }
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
    expect(pack.pack).toBe('@c4mp/lang-csharp@0.1.0');
    expect(csharpHandler.pack).toBeUndefined();
    const { pack: _tag, ...rest } = pack;
    const names = ['tests.total_doubles', 'a.b.c', 'plain', 'x (2)'];
    expect(shape(rest as LanguageDescriptor, names)).toEqual(shape(csharpHandler, names));
    expect(Object.keys(rest).sort()).toEqual(Object.keys(csharpHandler).sort());
    // the hooks the built-in has, the pack has (a function-valued field is the same name, not the same function)
    for (const key of Object.keys(csharpHandler) as (keyof LanguageDescriptor)[]) {
      expect(typeof pack[key]).toBe(typeof csharpHandler[key]);
    }
  });
});

describe('every C# file: outline, imports, resolve, calls, test cases', () => {
  const pack = loadPack();
  const roots = csRoots();
  const inputs: { name: string; root: string; file: string; code: string; files: string[] }[] = [];
  for (const r of roots) {
    for (const f of r.files) inputs.push({ name: `${path.basename(r.root)}/${f}`, root: r.root, file: f, code: fs.readFileSync(path.join(r.root, f), 'utf8'), files: r.files });
  }
  const home = roots.find((r) => path.basename(r.root) === 'csharpcalls')!;   // a repo with namespaces, partial types, a .csproj with a package and ImplicitUsings
  inputs.push({ name: 'synthetic', root: home.root, file: 'Services/Synthetic.cs', code: SYNTHETIC, files: [...home.files, 'Services/Synthetic.cs'] });
  inputs.push({ name: 'synthetic with CRLF and a tab', root: home.root, file: 'Services/Crlf.cs', code: SYNTHETIC.replace(/\n/g, '\r\n').replace('        public int Id', '\tpublic int Id'), files: [...home.files, 'Services/Crlf.cs'] });
  inputs.push({ name: 'syntax error', root: home.root, file: 'Services/Broken.cs', code: 'namespace A {\n class K : B, {\n  void f(: {\n   var x = [1,\n#if X\n class Z\n', files: home.files });
  inputs.push({ name: 'empty', root: home.root, file: 'Services/Empty.cs', code: '', files: home.files });

  it('has the files of the fixtures', () => {
    expect(inputs.length).toBeGreaterThanOrEqual(16);
    expect(inputs.map((i) => i.name)).toEqual(expect.arrayContaining(['csharpshop/Shop/Order.cs', 'csharpcalls/Program.cs', 'synthetic']));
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
      // the spec forms the resolver knows: the file's own usings, namespaces, a static type, an alias, and the `type T [@ ns]` specs of the calls
      const specs = [...new Set([...imports.map((x) => x.spec), 'System', 'System.Linq', 'Shop', 'Shop.Models', 'Shop.Services', 'Shop.Util', 'Tools', 'Newtonsoft.Json', 'static Shop.Services.Tax',
        'Json = Newtonsoft.Json.JsonConvert', 'global::Shop.Models', 'Nope.Nothing', 'Other', 'Microsoft.Extensions.Logging',
        'type Order', 'type Tax', 'type Tax @ Other', 'type Tax @ Other;Shop.Services', 'type Order @ *;Shop.Models', 'type File @ System.IO', 'type Console', 'type Big', 'type Nope', 'type Nope @ Nothing.Here', 'type Order @ ::'])];
      const resolved = specs.map((spec) => [spec, resolve(i.file, spec)]);
      return JSON.stringify({ outline, imports, calls, marked, cases: cases.elements.map((e) => `${e.kind} ${e.name}`), resolved }, null, 1);
    } finally {
      releaseTree(tree);
    }
  };

  it.each(inputs.map((i) => [i.name, i] as const))('%s', (_name, i) => {
    const a = run(csharpHandler, i);
    expect(run(pack, i)).toBe(a);
    expect(a.length).toBeGreaterThan(20);
  });

  it('the synthetic file reads as much as it should (the comparison is not empty)', () => {
    const i = inputs.find((x) => x.name === 'synthetic')!;
    const out = JSON.parse(run(pack, i));
    const names = out.outline.elements.map((e: { name: string }) => e.name);
    expect(names).toEqual(expect.arrayContaining(['IPriced', 'Status', 'Receipt', 'Pt', 'Money', 'Big', 'Big.A', 'Checkout', 'Checkout.Id', 'Checkout.Name', 'Checkout.Changed',
      'Checkout.Other', 'Checkout.Checkout', 'Checkout.Price', 'Checkout.Run', 'Checkout.Helper', 'Checkout.Extra', 'Inner', 'Inner.Go', 'CheckoutTests', 'CheckoutTests.A']));
    expect(out.outline.elements.some((e: { stub?: string }) => e.stub !== undefined)).toBe(true);
    expect(out.imports.length).toBeGreaterThan(6);
    expect(out.calls.calls.length).toBeGreaterThan(60);
    expect(out.calls.bindings.length).toBeGreaterThan(8);
    expect(out.calls.instances.length).toBeGreaterThan(5);
    const callees = out.calls.calls.map((c: { callee: string | null }) => c.callee);
    for (const want of ['this.Helper', 'Base.Hello', 'Order.Make', 'Tax.Vat', 'Order.Order', 'a.Total', '_repo.Save', 'Console.WriteLine', 'string.Join', 'this.Vat', null]) expect(callees).toContain(want);
    expect(callees).not.toContain('nameof');
        expect(out.marked).toBe(9);   // as the built-in marks them: the 8 attribute forms, and also `NotATest` (the built-in's mark regex reads it as a test; the pack must say the same)
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'unresolved')).toBe(true);
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'external')).toBe(true);
    expect(out.resolved.some(([, r]: [string, { status: string }]) => r.status === 'internal')).toBe(true);
    expect(out.resolved.find(([s]: [string]) => s === 'type Big')[1].targets).toEqual(['Models/Big2.cs', 'Models/Order.cs']);
  });

  it('the resolver reads the .csproj of the folder: a package and ImplicitUsings (calls only), and a global using of another file', () => {
    const i = inputs.find((x) => x.name === 'csharpcalls/Program.cs')!;
    const resolve = pack.createResolver(i.root, i.files);
    expect(resolve(i.file, 'Newtonsoft.Json.Linq')).toMatchObject({ status: 'external', pkg: 'Newtonsoft.Json' });
    expect(resolve('Services/Tax.cs', 'type File')).toMatchObject({ status: 'external', pkg: 'System' });
    expect(resolve('Services/Tax.cs', 'type Order')).toMatchObject({ status: 'internal', target: 'Models/Order.cs' });   // the global using of GlobalUsings.cs
  });
  it('a NUL in a comment gives the same outline as a space, built-in and pack (b1101)', () => {
    const home = roots.find((r) => path.basename(r.root) === 'csharpcalls')!;
    const samples = [
      'using System; // a\0b\nnamespace Demo {\n  public class Alpha {\n    public int Run(int a) { return a; }\n  }\n}\n',
      'class Alpha { /* a\0b */ public int Run(int a) { return a; } }\n',
      '/// a\0b\nclass Alpha { public int Run(int a) { return a; } }\n',
      'class Alpha { public string S() { return "a\0b"; } }\n',
      'class Alpha { /* \0 */ public int Run() { return 1; } } // \0\n',
      'class Alpha { public int Run() { return 1; } }\n\0',
    ];
    for (const code of samples) {
      const i = { name: 'nul', root: home.root, file: 'Services/Nul.cs', code, files: home.files };
      const builtIn = run(csharpHandler, i);
      expect(run(pack, i)).toBe(builtIn);
      const outlined = JSON.parse(builtIn).outline;
      expect(outlined.parseError).toBe(false);
      const space = JSON.parse(run(csharpHandler, { ...i, code: code.replace(/\0/g, ' ') })).outline;
      const pos = (o: { elements: { name: string; startLine: number; endLine: number }[] }) =>
        o.elements.map((e) => `${e.name}:${e.startLine}-${e.endLine}`);
      expect(pos(outlined)).toEqual(pos(space));
      expect(pos(outlined).some((n: string) => n.startsWith('Alpha'))).toBe(true);
    }
  });
});
