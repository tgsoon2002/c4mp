import type { Tree, SyntaxNode } from '../../syntax';
import type { FileCalls, FileOutline, ImportBinding, InstanceBinding, PackageScope } from '../../types';
import { createCallsCollector } from '../treesitter';
import type { CalleeHit, CallRules } from '../treesitter';

// b594 (LG-4, Swift): Swift calls through the kit's calls collector; the judge (callGraph/callResolve.ts) is unchanged. It sees
// the shapes it knows: `f`, `Type.m`, `this.m`, `x.m` (x an instance of a known type), `Module.f`.
//
// What is a call: `f(..)`, `x.m(..)`, `T.m(..)`, `self.m(..)`, a trailing-closure call `f { }`, `T(..)` and `T<A>(..)` (a call of
// the initializer element `T.init`), `T.init(..)`, `self.init(..)`.
//
// How a callee is written (the outline names a method `Type.m`, an initializer `Type.init`; an extension's members are named by the
// extended type, a nested type is listed flat under its plain name):
//   `f(..)`                                   -> f        (a free function: this file, else the other files of the module: packageScope)
//   `m(..)` inside a type whose `T.m` the file declares                    -> this.m   (implicit self)
//   `self.m(..)`, `self.init(..)`             -> this.m / this.init
//   `self.p.m(..)` of a typed property p      -> p.m      (p an instance, like `p.m(..)` written without self)
//   `T.m(..)`, `A.B.m(..)`                    -> T.m / B.m (an upper-case name is a type; nested types are flat)
//   `T(..)`, `T<A>(..)`, `T.init(..)`, `A.B(..)` -> T.init / B.init
//   `x.m(..)`, `x?.m(..)`                     -> x.m      (x typed: `let x: T`, `let x = T(..)`, a parameter `x: T` / `x: T?`)
//   `Module.f(..)` after `import Module`      -> Module.f (bound to the files of its Package.swift target)
// A standard library or XCTest function or type (`print`, `max`, `Int(..)`, `XCTAssertEqual`) is external.
//
// Typed receivers: a name every declaration of which in the file agrees on one type; a name declared any other way (a closure
// parameter, `for x in`, `if let`, a tuple, `let x = f()`) is untyped.
//
// Not resolved (by design): `super.m()`, implicit member calls (`.foo()`), calls on call results and closures, protocol dispatch
// (a call through a protocol type reaches the protocol's requirement), methods inherited from a superclass or a protocol extension,
// a bare `m()` of a method declared in an extension in another file, a memberwise initializer (no `init` element), operators and
// subscripts, and a free function of another module called without the module name.

const CALL_TYPES = ['call_expression', 'constructor_expression'];
const TYPE_DECLS = new Set(['class_declaration', 'protocol_declaration']);
const UPPER = /^[A-Z]/;

/** Swift standard library, Foundation basics and XCTest names a call may use without a declaration in the repo: external. */
const BUILTINS: ReadonlySet<string> = new Set((
  'print debugPrint dump fatalError precondition preconditionFailure assert assertionFailure min max abs zip stride swap type ' +
  'repeatElement sequence numericCast unsafeBitCast unsafeDowncast withUnsafePointer withUnsafeMutablePointer withUnsafeBytes ' +
  'withUnsafeMutableBytes withExtendedLifetime withoutActuallyEscaping readLine autoreleasepool isKnownUniquelyReferenced ' +
  'withCheckedContinuation withCheckedThrowingContinuation withTaskGroup withThrowingTaskGroup MemoryLayout ' +
  'Int Int8 Int16 Int32 Int64 UInt UInt8 UInt16 UInt32 UInt64 Float Float32 Float64 Double Bool String Character Substring ' +
  'Array ArraySlice ContiguousArray Dictionary Set Optional Result Range ClosedRange Error Never Void AnyObject AnyHashable ' +
  'Data Date URL UUID Decimal NSString NSNumber NSError NSLock DispatchQueue Task Swift Foundation ' +
  'XCTAssert XCTAssertTrue XCTAssertFalse XCTAssertEqual XCTAssertNotEqual XCTAssertNil XCTAssertNotNil XCTAssertGreaterThan ' +
  'XCTAssertGreaterThanOrEqual XCTAssertLessThan XCTAssertLessThanOrEqual XCTAssertIdentical XCTAssertNotIdentical XCTAssertThrowsError ' +
  'XCTAssertNoThrow XCTAssertEqualObjects XCTFail XCTUnwrap XCTSkip XCTSkipIf XCTSkipUnless XCTExpectFailure'
).split(' '));

/** The plain name a written type stands for (`Shop.Cart` -> `Cart`, `Cart?` -> `Cart`); null for arrays, tuples, functions, builtins. */
function typeName(t: SyntaxNode | null): string | null {
  if (!t) return null;
  if (t.type === 'optional_type' || t.type === 'implicitly_unwrapped_type') return typeName(t.childForFieldName('wrapped') ?? t.namedChild(0));
  if (t.type === 'type_annotation') return typeName(t.childForFieldName('name') ?? t.namedChild(0));
  if (t.type !== 'user_type') return null;
  const ids = t.namedChildren.filter((c) => c.type === 'type_identifier');
  const last = ids[ids.length - 1]?.text;
  return last && !BUILTINS.has(last) && t.namedChildren.every((c) => c.type === 'type_identifier') ? last : null;
}

function createRules(root: SyntaxNode, outline: FileOutline): CallRules & { typed: Map<string, string> } {
  const names = new Set(outline.elements.map((e) => e.name));
  const functionsHere = new Set(outline.elements.filter((e) => e.kind === 'function').map((e) => e.name));
  const analysed = new Map<string, CalleeHit>();
  const none: CalleeHit = { name: null, nameNode: null, head: null };
  const hit = (name: string, nameNode: SyntaxNode, head: SyntaxNode = nameNode): CalleeHit => ({ name, nameNode, head });

  // -- typed names ------------------------------------------------------------------------------------------------------------
  /** The type a value is when provable: `T(..)`, `T<A>(..)`, `T.init(..)`, `A.B(..)` of a type that is no builtin. */
  function valueType(v: SyntaxNode | null): string | null {
    if (!v) return null;
    if (v.type === 'constructor_expression') return typeName(v.childForFieldName('constructed_type'));
    if (v.type !== 'call_expression') return null;
    const fn = v.namedChild(0);
    if (fn?.type === 'simple_identifier') return UPPER.test(fn.text) && !BUILTINS.has(fn.text) ? fn.text : null;
    const chain = fn?.type === 'navigation_expression' ? chainOf(fn) : null;
    if (!chain || chain.some((p) => p.type !== 'simple_identifier')) return null;
    const parts = chain.map((p) => p.text);
    const last = parts[parts.length - 1];
    const type = last === 'init' ? parts[parts.length - 2] : last;
    return type && UPPER.test(type) && parts.slice(0, -1).every((p) => UPPER.test(p)) && !BUILTINS.has(type) ? type : null;
  }

  const decls = new Map<string, { types: Set<string>; untyped: boolean }>();
  const note = (name: string, type: string | null): void => {
    const d = decls.get(name) ?? { types: new Set<string>(), untyped: false };
    if (type) d.types.add(type); else d.untyped = true;
    decls.set(name, d);
  };
  for (const n of root.descendantsOfType(['property_declaration', 'parameter', 'lambda_parameter', 'for_statement', 'if_statement', 'guard_statement', 'while_statement', 'catch_block', 'switch_entry'])) {
    if (n.type === 'parameter' || n.type === 'lambda_parameter') {
      const named = n.childrenForFieldName('name');
      const id = named.find((c) => c.type === 'simple_identifier');
      if (id) note(id.text, n.type === 'parameter' ? typeName(named.find((c) => c.type !== 'simple_identifier') ?? null) : null);
      continue;
    }
    if (n.type === 'property_declaration') {
      const pattern = n.childForFieldName('name');
      const bound = pattern?.childForFieldName('bound_identifier');
      if (bound) note(bound.text, typeName(n.namedChildren.find((c) => c.type === 'type_annotation') ?? null) ?? valueType(n.childForFieldName('value')));
      else if (pattern) for (const id of pattern.descendantsOfType('simple_identifier')) note(id.text, null);
      continue;
    }
    // bindings of `for`, `if let`, `guard let`, `while let`, `catch`, `case let`: untyped
    for (let i = 0; i < n.childCount; i++) {
      const c = n.child(i)!;
      const field = n.fieldNameForChild(i);
      if (field === 'bound_identifier' || field === 'item' || field === 'error') {
        for (const id of c.type === 'simple_identifier' ? [c] : c.descendantsOfType('simple_identifier')) note(id.text, null);
      }
    }
  }
  const typed = new Map<string, string>();
  for (const [name, d] of decls) if (!d.untyped && d.types.size === 1) typed.set(name, [...d.types][0]);

  // -- context ----------------------------------------------------------------------------------------------------------------
  /** The type a node sits in (an extension: the extended type), else null. */
  function enclosingType(n: SyntaxNode): string | null {
    for (let p = n.parent; p; p = p.parent) {
      if (!TYPE_DECLS.has(p.type)) continue;
      const nameNode = p.childForFieldName('name');
      if (p.childForFieldName('declaration_kind')?.text === 'extension') {
        const ids = nameNode?.namedChildren.filter((c) => c.type === 'type_identifier') ?? [];
        return ids.length > 0 ? ids[ids.length - 1].text : nameNode?.text ?? null;
      }
      return nameNode?.text ?? null;
    }
    return null;
  }

  /** `a.b.c` as its name nodes, head first (`self` / `super` included); null when a target is anything else. */
  function chainOf(nav: SyntaxNode): SyntaxNode[] | null {
    const out: SyntaxNode[] = [];
    let cur: SyntaxNode | null = nav;
    while (cur?.type === 'navigation_expression') {
      const suffix = cur.childForFieldName('suffix')?.childForFieldName('suffix');
      if (suffix?.type !== 'simple_identifier') return null;
      out.unshift(suffix);
      cur = cur.childForFieldName('target');
    }
    if (!cur || !['simple_identifier', 'self_expression', 'super_expression'].includes(cur.type)) return null;
    out.unshift(cur);
    return out;
  }

  // -- the calls --------------------------------------------------------------------------------------------------------------
  function bare(id: SyntaxNode, call: SyntaxNode): CalleeHit {
    const name = id.text;
    if (UPPER.test(name)) return BUILTINS.has(name) ? hit(name, id) : hit(`${name}.init`, id);
    const owner = enclosingType(call);
    if (owner && names.has(`${owner}.${name}`) && !functionsHere.has(name)) return hit(`this.${name}`, id);
    return hit(name, id);
  }

  function navigation(nav: SyntaxNode): CalleeHit {
    const chain = chainOf(nav);
    if (!chain) return none;
    const head = chain[0];
    const last = chain[chain.length - 1];
    const parts = chain.map((p) => p.text);
    if (head.type === 'super_expression') return none;
    if (head.type === 'self_expression') {
      if (parts.length === 2) return hit(`this.${parts[1]}`, last, head);
      if (parts.length === 3 && typed.has(parts[1])) return hit(`${parts[1]}.${parts[2]}`, last, chain[1]);
      return hit(['this', ...parts.slice(1)].join('.'), last, head);
    }
    if (UPPER.test(parts[0])) {
      // `A.B.m` / `A.B(..)` / `T.init(..)`: types are listed flat, so the last type name and the member
      const types = parts.filter((p) => UPPER.test(p));
      const allTypes = types.length === parts.length;
      const lastType = allTypes ? parts[parts.length - 1] : parts[parts.length - 2];
      if (!UPPER.test(lastType) || parts.slice(0, allTypes ? -1 : -2).some((p) => !UPPER.test(p))) return hit(parts.join('.'), last, head);
      if (allTypes) return BUILTINS.has(lastType) ? hit(lastType, last, last) : hit(`${lastType}.init`, last, last);
      // `Module.f` keeps its module (the import binding); `A.B.m` reads `B.m`
      return parts.length === 2 ? hit(parts.join('.'), last, head) : hit(`${lastType}.${parts[parts.length - 1]}`, last, chain[chain.length - 2]);
    }
    return hit(parts.join('.'), last, head);
  }

  function analyse(call: SyntaxNode): CalleeHit {
    if (call.type === 'constructor_expression') {
      const t = call.childForFieldName('constructed_type');
      const ids = t?.type === 'user_type' ? t.namedChildren.filter((c) => c.type === 'type_identifier') : [];
      const id = ids[ids.length - 1];
      if (!id) return none;
      return BUILTINS.has(id.text) ? hit(id.text, id) : hit(`${id.text}.init`, id);
    }
    const fn = call.namedChild(0);
    if (!fn) return none;
    if (fn.type === 'simple_identifier') return bare(fn, call);
    if (fn.type === 'navigation_expression') return navigation(fn);
    return none;
  }
  const key = (n: SyntaxNode): string => `${n.type}@${n.startIndex}-${n.endIndex}`;
  const calleeOf = (n: SyntaxNode): CalleeHit => {
    let h = analysed.get(key(n));
    if (!h) { h = analyse(n); analysed.set(key(n), h); }
    return h;
  };

  /** `import Module` (also `@testable`): the module's name, bound to its files by the import resolver. `import struct M.T` binds nothing. */
  function bindings(): ImportBinding[] {
    const out = new Map<string, ImportBinding>();
    for (const imp of root.descendantsOfType('import_declaration')) {
      if (imp.namedChildren.some((c) => c.type === 'import_kind') || imp.children.some((c) => ['struct', 'class', 'enum', 'protocol', 'func', 'var', 'let', 'typealias'].includes(c.type))) continue;
      const id = imp.namedChildren.find((c) => c.type === 'identifier');
      const parts = id?.namedChildren.filter((c) => c.type === 'simple_identifier') ?? [];
      if (parts.length !== 1) continue;
      const m = parts[0].text;
      if (!out.has(m)) out.set(m, { local: m, imported: '*', spec: m });
    }
    return [...out.values()];
  }

  return {
    calls: CALL_TYPES,
    callee: calleeOf,
    receiver: () => false,   // `this` is written by `analyse`
    instanceNodes: [],
    instance: () => null,
    bindings,
    builtins: BUILTINS,
    uses: () => [],
    typed,
  };
}

// SwiftPM's source roots (resolve.ts): the folder right below one of them is a target's folder.
const MODULE_ROOTS = new Set(['Sources', 'Source', 'src', 'srcs', 'Tests', 'Plugins']);

/**
 * b594: the module of a file, as a package scope (b1130): the files of one module see each other's names without an import. The
 * module is read from the path: the folder below a SwiftPM source root (`Sources/Shop/...` -> `Sources/Shop`, also under a
 * package folder: `swift/Sources/FlatBuffers`); else the file's own folder (an Xcode target, or a target with a `path:` outside
 * those roots: narrower than the real module, never wider). Package.swift is not read here.
 */
export function packageScope(_tree: Tree, outline: FileOutline): PackageScope | null {
  const parts = outline.file.split('/');
  for (let i = parts.length - 3; i >= 0; i--) {
    if (MODULE_ROOTS.has(parts[i])) return { key: parts.slice(0, i + 2).join('/') };
  }
  return { key: parts.slice(0, -1).join('/') };
}

/**
 * Call sites of one Swift file (b594) through the kit's calls collector: free functions, methods (`self.`, implicit self, typed
 * receivers, `Type.m`), initializers (`T(..)`, `T.init(..)`) and `Module.f`, with the module bindings and the typed receivers the
 * judge needs (see the header for how each is written). Owner: the nearest function or method of the outline, else MODULE_CALLER.
 */
export function extractSwiftCalls(tree: Tree, outline: FileOutline): FileCalls {
  const rules = createRules(tree.rootNode, outline);
  const result = createCallsCollector(tree, outline, rules, 'swift-calls');
  const instances: InstanceBinding[] = [...rules.typed].map(([name, className]) => ({ name, className }));
  return instances.length > 0 ? { ...result, instances: [...result.instances, ...instances] } : result;
}
