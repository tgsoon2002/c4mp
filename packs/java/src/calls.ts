import type { CalleeHit, CallRules, FileCalls, FileOutline, ImportBinding, PackageScope, PackHost, SyntaxNode, Tree, UseRules } from './kit';
import { importSpec, isStaticImport } from './imports';
import { hasModifier, membersOf } from './outline';
import { sourceSetOf, WILD_PREFIX } from './resolve';

// b596 (LG-6): Java calls through the kit's calls collector. The callee is written as a type-qualified name, `Type.method`,
// wherever the type can be PROVEN from the text of the file, because the call graph's judge looks a name up in the file or
// through the file's import bindings (it knows no receiver variables of Java, no `this` of an inner class, no inherited member):
//   m(x)               a method of the enclosing class (or of an outer class) -> `Cls.m`; a method inherited from the
//                      superclass of the enclosing class (declared in the file, or imported) -> `Super.m`; a statically
//                      imported method (`import static a.B.m;`, or the one `import static a.B.*;` of the file) -> `m`
//   this.m(x)          the enclosing class (anonymous class: its supertype) -> `Cls.m`, inherited -> `Super.m`
//   super.m(x)         the superclass -> `Super.m`
//   Type.m(x)          a static call; `Outer.Inner.m(x)` -> `Inner.m` (nested types are flat in the outline)
//   v.m(x)             `v` is a local variable, parameter, field (of this or an outer class) or `this.field` whose declared
//                      type is a plain name (`Foo`, `Foo<T>`, `a.b.Foo` -> Foo; `var x = new Foo()` -> Foo; a lambda parameter
//                      with a type): `Foo.m`; arrays, primitives, type variables, `var` without `new`, an untyped lambda
//                      parameter and pattern bindings other than `x instanceof Foo f` stay `v.m` (unresolved)
//   new Foo(x)         `Foo.Foo` (the constructor element); a class without a written constructor has no element
//   this(x) / super(x) `Cls.Cls` / `Super.Super`
//   ((Foo) o).m()  new Foo().m()  "s".trim()   typed by the cast, the creation and the literal (`String.trim`)
// An overload is chosen by the number of arguments (varargs: at least the fixed ones) among the methods of a class that is in
// THIS file, written with the outline's own name (`Cls.m#2`); a method of another file is `Type.m`, the first overload there.
// Through the imports: a single-type import binds the simple name to its file, a static import the method, a wildcard import
// asks the resolver (spec `wild:Foo@a.b.*`) which of its packages declares the type, the JDK types of java.lang (String,
// System, Math, the exceptions ...) and the roots `java`, `javax`, `jdk` are external. Lambdas and anonymous classes belong to
// the method around them (the call graph has no element for them); a call inside an anonymous class body sees that class's
// members first, then its supertype, then the outer classes.
// Not resolved (the verdict stays 'unresolved'): a call on a call result (`a.b().c()`), a field chain (`a.b.c()` with `a` a
// variable), a method of an interface a class implements, a method inherited through two files, a method reference
// (`Foo::bar` is a value use of Foo, not a call), a type nested in a class of ANOTHER file, a call inside generated code,
// reflection. A TOP-LEVEL type of the same package (b1130, `packageScope` below) is found by the judge without an import.

/** java.lang types and the package roots: a call that starts with one of them is external (spec '<builtin>'). */
const BUILTINS: ReadonlySet<string> = new Set([
  'java', 'javax', 'jdk',
  'Object', 'String', 'StringBuilder', 'StringBuffer', 'CharSequence', 'Math', 'StrictMath', 'System', 'Integer', 'Long', 'Short', 'Byte',
  'Double', 'Float', 'Boolean', 'Character', 'Number', 'Void', 'Thread', 'ThreadLocal', 'Runtime', 'Class', 'ClassLoader', 'Enum',
  'Iterable', 'Comparable', 'Runnable', 'AutoCloseable', 'Cloneable', 'StackTraceElement', 'SecurityManager', 'InheritableThreadLocal',
  'Throwable', 'Exception', 'RuntimeException', 'Error', 'AssertionError', 'OutOfMemoryError', 'StackOverflowError', 'LinkageError',
  'IllegalArgumentException', 'IllegalStateException', 'IllegalMonitorStateException', 'UnsupportedOperationException',
  'NullPointerException', 'IndexOutOfBoundsException', 'ArrayIndexOutOfBoundsException', 'StringIndexOutOfBoundsException',
  'ArrayStoreException', 'ClassCastException', 'ClassNotFoundException', 'CloneNotSupportedException', 'InterruptedException',
  'NumberFormatException', 'ArithmeticException', 'NegativeArraySizeException', 'SecurityException', 'ReflectiveOperationException',
  'NoSuchMethodException', 'NoSuchFieldException', 'InstantiationException', 'IllegalAccessException', 'ExceptionInInitializerError',
  'NoClassDefFoundError', 'VirtualMachineError', 'InternalError', 'UnsupportedClassVersionError', 'EnumConstantNotPresentException',
  'ProcessBuilder', 'StackWalker', 'Override', 'Deprecated', 'SuppressWarnings', 'FunctionalInterface', 'SafeVarargs',
]);

const TYPE_DECLS = ['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration', 'annotation_type_declaration'];
const SCOPE_CLASS_BODIES = new Set(['class_body', 'interface_body', 'enum_body', 'annotation_type_body']);
const NOT_VALUE = new Set(['import_declaration', 'package_declaration']);

const isComment = (n: SyntaxNode): boolean => n.type === 'line_comment' || n.type === 'block_comment';
const inField = (parent: SyntaxNode, field: string, child: SyntaxNode): boolean => parent.childForFieldName(field)?.startIndex === child.startIndex
  && parent.childForFieldName(field)?.endIndex === child.endIndex;

/** The simple type name a type node writes: `Foo`, `Foo<T>`, `a.b.Foo` (-> Foo), `@A Foo`; null for primitives, arrays, `var`, wildcards. */
export function typeName(t: SyntaxNode | null): string | null {
  if (!t) return null;
  switch (t.type) {
    case 'type_identifier': return t.text === 'var' ? null : t.text;
    case 'generic_type': return typeName(t.namedChildren.find((c) => c.type === 'type_identifier' || c.type === 'scoped_type_identifier') ?? null);
    case 'scoped_type_identifier': return t.namedChildren.filter((c) => c.type === 'type_identifier').pop()?.text ?? null;
    case 'annotated_type': return typeName(t.namedChildren.find((c) => c.type !== 'marker_annotation' && c.type !== 'annotation') ?? null);
    default: return null;
  }
}

/** A type as written: its simple name and the qualifier before it (`a.b` of `a.b.Foo`, `Outer` of `Outer.Inner`), null when bare. */
interface TypeRef { name: string; qualifier: string | null }

/** The type a type node writes, with its qualifier; null for primitives, arrays, `var`, wildcards. */
export function typeRef(t: SyntaxNode | null): TypeRef | null {
  const name = typeName(t);
  if (!name || !t) return null;
  let n: SyntaxNode | null = t;
  while (n && n.type !== 'scoped_type_identifier') {
    n = n.type === 'generic_type' ? n.namedChildren.find((c) => c.type === 'type_identifier' || c.type === 'scoped_type_identifier') ?? null
      : n.type === 'annotated_type' ? n.namedChildren.find((c) => c.type !== 'marker_annotation' && c.type !== 'annotation') ?? null : null;
  }
  if (!n) return { name, qualifier: null };
  const ids = n.text.replace(/\s+/g, '');
  const cut = ids.lastIndexOf('.');
  return { name, qualifier: cut > 0 ? ids.slice(0, cut) : null };
}

/** The node that carries the simple name `typeName` reads (the last identifier of a qualified type), for the position of a constructor call. */
function typeNameNode(t: SyntaxNode | null): SyntaxNode | null {
  if (!t) return null;
  if (t.type === 'type_identifier') return t;
  if (t.type === 'generic_type') return typeNameNode(t.namedChildren.find((c) => c.type === 'type_identifier' || c.type === 'scoped_type_identifier') ?? null);
  if (t.type === 'scoped_type_identifier') return t.namedChildren.filter((c) => c.type === 'type_identifier').pop() ?? null;
  if (t.type === 'annotated_type') return typeNameNode(t.namedChildren.find((c) => c.type !== 'marker_annotation' && c.type !== 'annotation') ?? null);
  return null;
}

/** The enclosing type scopes of a node, innermost first: a declared type, or an anonymous class body (name null, `superName` its supertype). */
interface TypeScope { node: SyntaxNode; body: SyntaxNode; name: string | null; superName: string | null }

function superOf(decl: SyntaxNode): string | null {
  if (decl.type === 'class_declaration') return typeName(decl.childForFieldName('superclass')?.namedChildren[0] ?? null);
  if (decl.type === 'interface_declaration') {
    const ext = decl.namedChildren.find((c) => c.type === 'extends_interfaces');
    return typeName(ext?.namedChildren.find((c) => c.type === 'type_list')?.namedChildren[0] ?? null);
  }
  return null;
}

function scopeOf(body: SyntaxNode): TypeScope | null {
  const parent = body.parent;
  if (!parent) return null;
  if (TYPE_DECLS.includes(parent.type)) return { node: parent, body, name: parent.childForFieldName('name')?.text ?? null, superName: superOf(parent) };
  if (parent.type === 'object_creation_expression') return { node: parent, body, name: null, superName: typeName(parent.childForFieldName('type')) };
  if (parent.type === 'enum_constant') return { node: parent, body, name: null, superName: null };
  return null;
}

/** The type scopes around `node`, innermost first (an enum's body is the `enum_body`, whose declaration node is the parent). */
function scopesAround(node: SyntaxNode): TypeScope[] {
  const out: TypeScope[] = [];
  for (let p = node.parent; p; p = p.parent) {
    if (!SCOPE_CLASS_BODIES.has(p.type)) continue;
    const scope = scopeOf(p);
    if (scope) out.push(scope);
  }
  return out;
}

/** The type parameters declared by the classes and methods around `node` (`<T extends X>`): a call on a `T` is no call on a type named T. */
function typeParametersAround(node: SyntaxNode): Set<string> {
  const names = new Set<string>();
  for (let p: SyntaxNode | null = node; p; p = p.parent) {
    const tp = p.namedChildren.find((c) => c.type === 'type_parameters');
    if (tp) for (const t of tp.namedChildren) if (t.type === 'type_parameter') { const id = t.namedChildren.find((c) => c.type === 'type_identifier'); if (id) names.add(id.text); }
  }
  return names;
}

/** Number of parameters of a method, and whether the last one is varargs. */
function arityOf(method: SyntaxNode): { count: number; varargs: boolean } {
  const params = method.childForFieldName('parameters')?.namedChildren.filter((c) => c.type === 'formal_parameter' || c.type === 'spread_parameter') ?? [];
  return { count: params.length, varargs: params.some((c) => c.type === 'spread_parameter') };
}

/** The member with the right number of arguments among same-named ones; else the first. */
function pickOverload(candidates: SyntaxNode[], args: number | null): SyntaxNode | null {
  if (candidates.length === 0) return null;
  if (args === null) return candidates[0];
  const exact = candidates.find((c) => { const a = arityOf(c); return !a.varargs && a.count === args; });
  if (exact) return exact;
  const spread = candidates.find((c) => { const a = arityOf(c); return a.varargs && args >= a.count - 1; });
  return spread ?? candidates[0];
}

const argCount = (call: SyntaxNode): number | null => {
  const list = call.childForFieldName('arguments');
  return list ? list.namedChildren.filter((c) => !isComment(c)).length : null;
};

/** A name's type as the file declares it: a type node, or `null` for "declared here, type unknown" (a lambda parameter, `var`). */
type Declared = { type: SyntaxNode | null; creation?: SyntaxNode | null };

/** The declaration of variable `name` visible at `use`: the nearest local, parameter or field; undefined when none is in the file. */
function findDeclaration(name: string, use: SyntaxNode): Declared | undefined {
  const fromDeclarators = (decl: SyntaxNode, typeField: SyntaxNode | null): Declared | undefined => {
    for (const d of decl.childrenForFieldName('declarator')) {
      if (d.childForFieldName('name')?.text !== name) continue;
      const value = d.childForFieldName('value');
      return typeField?.text === 'var' ? { type: null, creation: value?.type === 'object_creation_expression' ? value : null } : { type: typeField };
    }
    return undefined;
  };
  const inParams = (params: SyntaxNode | null): Declared | undefined => {
    for (const p of params?.namedChildren ?? []) {
      if (p.type === 'formal_parameter' && p.childForFieldName('name')?.text === name) return { type: p.childForFieldName('type') };
      if (p.type === 'spread_parameter' && p.namedChildren.some((c) => c.type === 'variable_declarator' && c.childForFieldName('name')?.text === name)) return { type: null };
      if (p.type === 'identifier' && p.text === name) return { type: null };
    }
    return undefined;
  };
  const patternIn = (root: SyntaxNode | null): Declared | undefined => {
    if (!root) return undefined;
    for (const i of root.descendantsOfType('instanceof_expression')) {
      if (i.childForFieldName('name')?.text === name) return { type: i.childForFieldName('right') };
    }
    return undefined;
  };
  for (let p: SyntaxNode | null = use.parent; p; p = p.parent) {
    switch (p.type) {
      case 'block': case 'constructor_body': case 'switch_block_statement_group': case 'switch_block': {
        for (const s of p.namedChildren.flatMap((c) => (c.type === 'switch_block_statement_group' ? c.namedChildren : [c]))) {
          if (s.startIndex >= use.startIndex) break;
          if (s.type === 'local_variable_declaration') { const d = fromDeclarators(s, s.childForFieldName('type')); if (d) return d; }
        }
        break;
      }
      case 'for_statement': {
        for (const s of p.childrenForFieldName('init')) {
          if (s.type === 'local_variable_declaration') { const d = fromDeclarators(s, s.childForFieldName('type')); if (d) return d; }
        }
        break;
      }
      case 'enhanced_for_statement':
        if (p.childForFieldName('name')?.text === name && !inField(p, 'value', use)) { const t = p.childForFieldName('type'); return { type: t?.text === 'var' ? null : t }; }
        break;
      case 'try_with_resources_statement':
        for (const r of p.childForFieldName('resources')?.namedChildren ?? []) {
          if (r.type === 'resource' && r.childForFieldName('name')?.text === name) { const t = r.childForFieldName('type'); return { type: t?.text === 'var' ? null : t }; }
        }
        break;
      case 'catch_clause': {
        const param = p.namedChildren.find((c) => c.type === 'catch_formal_parameter');
        if (param?.childForFieldName('name')?.text === name) {
          const types = param.namedChildren.find((c) => c.type === 'catch_type')?.namedChildren ?? [];
          return { type: types.length === 1 ? types[0] : null };
        }
        break;
      }
      case 'lambda_expression': { const d = inParams(p.childForFieldName('parameters')); if (d) return d; break; }
      case 'if_statement': case 'while_statement': case 'conditional_expression': case 'binary_expression': {
        const d = patternIn(p.childForFieldName('condition') ?? (p.type === 'binary_expression' ? p.childForFieldName('left') : null)); if (d) return d;
        break;
      }
      case 'method_declaration': case 'constructor_declaration': { const d = inParams(p.childForFieldName('parameters')); if (d) return d; break; }
      case 'class_body': case 'interface_body': case 'enum_body': case 'annotation_type_body': {
        for (const m of membersOf(p)) {
          if (m.type === 'field_declaration') { const d = fromDeclarators(m, m.childForFieldName('type')); if (d) return d; }
        }
        if (p.parent?.type === 'record_declaration') { const d = inParams(p.parent.childForFieldName('parameters')); if (d) return d; }
        break;
      }
      default: break;
    }
  }
  return undefined;
}

/** `(Foo) x`, `((Foo) x)`: the node an expression is, parentheses removed. */
function unwrap(e: SyntaxNode | null): SyntaxNode | null {
  let n = e;
  while (n?.type === 'parenthesized_expression' && n.namedChildren.length === 1) n = n.namedChildren[0];
  return n;
}

/** What a call's receiver is, as far as the text proves it. */
type Receiver =
  | { kind: 'none' }                                // unqualified
  | { kind: 'this' } | { kind: 'super' }
  | { kind: 'type'; name: string; qualifier?: string | null }   // a type's name: static call, or a variable/creation/cast/literal of that type
  | { kind: 'chain'; text: string }                 // a dotted name of a package or constant: `System.out`, `a.b.c`
  | { kind: 'unknown' };

const isConstantName = (s: string): boolean => /^[A-Z][A-Z0-9]*_[A-Z0-9_]*$/.test(s);
const looksLikeType = (s: string): boolean => /^[A-Z]/.test(s) && !isConstantName(s);

/** Value uses of names (collectNameUses): identifiers, not declarations, not the callee head of a call, not type positions. */
const USE_RULES: UseRules = {
  identifiers: ['identifier'],
  shadowed: (root, names) => {
    const out = new Map<string, [number, number][]>();
    const add = (id: SyntaxNode | null, scope: SyntaxNode | null): void => {
      if (!id || !scope || !names.has(id.text)) return;
      out.set(id.text, [...(out.get(id.text) ?? []), [scope.startIndex, scope.endIndex]]);
    };
    const around = (n: SyntaxNode, types: string[]): SyntaxNode | null => { let s: SyntaxNode | null = n.parent; while (s && !types.includes(s.type)) s = s.parent; return s; };
    for (const d of root.descendantsOfType('variable_declarator')) {
      const holder = d.parent;
      if (holder?.type === 'field_declaration') continue;
      add(d.childForFieldName('name'), holder?.type === 'spread_parameter' ? around(d, ['method_declaration', 'constructor_declaration', 'lambda_expression']) : around(d, ['block', 'constructor_body', 'for_statement', 'switch_block']));
    }
    for (const p of root.descendantsOfType(['formal_parameter', 'catch_formal_parameter', 'resource'])) {
      add(p.childForFieldName('name'), around(p, ['method_declaration', 'constructor_declaration', 'lambda_expression', 'catch_clause', 'try_with_resources_statement']));
    }
    for (const f of root.descendantsOfType('enhanced_for_statement')) add(f.childForFieldName('name'), f);
    return out;
  },
  declares: (id) => {
    const p = id.parent;
    if (!p) return false;
    switch (p.type) {
      case 'variable_declarator': case 'formal_parameter': case 'catch_formal_parameter': case 'resource': case 'enhanced_for_statement':
      case 'method_declaration': case 'constructor_declaration': case 'compact_constructor_declaration': case 'class_declaration':
      case 'enum_constant': case 'instanceof_expression': case 'labeled_statement': case 'element_value_pair': case 'annotation_type_element_declaration':
        return inField(p, 'name', id);
      case 'lambda_expression': return inField(p, 'parameters', id);
      case 'inferred_parameters': return true;
      case 'field_access': return inField(p, 'field', id);
      case 'method_invocation': return inField(p, 'name', id);
      case 'method_reference': return p.namedChildren.length > 1 && p.namedChildren[p.namedChildren.length - 1].startIndex === id.startIndex;
      default: return false;
    }
  },
  notValue: NOT_VALUE,
  extend: (chain) => {
    const p = chain.parent;
    return p?.type === 'field_access' && inField(p, 'object', chain) ? p : null;
  },
  chainName: (chain) => (/^[\w$.\s]+$/.test(chain.text) ? chain.text.replace(/\s+/g, '') : null),
  // `Foo.bar()`: the head of a call chain is part of the call, not a use; so is the name of a call
  isCallee: (chain) => {
    const p = chain.parent;
    return p?.type === 'method_invocation' && (inField(p, 'object', chain) || inField(p, 'name', chain));
  },
};

/** The simple name of a type's declaration: `Foo`, `a.b.Foo` -> Foo (single-type import) or null for a package. */
function lastSegment(spec: string): string { return spec.slice(spec.lastIndexOf('.') + 1); }

/**
 * The reader of one file, built per call: the callee rules need the file (declared classes, its imports, the outline's
 * element names), and note what the file used (type heads, unqualified names) for the bindings the collector asks last.
 */
function callRules(host: PackHost, tree: Tree, outline: FileOutline): CallRules {
  const root = tree.rootNode;
  const methodElements = outline.elements.filter((e) => e.kind === 'method' || e.kind === 'test');
  const classes = new Map<string, SyntaxNode[]>();
  for (const d of root.descendantsOfType(TYPE_DECLS)) {
    const n = d.childForFieldName('name')?.text;
    if (n) (classes.get(n) ?? classes.set(n, []).get(n)!).push(d);
  }

  // The file's imports: simple names a single-type import binds, static imports, and the wildcard packages.
  const singleTypes = new Map<string, string>();          // simple name -> spec
  const staticSingles = new Map<string, { cls: string; spec: string }>();   // method name -> class and spec
  const staticStars: { cls: string; spec: string }[] = [];
  const wildcards: string[] = [];
  for (const decl of root.children) {
    if (decl.type !== 'import_declaration') continue;
    const spec = importSpec(decl);
    if (!spec) continue;
    const star = spec.endsWith('.*');
    const base = star ? spec.slice(0, -2) : spec;
    if (isStaticImport(decl)) {
      if (star) staticStars.push({ cls: lastSegment(base), spec });
      else { const owner = base.slice(0, base.lastIndexOf('.')); staticSingles.set(lastSegment(base), { cls: lastSegment(owner), spec }); }
    } else if (star) wildcards.push(spec);
    else singleTypes.set(lastSegment(base), spec);
  }
  const typeHeads = new Map<string, string | null>();   // type names the calls were written against, with their qualifier (candidates for a binding)
  const starStaticNames = new Set<string>(); // unqualified method names the one static-star import may provide

  /** The outline's name of a method node of class `cls` (`Cls.m`, `Cls.m#2`, tests included). */
  const elementName = (cls: string, method: SyntaxNode): string => {
    const name = method.childForFieldName('name')?.text ?? cls;
    const line = method.startPosition.row + 1;
    const hit = methodElements.find((e) => e.startLine === line && (e.name === `${cls}.${name}` || e.name.startsWith(`${cls}.${name}#`)));
    return hit?.name ?? `${cls}.${name}`;
  };
  const membersNamed = (decl: SyntaxNode, name: string, ctor = false): SyntaxNode[] => {
    const body = decl.childForFieldName('body');
    return body ? membersOf(body).filter((m) => (ctor ? m.type === 'constructor_declaration' || m.type === 'compact_constructor_declaration'
      : m.type === 'method_declaration') && m.childForFieldName('name')?.text === name) : [];
  };

  /** `Type.m` for a method of type `cls` called with `args` arguments: the file's own overload name when `cls` is declared here, climbing its superclasses. */
  function memberOf(cls: string, m: string, args: number | null, ctor = false, depth = 0, qualifier: string | null = null): string {
    const decl = classes.get(cls)?.[0];
    if (!decl) { if (!typeHeads.has(cls)) typeHeads.set(cls, qualifier); return `${cls}.${m}`; }
    const hit = pickOverload(membersNamed(decl, m, ctor), args);
    if (hit) return elementName(cls, hit);
    const up = superOf(decl);
    if (!ctor && up && depth < 8) return memberOf(up, m, args, ctor, depth + 1);
    return `${cls}.${m}`;
  }

  /** True when class `cls` of this file, or a superclass declared here, has a method named `m`. */
  function inherits(cls: string, m: string, depth = 0): boolean {
    const decl = classes.get(cls)?.[0];
    if (!decl || depth > 8) return false;
    if (membersNamed(decl, m).length > 0) return true;
    const up = superOf(decl);
    return up !== null && inherits(up, m, depth + 1);
  }

  /** The type a receiver variable declares, or null: arrays, primitives, type variables and unprovable `var` are none. */
  function declaredType(name: string, use: SyntaxNode): TypeRef | null | undefined {
    const decl = findDeclaration(name, use);
    if (!decl) return undefined;
    const t = decl.creation ? typeRef(decl.creation.childForFieldName('type')) : typeRef(decl.type);
    return t && !typeParametersAround(use).has(t.name) ? t : null;
  }

  function receiverOf(call: SyntaxNode, obj: SyntaxNode | null): Receiver {
    const o = unwrap(obj);
    if (!o) return { kind: 'none' };
    switch (o.type) {
      case 'this': return { kind: 'this' };
      case 'super': return { kind: 'super' };
      case 'string_literal': return { kind: 'type', name: 'String' };
      case 'object_creation_expression': case 'cast_expression': { const t = typeRef(o.childForFieldName('type')); return t ? { kind: 'type', ...t } : { kind: 'unknown' }; }
      case 'identifier': {
        const t = declaredType(o.text, call);
        if (t === undefined) return looksLikeType(o.text) || /^[a-z]/.test(o.text) ? { kind: 'chain', text: o.text } : { kind: 'unknown' };
        return t ? { kind: 'type', ...t } : { kind: 'unknown' };
      }
      case 'field_access': {
        const inner = unwrap(o.childForFieldName('object'));
        const field = o.childForFieldName('field')?.text;
        if (inner?.type === 'this' && field) {   // this.field.m(): the field of the enclosing class
          const t = declaredType(field, o);
          return t ? { kind: 'type', ...t } : { kind: 'unknown' };
        }
        const text = chainText(o);
        if (text === null) return { kind: 'unknown' };
        const parts = text.split('.');
        // `Outer.Inner.m()` and `a.b.Foo.m()`: the last segment is a type (mixed case, the head no variable): its own name and qualifier
        const last = parts[parts.length - 1];
        if (parts.length >= 2 && /^[A-Z]\w*[a-z]\w*$/.test(last) && declaredType(parts[0], call) === undefined && (looksLikeType(parts[0]) || /^[a-z]/.test(parts[0]))) {
          return { kind: 'type', name: last, qualifier: parts.slice(0, -1).join('.') };
        }
        return { kind: 'chain', text };
      }
      default: return { kind: 'unknown' };
    }
  }

  /** `a.b.c` of identifiers and field accesses; null when anything else (a call, an index) is in the chain. */
  function chainText(n: SyntaxNode): string | null {
    if (n.type === 'identifier') return n.text;
    if (n.type === 'this') return 'this';
    if (n.type !== 'field_access') return null;
    const head = chainText(n.childForFieldName('object') ?? n);
    const field = n.childForFieldName('field');
    return head !== null && field ? `${head}.${field.text}` : null;
  }

  /** The supertype of the nearest enclosing scope that has one. */
  const superAround = (scopes: TypeScope[]): string | null => scopes.find((s) => s.superName)?.superName ?? null;

  function unqualified(call: SyntaxNode, m: string, args: number | null): string {
    const scopes = scopesAround(call);
    for (const s of scopes) {
      const decl = s.node;
      const own = TYPE_DECLS.includes(decl.type) ? membersNamed(decl, m) : membersOf(s.body).filter((x) => x.type === 'method_declaration' && x.childForFieldName('name')?.text === m);
      const hit = pickOverload(own, args);
      if (hit) return s.name ? elementName(s.name, hit) : `this.${m}`;   // a method of an anonymous class has no element
    }
    if (staticSingles.has(m)) return m;
    // an inherited method: a supertype declared in this file that has it, else the first supertype we cannot look into
    // (another file or a library; java.lang supertypes such as Thread or Object are skipped: their methods are not modelled)
    const supers = scopes.map((s) => s.superName).filter((n): n is string => !!n && !BUILTINS.has(n));
    const known = supers.find((n) => classes.has(n) && inherits(n, m));
    if (known) return memberOf(known, m, args);
    const opaque = supers.find((n) => !classes.has(n));
    if (opaque) return memberOf(opaque, m, args);
    if (staticStars.length === 1) starStaticNames.add(m);
    return m;
  }

  function calleeOf(call: SyntaxNode): CalleeHit {
    const none: CalleeHit = { name: null, nameNode: null, head: null };
    if (call.type === 'object_creation_expression') {
      const type = call.childForFieldName('type');
      const t = typeRef(type);
      const nameNode = typeNameNode(type);
      return t && nameNode ? { name: memberOf(t.name, t.name, argCount(call), true, 0, t.qualifier), nameNode, head: nameNode } : none;
    }
    if (call.type === 'explicit_constructor_invocation') {
      const ctor = call.childForFieldName('constructor');
      const scopes = scopesAround(call);
      const cls = ctor?.type === 'super' ? superAround(scopes.slice(0, 1)) : scopes[0]?.name ?? null;
      if (!ctor || !cls) return none;
      return { name: memberOf(cls, cls, argCount(call), true), nameNode: ctor, head: ctor };
    }
    const nameNode = call.childForFieldName('name');
    if (!nameNode) return none;
    const m = nameNode.text;
    const args = argCount(call);
    const hit = (name: string | null): CalleeHit => ({ name, nameNode, head: call.childForFieldName('object') ?? nameNode });
    const recv = receiverOf(call, call.childForFieldName('object'));
    switch (recv.kind) {
      case 'none': return hit(unqualified(call, m, args));
      case 'this': {
        const scopes = scopesAround(call);
        const s = scopes[0];
        if (!s) return hit(null);
        const own = pickOverload(TYPE_DECLS.includes(s.node.type) ? membersNamed(s.node, m) : membersOf(s.body).filter((x) => x.type === 'method_declaration' && x.childForFieldName('name')?.text === m), args);
        if (own) return hit(s.name ? elementName(s.name, own) : `this.${m}`);
        return hit(s.superName ? memberOf(s.superName, m, args) : s.name ? `${s.name}.${m}` : `this.${m}`);
      }
      case 'super': { const up = superAround(scopesAround(call).slice(0, 1)); return hit(up ? memberOf(up, m, args) : null); }
      case 'type': return hit(memberOf(recv.name, m, args, false, 0, recv.qualifier ?? null));
      case 'chain': {
        const parts = recv.text.split('.');
        if (parts.length === 1 && looksLikeType(parts[0])) return hit(memberOf(parts[0], m, args));   // `Util.helper(x)`
        if (BUILTINS.has(parts[0])) return hit(`${recv.text}.${m}`);                                    // `System.out.println`, `java.util.List.of`
        return hit(`${recv.text}.${m}`);
      }
      default: return hit(null);
    }
  }

  const rules: CallRules = {
    calls: ['method_invocation', 'object_creation_expression', 'explicit_constructor_invocation'],
    callee: calleeOf,
    receiver: () => false,
    instanceNodes: [],
    instance: () => null,
    bindings: () => bindings(),
    builtins: BUILTINS,
    uses: (r, names) => host.collectNameUses(r, names, USE_RULES),
  };

  /** The bindings the imports and the calls just read ask for (the collector calls this after the calls). */
  function bindings(): ImportBinding[] {
    const out: ImportBinding[] = [];
    for (const [local, spec] of singleTypes) out.push({ local, imported: local, spec });
    for (const [local, s] of staticSingles) out.push({ local, imported: `${s.cls}.${local}`, spec: s.spec });
    if (staticStars.length === 1) for (const name of starStaticNames) if (!staticSingles.has(name)) out.push({ local: name, imported: `${staticStars[0].cls}.${name}`, spec: staticStars[0].spec });
    for (const [name, qualifier] of typeHeads) {
      if (singleTypes.has(name) || classes.has(name) || BUILTINS.has(name)) continue;
      if (qualifier && /^[a-z]/.test(qualifier)) {   // `a.b.Foo`: written in full, the resolver reads it like an import
        out.push({ local: name, imported: name, spec: `${qualifier}.${name}`, byResolver: true });
        continue;
      }
      const owner = qualifier ? qualifier.split('.')[0] : name;   // `Outer.Inner`: the file that declares Inner is Outer's
      if (qualifier && singleTypes.has(owner)) out.push({ local: name, imported: name, spec: singleTypes.get(owner)! });
      else if (wildcards.length > 0 && !classes.has(owner)) out.push({ local: name, imported: name, spec: `${WILD_PREFIX}${owner}@${wildcards.join(',')}`, byResolver: true });
    }
    return out;
  }
  return rules;
}

/**
 * Call sites of one Java file through the kit's calls collector (see the header for what resolves). Also the import
 * bindings, the external bindings of the called java.lang names and the value uses of imported and own names. Owner: the
 * nearest method, constructor or test case of the outline (a lambda and an anonymous class belong to the method around
 * them), else MODULE_CALLER (a field initializer, a static block).
 */
export function createCalls(host: PackHost): (tree: Tree, outline: FileOutline) => FileCalls {
  return (tree, outline) => host.createCallsCollector(tree, outline, callRules(host, tree, outline), 'java-calls');
}

/**
 * b1130 (LG-2c): the package scope of a Java file: its package declaration within one module (the folder above
 * `src/<set>/java`, else the folder the package path hangs on, else the file's folder). A file of a source set other than
 * `main` (test, testFixtures ...) is hidden: main code never sees it, test code sees main and the other sets. The file offers
 * only the names of its TOP-LEVEL types (`types`): nested types are flat in the outline, so `Builder.build` of any class would
 * otherwise match a `Builder` nested in a stranger class. A wildcard or single-type import still wins in the judge.
 */
export function packageScope(tree: Tree, outline: FileOutline): PackageScope | null {
  const top = tree.rootNode.namedChildren;
  const pkgNode = top.find((c) => c.type === 'package_declaration');
  const pkg = pkgNode ? pkgNode.namedChildren.find((c) => c.type === 'scoped_identifier' || c.type === 'identifier')?.text ?? '' : '';
  const file = outline.file;
  const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
  const rel = pkg.replace(/\./g, '/');
  const layout = /^(.*?)\/?src\/[^/]+\/(?:java|kotlin|groovy|scala)\//.exec(file);
  const module = layout ? layout[1] : rel === '' ? dir : dir.endsWith(`/${rel}`) ? dir.slice(0, dir.length - rel.length - 1) : dir === rel ? '' : dir;
  const types = top.filter((c) => TYPE_DECLS.includes(c.type)).map((c) => c.childForFieldName('name')?.text).filter((n): n is string => !!n);
  if (types.length === 0) return null;
  return { key: `${module}\0${pkg}`, types, ...(sourceSetOf(file) !== 'main' && { hidden: true as const }) };
}
