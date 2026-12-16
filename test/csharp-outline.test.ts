import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { extractCSharpOutline } from '../src/languages/csharp/outline';
import { csharpHandler } from '../src/languages/csharp';
import { loadQueryContext } from '../src/query/context';
import { findElements, outlineFile } from '../src/query/find';
import { showTarget } from '../src/query/show';

const parseCSharp = (code: string) => csharpHandler.parse(code, '');

const repo = path.join(__dirname, 'fixtures/csharpshop');
const order = 'Shop/Order.cs';
const catalog = 'Shop/Catalog.cs';
const read = (f: string) => fs.readFileSync(path.join(repo, f), 'utf8');

describe('csharp handler', () => {
  const code = read(order);
  const tree = parseCSharp(code);
  const outline = extractCSharpOutline(tree, order, code);
  const row = (name: string) => outline.elements.find((e) => e.name === name)!;

  it('parses both fixtures without error', () => {
    expect(tree.rootNode.hasError).toBe(false);
    expect(outline.parseError).toBe(false);
    expect(parseCSharp(read(catalog)).rootNode.hasError).toBe(false);
  });

  it('lists types and methods with kinds', () => {
    expect(outline.elements.map((e) => `${e.kind}:${e.name}`)).toEqual([
      'type:IPriced',
      'method:IPriced.Price',
      'class:Order',
      'method:Order.Id',
      'method:Order.Order',
      'method:Order.Price',
      'method:Order.Refund',
      'method:Order.IsFree',
      'class:Money',
      'class:Receipt',
      'type:Status',
      'class:Vat',
      'method:Vat.Of',
    ]);
    expect(row('IPriced')).toMatchObject({ startLine: 5, endLine: 8, lineCount: 4 });
  });

  it('lists a file-scoped namespace file with a nested type', () => {
    const c = read(catalog);
    const o = extractCSharpOutline(parseCSharp(c), catalog, c);
    expect(o.elements.map((e) => `${e.kind}:${e.name}`)).toEqual([
      'class:Item',
      'method:Item.Name',
      'method:Item.Label',
      'class:Dim',
      'method:Dim.Width',
    ]);
  });

  it('lists properties, events and event fields as methods (b569), also in #if blocks; fields and indexers stay out', () => {
    const c = 'class A {\n  public int P { get; set; }\n  public int Q => 1;\n  public event Action Changed;\n  public event Action E2 { add {} remove {} }\n  int field;\n  public int this[int i] => i;\n#if X\n  public int R { get; }\n#endif\n}\n';
    expect(extractCSharpOutline(parseCSharp(c), 'a.cs', c).elements.map((e) => e.name)).toEqual(['A', 'A.P', 'A.Q', 'A.Changed', 'A.E2', 'A.R']);
  });

  it('suffixes overloads and a name repeated across namespaces with #2', () => {
    const c = `namespace A { class Q { void Y() {} void Y(int x) {} } }
namespace B { class Q { void Z() {} } }
`;
    const names = extractCSharpOutline(parseCSharp(c), 'Dup.cs', c).elements.map((e) => e.name);
    expect(names).toEqual(['Q', 'Q.Y', 'Q.Y#2', 'Q#2', 'Q.Z']);
  });

  it('lists a C# 12 body-less type (`class Empty;`) that the grammar leaves in an ERROR node', () => {
    const at = (c: string) => extractCSharpOutline(parseCSharp(c), 'Empty.cs', c).elements.map((e) => `${e.kind}:${e.name}:${e.startLine}-${e.endLine}`);
    expect(at('class Empty;\n')).toEqual(['class:Empty:1-1']);
    expect(at('namespace N;\nclass Empty;\nclass Full { void M() {} }\n'))
      .toEqual(['class:Empty:2-2', 'class:Full:3-3', 'method:Full.M:3-3']);
    expect(at('namespace N\n{\n    class Before { void M() {} }\n    internal struct S;\n}\n'))
      .toEqual(['class:Before:3-3', 'method:Before.M:3-3', 'class:S:4-4']);
    expect(at('class Outer\n{\n    void M() {}\n    sealed class Inner : Base;\n}\n'))
      .toEqual(['class:Outer:1-5', 'method:Outer.M:3-3', 'class:Inner:4-4']);
    expect(at('class Point(int X, int Y);\n')).toEqual(['class:Point:1-1']);
  });

  it('walks into #if / #elif / #else blocks and lists every branch (b204)', () => {
    const c = `#if NET8
namespace N;
abstract class Top { void M() {} }
#endif
namespace B {
#if A
  class X { void P() {} }
#elif C
  class X { void P() {} }
#else
  class Y {
#if D
    void Q() {}
    class Inner {}
#endif
  }
#endif
}
`;
    expect(extractCSharpOutline(parseCSharp(c), 'If.cs', c).elements.map((e) => `${e.kind}:${e.name}:${e.startLine}-${e.endLine}`)).toEqual([
      'class:Top:3-3', 'method:Top.M:3-3',
      'class:X:7-7', 'method:X.P:7-7',
      'class:X#2:9-9', 'method:X.P#2:9-9',
      'class:Y:11-16', 'method:Y.Q:13-13', 'class:Inner:14-14',
    ]);
  });

  it('flags only NotImplementedException bodies as stubs', () => {
    expect(row('Order.Refund').stub).toBe('throws');
    expect(row('Order.Price').stub).toBeUndefined();
    expect(row('Order.IsFree').stub).toBeUndefined();
  });

  it('reads its using directive (resolution: csharp-imports.test.ts)', () => {
    expect(csharpHandler.imports(tree)).toEqual([{ spec: 'System', kind: 'import', line: 1 }]);
  });
});

describe('csharp find / outline / show', () => {
  const ctx = loadQueryContext(repo, { cli: { languages: ['csharp'] } });

  it('outlineFile nests methods under their class', () => {
    const out = outlineFile(ctx, order);
    const cls = out.elements.find((e) => e.name === 'Order')!;
    expect(cls.children!.map((c) => c.name)).toEqual(['Order.Id', 'Order.Order', 'Order.Price', 'Order.Refund', 'Order.IsFree']);
  });

  it('find locates a method and a type', () => {
    expect(findElements(ctx, { query: 'Order.Refund' }).results.map((r) => r.name)).toContain('Order.Refund');
    expect(findElements(ctx, { query: 'Receipt', kind: 'class' }).results[0]).toMatchObject({ name: 'Receipt' });
  });

  it('show returns the element lines', () => {
    expect(JSON.stringify(showTarget(ctx, `${order}#Vat.Of`))).toContain('amount * 0.2m');
  });
  describe('NUL bytes in C# (b1101)', () => {
    // The same spans as the file with each NUL turned into a space: the parse input is that
    // substitution, one character for one, and the outline is taken from the real source.
    const spans = (code: string) => {
      const tree = parseCSharp(code);
      const outline = extractCSharpOutline(tree, 'nul.cs', code);
      const nodes = tree.rootNode.descendantsOfType(['class_declaration', 'method_declaration', 'constructor_declaration']);
      return {
        parseError: outline.parseError,
        elements: outline.elements.map((e) => `${e.kind}:${e.name}:${e.startLine}-${e.endLine}`),
        nodes: nodes.map((n) => `${n.type}@${n.startIndex}:${n.startPosition.row}:${n.startPosition.column}-${n.endIndex}`),
      };
    };
    const sameAsSpace = (code: string) => {
      const got = spans(code);
      expect(got).toEqual(spans(code.replace(/\0/g, ' ')));
      expect(got.parseError).toBe(false);
      expect(got.elements.some((e) => e.startsWith('class:Alpha'))).toBe(true);
      return got;
    };

    it('a NUL in a // comment keeps the class and its method', () => {
      const code = 'using System; // a\0b\nnamespace Demo {\n  public class Alpha {\n    public int Run(int a) { return a; }\n  }\n}\n';
      expect(sameAsSpace(code).elements).toEqual(['class:Alpha:3-5', 'method:Alpha.Run:4-4']);
      expect(csharpHandler.imports(parseCSharp(code))).toEqual([{ spec: 'System', kind: 'import', line: 1 }]);
    });

    it('a NUL in a block comment, a doc comment, two NULs, or at the end of the file stays a normal outline', () => {
      sameAsSpace('class Alpha { /* a\0b */ public int Run(int a) { return a; } }\n');
      sameAsSpace('/// a\0b\nclass Alpha { public int Run(int a) { return a; } }\n');
      sameAsSpace('class Alpha { /* \0 */ public int Run() { return 1; } } // \0\n');
      sameAsSpace('class Alpha { public int Run() { return 1; } }\n\0');
    });

    it('a NUL inside a string literal does not crash; the parser sees a space and the outline matches', () => {
      const code = 'class Alpha { public string S() { return "a\0b"; } }\n';
      expect(sameAsSpace(code).elements).toEqual(['class:Alpha:1-1', 'method:Alpha.S:1-1']);
    });

    it('show keeps the NUL in the file text and the same element lines as the space file', () => {
      const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-b1101-')));
      const code = 'using System; // a\0b\nnamespace Demo {\n  public class Alpha {\n    public int Run(int a) { return a; }\n  }\n}\n';
      fs.writeFileSync(path.join(dir, 'nul.cs'), code);
      fs.writeFileSync(path.join(dir, 'space.cs'), code.replace(/\0/g, ' '));
      const scanned = loadQueryContext(dir, { cli: { languages: ['csharp'] } });
      const listed = outlineFile(scanned, 'nul.cs');
      const names = listed.elements.flatMap((e) => [e.name, ...(e.children ?? []).map((c) => c.name)]);
      expect(listed.parseError).toBe(false);
      expect(names).toEqual(expect.arrayContaining(['Alpha', 'Alpha.Run']));
      const nulShow = showTarget(scanned, 'nul.cs#Alpha.Run');
      const spaceShow = showTarget(scanned, 'space.cs#Alpha.Run');
      expect(nulShow.startLine).toBe(spaceShow.startLine);
      expect(nulShow.endLine).toBe(spaceShow.endLine);
      expect(nulShow.code).toEqual(spaceShow.code);
      expect(showTarget(scanned, 'nul.cs').code[0]).toBe('using System; // a\0b');
      fs.rmSync(dir, { recursive: true, force: true });
    });
  });
});
