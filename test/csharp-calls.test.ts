import * as fs from 'fs';
import * as path from 'path';
import { runSnapshot } from '../src/pipeline';
import { loadConfig } from '../src/config';
import { configOptsFor, pickScanConfig } from '../src/outputs';
import { callIndex } from '../src/callGraph/callResolve';
import type { CallSite } from '../src/callGraph/callResolve';
import { csharpHandler } from '../src/languages/csharp';
import { extractCSharpCalls } from '../src/languages/csharp/calls';
import { attachTests } from '../src/c4/testAttach';
import type { FileCalls, Snapshot } from '../src/types';

// b593 (LG-3, C#): C# calls through the kit's calls collector; the judge (callResolve.ts) is unchanged.

const FIXTURE = path.join(__dirname, 'fixtures', 'csharpcalls');

let repo: string;
let snapshot: Snapshot;
let sites: CallSite[];
beforeAll(() => {
  repo = FIXTURE;
  const config = loadConfig(repo, { languages: ['csharp'] }, configOptsFor(repo));
  snapshot = runSnapshot({ repo, write: false, quiet: true, config: pickScanConfig(config), collectCalls: true });
  sites = callIndex(snapshot).sites;
});

const verdictText = (s: CallSite): string => (s.verdict.kind === 'edge' ? `edge ${s.verdict.file}#${s.verdict.name}` : s.verdict.kind);

const fileCalls = (file: string): FileCalls => snapshot.calls!.find((c) => c.file === file)!;
const siteOf = (file: string, caller: string, callee: string | null, nth = 0): CallSite =>
  sites.filter((s) => s.file === file && s.caller === caller && s.callee === callee)[nth];

const P = 'Program.cs';
const O = 'Models/Order.cs';

describe('C# calls: the verdict table (judge unchanged but for the targets of an instance type)', () => {
  it.each([
    ['x.M() after var x = new T(..)', P, 'Checkout.Run', 'a.Total', `edge ${O}#Order.Total`],
    ['x.M() after T x = new()', P, 'Checkout.Run', 'b.Refund', `edge ${O}#Order.Refund`],
    ['x.M() of a parameter', P, 'Checkout.Run', 'o.Total', `edge ${O}#Order.Total`],
    ['x.M() of a field typed by an interface', P, 'Checkout.Run', '_repo.Save', `edge ${O}#IRepo.Save`],
    ['x.M() of a field with an initializer', P, 'Checkout.Run', 'current.Total', `edge ${O}#Order.Total`],
    ['Type.M() of a type of a using namespace', P, 'Checkout.Run', 'Order.Make', `edge ${O}#Order.Make`],
    ['Type.M() of a type in the next namespace', P, 'Checkout.Run', 'Tax.Vat', 'edge Services/Tax.cs#Tax.Vat'],
    ['new T(..): the constructor of a type of another file', P, 'Checkout.Run', 'Order.Order', `edge ${O}#Order.Order`],
    ['new T(..) in a field initializer: <module>', P, '<module>', 'Order.Order', `edge ${O}#Order.Order`],
    ['this.M() and M() in a type that declares M', P, 'Checkout.Run', 'this.Helper', 'edge Program.cs#Checkout.Helper'],
    ['M() of an enclosing type from a nested type', P, 'Inner.Go', 'Checkout.Outer', 'edge Program.cs#Checkout.Outer'],
    ['Nested.M() of a type declared in the file', P, 'Checkout.Run', 'Inner.Go', 'edge Program.cs#Inner.Go'],
    ['base.M(): the first class of the base list', P, 'Checkout.Run', 'Base.Hello', 'edge Program.cs#Base.Hello'],
    [': base(): a base class without a constructor element', P, 'Checkout.Checkout', 'Base.Base', 'unresolved'],
    ['((T)x).M()', P, 'Checkout.Run', 'Order.Total', `edge ${O}#Order.Total`],
    ['x?.M() and x!.M()', P, 'Checkout.Run', 'o.Total', `edge ${O}#Order.Total`],
    ['a using alias to a NuGet type', P, 'Checkout.Run', 'Json.SerializeObject', 'external'],
    ['a type of System', P, 'Checkout.Run', 'Console.WriteLine', 'external'],
    ['a type written with its namespace under System', P, 'Checkout.Run', 'File.ReadAllText', 'external'],
    ['a predefined type', P, 'Checkout.Run', 'string.Join', 'external'],
    ['a type no file declares, with an external using in sight', P, 'Checkout.Run', 'Unknown.Thing', 'external'],
    ['an instance of a type held by a method result: unprovable', P, 'Checkout.Run', 'unknown.Go', 'unresolved'],
    ['x.M() of a partial type: the file of the type that has M', P, 'Checkout.Run', 'big.A', `edge ${O}#Big.A`],
    ['x.M() of a partial type: the other file', P, 'Checkout.Run', 'big.B', 'edge Models/Big2.cs#Big.B'],
    ['a call on a call result (LINQ)', P, 'Checkout.Run', 'names.Select', 'unresolved'],
    ['a call in a lambda body is owned by the method', P, 'Checkout.Run', 'n.Trim', 'unresolved'],
    ['this(..) initializer', O, 'Order.Order#2', 'Order.Order', `edge ${O}#Order.Order`],
    ['using static: M() of the static type', 'Services/Billing.cs', 'Billing.Pay', 'Vat', 'edge Services/Tax.cs#Tax.Vat'],
    ['a type of a `global using` of another file', 'Services/Billing.cs', 'Billing.Count', 'Order.Make', `edge ${O}#Order.Make`],
    ['a type of the ImplicitUsings of the .csproj', 'Services/Billing.cs', 'Billing.Count', 'File.Exists', 'external'],
    ['a method of the type beats using static', 'Services/Billing.cs', 'Billing.Pay', 'this.Helper', 'edge Services/Billing.cs#Billing.Helper'],
  ])('%s', (_label, file, caller, callee, verdict) => {
    const s = siteOf(file, caller, callee);
    expect(s).toBeDefined();
    expect(verdictText(s)).toBe(verdict);
  });

  it('a callee that is no name chain, a local function and a delegate variable are calls with a null callee: unresolved', () => {
    const nulls = sites.filter((s) => s.file === P && s.caller === 'Checkout.Run' && s.callee === null);
    expect(nulls).toHaveLength(3);   // names.Select(..).ToList(), Local(), f()
    expect(nulls.every((s) => s.verdict.kind === 'unresolved' && s.at === undefined)).toBe(true);
  });

  it('nameof, typeof and an attribute are no calls', () => {
    expect(sites.filter((s) => /nameof|typeof/.test(s.callee ?? ''))).toEqual([]);
    const code = 'class A { [Fact] [Trait("a", "b")] void M() { var n = nameof(M); var t = typeof(A); var d = default(A); var s = sizeof(int); } }\n';
    const tree = csharpHandler.parse(code, 'w.cs');
    expect(extractCSharpCalls(tree, csharpHandler.outline(tree, 'w.cs', code)).calls).toEqual([]);
  });

  it('a using that no type of the repo reaches: the same name in two namespaces is read in the namespaces the file sees', () => {
    expect(siteOf(P, 'Checkout.Run', 'Tax.Vat').verdict).toEqual({ kind: 'edge', file: 'Services/Tax.cs', name: 'Tax.Vat' });   // not Other/Tax.cs
  });
});

describe('C# calls: positions, bindings, instances', () => {
  const lineOf = (file: string, text: string): number => fs.readFileSync(path.join(FIXTURE, file), 'utf8').split('\n').findIndex((l) => l.includes(text)) + 1;

  it('at is the line and column of the called name (the last name); of a constructor, the type name', () => {
    expect(siteOf(P, 'Checkout.Run', 'Order.Make').at).toEqual({ line: lineOf(P, 'Order.Make(2)'), column: 19 });
    expect(siteOf(P, 'Checkout.Run', 'a.Total').at).toEqual({ line: lineOf(P, 'a.Total()'), column: 15 });
    expect(siteOf(P, 'Checkout.Run', 'Order.Order').at).toEqual({ line: lineOf(P, 'var a = new Order(1)'), column: 25 });
    expect(siteOf(P, 'Checkout.Run', 'Console.WriteLine').at).toEqual({ line: lineOf(P, 'Console.WriteLine'), column: 21 });
  });

  it('bindings: a type is asked from the resolver (byResolver) with the namespaces named; an alias is its directive; a builtin is <builtin>', () => {
    const b = fileCalls(P).bindings.map((x) => `${x.local}=${x.imported}@${x.spec}${x.target ? '>' + x.target : ''}${x.targets ? ' [' + x.targets.join(',') + ']' : ''}${x.external ? ' ext' : ''}${x.byResolver ? ' byResolver' : ''}`);
    expect(b).toEqual(expect.arrayContaining([
      'Order=Order@type Order @ *;Models;Shop.Models>Models/Order.cs byResolver',
      'Tax=Tax@type Tax>Services/Tax.cs byResolver',
      'Big=Big@type Big>Models/Big2.cs [Models/Big2.cs,Models/Order.cs] byResolver',
      'Console=Console@type Console ext byResolver',
      'File=File@type File @ System.IO ext byResolver',
      'IRepo=IRepo@type IRepo>Models/Order.cs byResolver',
      'Json=JsonConvert@Json = Newtonsoft.Json.JsonConvert ext',
      'string=string@<builtin> ext',
    ]));
    expect(fileCalls('Services/Billing.cs').bindings.map((x) => `${x.local}=${x.imported}@${x.spec}>${x.target ?? (x.external ? 'ext' : '-')}`)).toEqual([
      'Order=Order@type Order>Models/Order.cs', 'File=File@type File>ext', 'Vat=Tax.Vat@static Shop.Services.Tax>Services/Tax.cs',
    ]);
  });

  it('instances: var x = new T(), T x, fields, parameters; a name some declaration leaves untyped, or two types claim, is left out', () => {
    expect(fileCalls(P).instances.map((i) => `${i.name}:${i.className}`)).toEqual(expect.arrayContaining(['a:Order', 'b:Order', 'o:Order', '_repo:IRepo', 'current:Order', 'big:Big']));
    expect(fileCalls(P).instances.map((i) => i.name)).not.toContain('unknown');
    expect(fileCalls(P).instances.map((i) => i.name)).not.toContain('names');   // string[]: no class
  });
});

describe('C# calls: rules construct by construct', () => {
  const callsOf = (code: string): string[] => {
    const tree = csharpHandler.parse(code, 'w.cs');
    return extractCSharpCalls(tree, csharpHandler.outline(tree, 'w.cs', code)).calls.map((c) => `${c.caller}:${c.line}:${c.callee}`);
  };
  const instancesOf = (code: string): string[] => {
    const tree = csharpHandler.parse(code, 'w.cs');
    return extractCSharpCalls(tree, csharpHandler.outline(tree, 'w.cs', code)).instances.map((c) => `${c.name}:${c.className}`);
  };

  it('this, base, unqualified, static, generic method, null-conditional', () => {
    expect(callsOf('class A : B {\n  void M() {\n    this.X(); X<int>(1); base.Y(); Z(); A.S(); this.f.G(); a?.H(); (b as C).I(); new D().J(); new A.E(); typeof(F);\n  }\n  void X<T>(T t) {}\n  static void S() {}\n}\n'))
      .toEqual(['A.M:3:this.X', 'A.M:3:this.X', 'A.M:3:B.Y', 'A.M:3:this.Z', 'A.M:3:A.S', 'A.M:3:f.G', 'A.M:3:a.H', 'A.M:3:C.I', 'A.M:3:D.J', 'A.M:3:D.D', 'A.M:3:E.E']);
  });

  it('a fully written namespace names the type and its namespace; a member chain stays whole', () => {
    expect(callsOf('class A { void M() { N.O.T.Go(); x.y.Z(); this.p.q.R(); } }\n')).toEqual(['A.M:1:T.Go', 'A.M:1:x.y.Z', 'A.M:1:p.q.R']);
  });

  it('a local function, a lambda variable and a parameter delegate called by their name have no callee; a method of the same name elsewhere does', () => {
    expect(callsOf('class A {\n  void M(Action cb) { int L() => 1; L(); cb(); Q(); }\n  void N() { L(); }\n  void L() {}\n  void Q() {}\n}\n'))
      .toEqual(['A.M:2:null', 'A.M:2:null', 'A.M:2:this.Q', 'A.N:3:this.L']);
  });

  it('instances: a typed declaration, new, a cast, as; var of a call, an implicit lambda parameter and a deconstruction leave the name untyped', () => {
    expect(instancesOf('class A { B f; C P { get; } void M(D d, int n) { var e = new E(); var g = (G)o; var h = o as H; var i = Make(); K k = null; foreach (var x in xs) {} foreach (L l in ls) {} } }\n'))
      .toEqual(['f:B', 'P:C', 'd:D', 'e:E', 'g:G', 'h:H', 'k:K', 'l:L']);
    expect(instancesOf('class A { void M(B x) { var f = ys.Select(x => x); } }\n')).toEqual([]);   // `x` is also an untyped lambda parameter
    expect(instancesOf('class A { void M(B x) { X y = null; } void N() { Y y = null; } }\n')).toEqual(['x:B']);   // two classes claim y
  });

  it('`Color Color`: a property named like its type still reaches the static member of the type', () => {
    const code = 'class A { Status Status { get; } void M() { Status.Parse(); Status.Go(); } }\n';
    const tree = csharpHandler.parse(code, 'w.cs');
    const fc = extractCSharpCalls(tree, csharpHandler.outline(tree, 'w.cs', code));
    expect(fc.bindings.map((b) => b.local)).toEqual(['Status']);
  });

  it('the expression body of a property and an accessor own their calls (b569)', () => {
    expect(callsOf('class A {\n  int P => F();\n  int Q { get { return G(); } }\n  int F() => 1;\n  int G() => 1;\n}\n')).toEqual(['A.P:2:this.F', 'A.Q:3:this.G']);
  });

  it('a type the file declares is found in the file: no binding', () => {
    const code = 'class A { void M() { var b = new B(); b.Go(); B.S(); } }\nclass B { public void Go() {} public static void S() {} }\n';
    const tree = csharpHandler.parse(code, 'w.cs');
    const fc = extractCSharpCalls(tree, csharpHandler.outline(tree, 'w.cs', code));
    expect(fc.bindings).toEqual([]);
    expect(fc.instances).toEqual([{ name: 'b', className: 'B' }]);
  });
});

describe('C# calls: the test attachment goes by the calls ladder', () => {
  it('csharpshop: a case that goes through the helper `Make` reaches the constructor it calls (before: the component, by imports)', () => {
    const shop = path.join(__dirname, 'fixtures', 'csharpshop');
    const config = loadConfig(shop, { languages: ['csharp'] }, configOptsFor(shop));
    const snap = runSnapshot({ repo: shop, write: false, quiet: true, config: pickScanConfig(config), collectCalls: 'tests' });
    const ix = attachTests({ snapshot: snap, plan: null, ownership: null, tests: config.tests });
    expect([...ix.attachments.values()].map((a) => [a.testId, a.level, a.target, a.via, a.step])).toEqual(
      ['HasId', 'IsFree', 'Prices'].map((n) => [`Shop/OrderTests.cs#OrderTests.${n}`, 'element', 'Shop/Order.cs#Order.Order', 'calls', 'body']),
    );
  });
});
