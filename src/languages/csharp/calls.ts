import type { Tree, SyntaxNode } from '../../syntax';
import type { FileCalls, FileOutline, ImportBinding, InstanceBinding } from '../../types';
import { createCallsCollector } from '../treesitter';
import type { CalleeHit, CallRules } from '../treesitter';
import { directiveSpec } from './imports';

// b593 (LG-3): C# calls through the kit's calls collector; the judge (callGraph/callResolve.ts) sees the shapes it knows:
// `Type.M` (a type's method, static or through an instance), `this.M`, `x.M` (x a variable of a known type), `f`.
//
// What is a call: an `invocation_expression` (not `nameof(...)`), an object creation `new T(...)` (a call of the constructor
// element `T.T`), a target-typed `new(...)` whose declared type is written (`Order b = new();`) and a constructor initializer
// `: this(...)` / `: base(...)`. `typeof`, `default`, `sizeof`, an attribute and a delegate's `Invoke` written as a call of a
// variable are no calls of a method: the last is a call with a null callee.
//
// How a callee is written (the outline names a method `Type.M`, a constructor `Type.Type`, nested types flat):
//   `M()` in a type that declares M      -> this.M  (the innermost type; `Outer.M` when an enclosing type declares it)
//   `this.M()`                           -> this.M          `this.x.M()` -> x.M (x is a field: instance when its type is known)
//   `base.M()`                           -> Base.M          Base = the first entry of the base list of a class
//   `Type.M()`, `x.M()`, `(T)x).M()`, `new T().M()` -> Type.M, x.M, T.M, T.M
//   `A.B.Type.M()`                       -> Type.M with the namespace A.B named in the type binding
//   `new T(..)`, `new A.T(..)`            -> T.T
//   `M()` of a single `using static N.T` -> M (binding imported `T.M`, spec = the directive)
//   a local function, a delegate variable, `f(x)(y)`, `a.b().c()`, `items.Where(..).Select(..)` -> null callee
//
// Types: a type the file declares is found in the file. Any other type name a call or an instance needs gets a binding with spec
// `type T` (the resolver answers with every scanned file that declares T in a namespace the file sees: its own, the parents, its
// `using` namespaces, the `global using` lines of its project, the .csproj ImplicitUsings / `<Using Include>`, and the global one) or `type T @ A.B` for a qualified name; the pipeline asks the resolver (`byResolver`);
// none found but an external `using` (System, Microsoft, a NuGet package): external. An alias `using J = N.T;` binds J as T by the
// directive itself.
//
// Not resolved: extension methods (`x.Ext()`: the method is no member of x's type; written as a static call `Ext.M(x)` it resolves),
// methods inherited from a base class (except `base.M()`), a partial type's members that are in another file of the type (the
// call judge reads the first file of a type for an instance), calls on call results (LINQ chains), generic method type
// arguments, a class without an explicit constructor (`new T()` has no element `T.T`), a member of the types a lambda parameter or a `var` of a call
// result holds.

/** The predefined type keywords: `string.Join(..)`, `int.Parse(..)` need no using. */
const BUILTINS: ReadonlySet<string> = new Set([
  'string', 'int', 'uint', 'long', 'ulong', 'short', 'ushort', 'byte', 'sbyte', 'char', 'bool', 'decimal', 'double', 'float', 'object', 'nint', 'nuint',
]);

const TYPE_DECLS = new Set(['class_declaration', 'struct_declaration', 'record_declaration', 'record_struct_declaration', 'interface_declaration']);
const CLASS_LIKE = new Set(['class_declaration', 'record_declaration']);
const MEMBER_SCOPES = new Set(['method_declaration', 'constructor_declaration', 'destructor_declaration', 'accessor_declaration', 'operator_declaration', 'conversion_operator_declaration', 'property_declaration', 'indexer_declaration', 'event_declaration']);
const PREPROC_BLOCKS = new Set(['preproc_if', 'preproc_elif', 'preproc_else']);
const CALL_TYPES = ['invocation_expression', 'object_creation_expression', 'implicit_object_creation_expression', 'constructor_initializer'];
const INSTANCE_TYPES = ['variable_declarator', 'parameter', 'foreach_statement', 'catch_declaration', 'declaration_pattern', 'property_declaration'];
/** Node types that bind a name whose type this reader does not know. */
const UNTYPED_BINDERS = ['implicit_parameter', 'single_variable_designation'];

const upper = (s: string): boolean => /^\p{Lu}/u.test(s);

/** A written type: its plain name, the node of that name, and the namespace or outer type written before it (null: none). */
interface TypeRef { name: string; node: SyntaxNode; qualifier: string | null }

function typeRef(t: SyntaxNode | null): TypeRef | null {
  if (!t) return null;
  switch (t.type) {
    case 'identifier': return { name: t.text, node: t, qualifier: null };
    case 'generic_name': {
      const id = t.namedChildren.find((c) => c.type === 'identifier');
      return id ? { name: id.text, node: id, qualifier: null } : null;
    }
    case 'qualified_name': {
      const inner = typeRef(t.childForFieldName('name'));
      const q = t.childForFieldName('qualifier')?.text.replace(/\s+/g, '').replace(/^global::/, '') ?? null;
      return inner ? { ...inner, qualifier: q } : null;
    }
    case 'alias_qualified_name': return typeRef(t.childForFieldName('name'));
    case 'nullable_type': return typeRef(t.namedChild(0));
    default: return null;
  }
}

/** The name of a member access or invocation target: `M` or `M<T>`. */
function memberName(n: SyntaxNode | null): SyntaxNode | null {
  if (!n) return null;
  if (n.type === 'identifier') return n;
  if (n.type === 'generic_name') return n.namedChildren.find((c) => c.type === 'identifier') ?? null;
  return null;
}

/** The type declaration around a node, innermost first. */
function enclosingTypes(n: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  for (let p = n.parent; p; p = p.parent) if (TYPE_DECLS.has(p.type)) out.push(p);
  return out;
}

/** True when a type's body declares a method named `name` (also inside its #if blocks). */
function declaresMethod(body: SyntaxNode | null, name: string): boolean {
  if (!body) return false;
  return body.namedChildren.some((m) => (m.type === 'method_declaration' && m.childForFieldName('name')?.text === name) || (PREPROC_BLOCKS.has(m.type) && declaresMethod(m, name)));
}

/** The first entry of the base list of a class or record: its base class when it has one (an interface list gives a name too: unprovable). */
function baseClass(type: SyntaxNode): TypeRef | null {
  if (!CLASS_LIKE.has(type.type)) return null;
  const list = type.namedChildren.find((c) => c.type === 'base_list');
  return list ? typeRef(list.namedChild(0)?.type === 'primary_constructor_base_type' ? list.namedChild(0)!.namedChild(0) : list.namedChild(0)) : null;
}

/** True when a type's base list may name a base class (its first entry is not written like an interface, `IName`): it may inherit the method a call names. */
function inheritsClass(type: SyntaxNode): boolean {
  const list = type.namedChildren.find((c) => c.type === 'base_list');
  const first = list?.namedChild(0);
  if (!first) return false;
  const name = (first.type === 'primary_constructor_base_type' ? typeRef(first.namedChild(0)) : typeRef(first))?.name ?? '';
  return !/^I\p{Lu}/u.test(name);
}

/** What a call needs bound: a type (by its name, with the namespaces written before it), an alias, or the single `using static`. */
type Need = { kind: 'type'; name: string; ns: string | null } | { kind: 'alias'; name: string } | { kind: 'static'; member: string };

interface Analysis { hit: CalleeHit; needs: Need[] }

/** The calls of one file, built per file: the rules close over the outline and the tree's declarations. */
function createRules(root: SyntaxNode, outline: FileOutline): CallRules {
  const declaredHere = new Set(outline.elements.filter((e) => e.kind === 'class' || e.kind === 'type').map((e) => e.name));
  const analysed = new Map<string, Analysis>();
  const scopeNames = new Map<string, Set<string>>();   // member -> the names it declares (parameters, locals, local functions)

  // -- declared names: the variables, parameters, fields and properties of the file; the class each is declared as -------------
  let decls: Map<string, { classes: Set<string>; untyped: boolean }> | null = null;
  const declarations = (): Map<string, { classes: Set<string>; untyped: boolean }> => {
    if (decls) return decls;
    decls = new Map();
    const note = (name: string, cls: string | null): void => {
      const d = decls!.get(name) ?? { classes: new Set<string>(), untyped: false };
      if (cls === null) d.untyped = true; else d.classes.add(cls);
      decls!.set(name, d);
    };
    for (const n of root.descendantsOfType([...INSTANCE_TYPES, ...UNTYPED_BINDERS])) {
      if (n.type === 'implicit_parameter') { note(n.text, null); continue; }
      if (n.type === 'single_variable_designation') { note(n.text, null); continue; }
      const d = declaredInstance(n);
      if (d) note(d.name, d.className);
    }
    return decls;
  };

  /** The name a declaring node binds and the class it is declared as (null: not known). */
  function declaredInstance(n: SyntaxNode): { name: string; className: string | null } | null {
    switch (n.type) {
      case 'variable_declarator': {
        const name = n.childForFieldName('name')?.text;
        if (!name) return null;
        const type = n.parent?.type === 'variable_declaration' ? n.parent.childForFieldName('type') : null;
        const written = type && type.type !== 'implicit_type' ? typeRef(type)?.name ?? null : null;
        if (written || (type && type.type !== 'implicit_type')) return { name, className: written };
        const kids = n.namedChildren.filter((c) => c.type !== 'bracketed_argument_list');
        return { name, className: kids.length > 1 ? valueClass(kids[kids.length - 1]) : null };
      }
      case 'parameter': case 'catch_declaration': case 'declaration_pattern': case 'property_declaration': {
        const name = n.childForFieldName('name')?.text;
        return name ? { name, className: typeRef(n.childForFieldName('type'))?.name ?? null } : null;
      }
      case 'foreach_statement': {
        const left = n.childForFieldName('left');
        const type = n.childForFieldName('type');
        if (left?.type !== 'identifier') return null;
        return { name: left.text, className: type && type.type !== 'implicit_type' ? typeRef(type)?.name ?? null : null };
      }
      default: return null;
    }
  }

  /** The class of a value: `new T(..)`, `(T)x`, `x as T`; null for anything else. */
  function valueClass(v: SyntaxNode | null): string | null {
    if (!v) return null;
    if (v.type === 'object_creation_expression') return typeRef(v.childForFieldName('type'))?.name ?? null;
    if (v.type === 'cast_expression') return typeRef(v.childForFieldName('type'))?.name ?? null;
    if (v.type === 'as_expression') return typeRef(v.childForFieldName('right'))?.name ?? null;
    if (v.type === 'parenthesized_expression') return valueClass(v.namedChild(0));
    return null;
  }

  /** True when `name` is the name of a variable, parameter, field or property somewhere in the file. */
  const isVariable = (name: string): boolean => declarations().has(name);

  /** True when `name` is declared as a variable, parameter or local function inside the member around `n`, or as a field or property of its type with no method of that name. */
  function shadowed(n: SyntaxNode, name: string): boolean {
    let scope: SyntaxNode | null = n.parent;
    while (scope && !MEMBER_SCOPES.has(scope.type)) scope = scope.parent;
    const within = scope ?? root;
    const scopeKey = `${within.type}@${within.startIndex}`;
    let names = scopeNames.get(scopeKey);
    if (!names) {
      names = new Set();
      for (const d of within.descendantsOfType(['parameter', 'implicit_parameter', 'variable_declarator', 'local_function_statement', 'foreach_statement', 'catch_declaration', 'declaration_pattern', 'single_variable_designation'])) {
        const own = d.type === 'implicit_parameter' || d.type === 'single_variable_designation' ? d.text : d.type === 'foreach_statement' ? d.childForFieldName('left')?.text : d.childForFieldName('name')?.text;
        if (own) names.add(own);
      }
      scopeNames.set(scopeKey, names);
    }
    if (names.has(name)) return true;
    for (const t of enclosingTypes(n)) {
      const body = t.childForFieldName('body');
      if (declaresMethod(body, name)) return false;
      for (const m of body?.namedChildren ?? []) {
        if (m.type === 'property_declaration' && m.childForFieldName('name')?.text === name) return true;
        if (m.type === 'field_declaration' || m.type === 'event_field_declaration') {
          if (m.descendantsOfType('variable_declarator').some((v) => v.childForFieldName('name')?.text === name)) return true;
        }
      }
    }
    return false;
  }

  /** The single `using static` directive of the file (null when none or several). */
  const staticUsing = (): string | null => {
    const specs = root.descendantsOfType('using_directive').map(directiveSpec).filter((s) => s.startsWith('static '));
    return specs.length === 1 ? specs[0] : null;
  };

  // -- the receiver of a member access -----------------------------------------------------------------------------------------

  /** The names of a receiver chain (`a.b.c`; `this` and `base` as written); `typed` when the first is a type (`new T()`, `(T)x`); null for anything else. */
  interface Chain { names: string[]; typed: TypeRef | null }
  function chainOf(e: SyntaxNode | null): Chain | null {
    if (!e) return null;
    switch (e.type) {
      case 'identifier': return { names: [e.text], typed: null };
      case 'generic_name': { const id = memberName(e); return id ? { names: [id.text], typed: null } : null; }
      case 'predefined_type': return { names: [e.text], typed: null };
      case 'this': case 'base': return { names: [e.type], typed: null };
      case 'member_access_expression': {
        const inner = chainOf(e.childForFieldName('expression'));
        const name = memberName(e.childForFieldName('name'));
        return inner && name && !inner.typed ? { names: [...inner.names, name.text], typed: null } : null;
      }
      case 'postfix_unary_expression': return chainOf(e.namedChild(0));
      case 'parenthesized_expression': {
        const inner = e.namedChild(0);
        if (inner && (inner.type === 'as_expression' || inner.type === 'cast_expression')) {
          const t = typeRef(inner.childForFieldName(inner.type === 'as_expression' ? 'right' : 'type'));
          return t ? { names: [t.name], typed: t } : null;
        }
        return chainOf(inner);
      }
      case 'object_creation_expression': {
        const t = typeRef(e.childForFieldName('type'));
        return t ? { names: [t.name], typed: t } : null;
      }
      default:
        if (e.text === 'this' || e.text === 'base') return { names: [e.text], typed: null };
        return null;
    }
  }

  /** The type of a type name that needs binding, or null when the file declares it or it is a keyword. */
  const needType = (t: TypeRef): Need[] => (declaredHere.has(t.name) ? [] : [{ kind: 'type', name: t.name, ns: t.qualifier }]);

  const none: CalleeHit = { name: null, nameNode: null, head: null };

  /** `new T(..)` and friends: the constructor `T.T` of a type written as `t`. */
  function constructorOf(t: TypeRef | null, head: SyntaxNode): Analysis {
    return t ? { hit: { name: `${t.name}.${t.name}`, nameNode: t.node, head }, needs: needType(t) } : { hit: none, needs: [] };
  }

  function analyse(call: SyntaxNode): Analysis {
    switch (call.type) {
      case 'object_creation_expression': {
        const t = call.childForFieldName('type');
        return constructorOf(typeRef(t), t ?? call);
      }
      case 'implicit_object_creation_expression': {
        // `Order b = new();`: the declared type is the type created
        const decl = call.parent?.type === 'variable_declarator' && call.parent.parent?.type === 'variable_declaration' ? call.parent.parent : null;
        const t = decl?.childForFieldName('type');
        return t && t.type !== 'implicit_type' ? constructorOf(typeRef(t), t) : { hit: none, needs: [] };
      }
      case 'constructor_initializer': {
        const type = enclosingTypes(call)[0];
        if (!type) return { hit: none, needs: [] };
        const isBase = call.children.some((c) => c.type === 'base');
        const target = isBase ? baseClass(type) : { name: type.childForFieldName('name')?.text ?? '', node: type.childForFieldName('name') ?? call, qualifier: null };
        return target && target.name ? constructorOf(target, call) : { hit: none, needs: [] };
      }
      default:
        return analyseInvocation(call);
    }
  }

  function analyseInvocation(call: SyntaxNode): Analysis {
    let fn = call.childForFieldName('function');
    let receiver: SyntaxNode | null = null;
    let nameNode: SyntaxNode | null;
    if (fn?.type === 'member_access_expression') {
      receiver = fn.childForFieldName('expression');
      nameNode = memberName(fn.childForFieldName('name'));
    } else if (fn?.type === 'conditional_access_expression') {
      // `o?.M(..)`: the receiver is the condition, the name sits in the member binding
      const binding = fn.namedChildren.find((c) => c.type === 'member_binding_expression') ?? null;
      receiver = fn.childForFieldName('condition');
      nameNode = memberName(binding?.childForFieldName('name') ?? null);
      if (!binding || fn.namedChildren.filter((c) => c.type === 'member_binding_expression').length !== 1) nameNode = null;
    } else {
      nameNode = memberName(fn);
      fn = null;
    }
    if (!nameNode) return { hit: none, needs: [] };
    const method = nameNode.text;

    if (!receiver) return unqualified(call, method, nameNode);
    const chain = chainOf(receiver);
    if (!chain) return { hit: none, needs: [] };
    const names = [...chain.names, method];
    const head = receiver;
    const hit = (name: string): CalleeHit => ({ name, nameNode, head });

    if (chain.typed) return { hit: hit(`${chain.typed.name}.${method}`), needs: needType(chain.typed) };
    const first = names[0];
    if (first === 'this') {
      if (names.length === 2) return { hit: hit(`this.${method}`), needs: [] };
      return { hit: hit(names.slice(1).join('.')), needs: [] };   // `this.x.M`: x is a field
    }
    if (first === 'base') {
      const type = enclosingTypes(call)[0];
      const base = type && names.length === 2 ? baseClass(type) : null;
      return base ? { hit: hit(`${base.name}.${method}`), needs: needType(base) } : { hit: none, needs: [] };
    }
    if (names.length === 2) return { hit: hit(names.join('.')), needs: headNeeds(first) };
    // a longer chain: a namespace and a type written before the method (`A.B.Type.M`), or a member chain (`x.a.M`)
    const qualifiers = names.slice(0, -1);
    const type = qualifiers[qualifiers.length - 1];
    if (declaredHere.has(type) && qualifiers.every(upper)) return { hit: hit(`${type}.${method}`), needs: [] };   // `Outer.Inner.M`
    if (!isVariable(first) && qualifiers.every(upper)) {
      return { hit: hit(`${type}.${method}`), needs: [{ kind: 'type', name: type, ns: qualifiers.slice(0, -1).join('.') }] };
    }
    return { hit: hit(names.join('.')), needs: [] };
  }

  /** What a call `H.M()` needs bound for its head: an alias, or a type name (not a variable, unless it is the type of the same name: `Color Color`). */
  function headNeeds(h: string): Need[] {
    if (BUILTINS.has(h) || declaredHere.has(h)) return [];
    if (aliases().has(h)) return [{ kind: 'alias', name: h }];
    const d = declarations().get(h);
    if (!upper(h) || (d && !(d.classes.size === 1 && d.classes.has(h) && !d.untyped))) return [];
    return [{ kind: 'type', name: h, ns: null }];
  }

  /** `M(..)`: a method of the type (or of an enclosing type), a name `using static` brings, a local function or a delegate. */
  function unqualified(call: SyntaxNode, method: string, nameNode: SyntaxNode): Analysis {
    const hit = (name: string): CalleeHit => ({ name, nameNode, head: nameNode });
    if (shadowed(call, method)) return { hit: none, needs: [] };   // a local function, a delegate variable or a lambda
    const types = enclosingTypes(call);
    for (let i = 0; i < types.length; i++) {
      const name = types[i].childForFieldName('name')?.text;
      if (name && declaresMethod(types[i].childForFieldName('body'), method)) return { hit: hit(i === 0 ? `this.${method}` : `${name}.${method}`), needs: [] };
    }
    const staticSpec = staticUsing();
    if (staticSpec && types.every((t) => !inheritsClass(t))) {
      return { hit: hit(method), needs: [{ kind: 'static', member: method }] };
    }
    return { hit: types.length > 0 ? hit(`this.${method}`) : hit(method), needs: [] };
  }

  // -- using aliases -----------------------------------------------------------------------------------------------------------
  let aliasMap: Map<string, { spec: string; imported: string }> | null = null;
  const aliases = (): Map<string, { spec: string; imported: string }> => {
    if (aliasMap) return aliasMap;
    aliasMap = new Map();
    for (const d of root.descendantsOfType('using_directive')) {
      const spec = directiveSpec(d);
      const m = /^([^=\s]+) = (.+)$/.exec(spec);
      if (!m) continue;
      let rhs = m[2].replace(/^global::/, '');
      for (let prev = ''; prev !== rhs;) { prev = rhs; rhs = rhs.replace(/<[^<>]*>/g, ''); }
      const imported = rhs.split('.').pop() ?? rhs;
      const prev = aliasMap.get(m[1]);
      if (prev && prev.spec !== spec) aliasMap.set(m[1], { spec: '', imported: '' });   // two directives, one alias: left out
      else aliasMap.set(m[1], { spec, imported });
    }
    return aliasMap;
  };

  const key = (n: SyntaxNode): string => `${n.type}@${n.startIndex}-${n.endIndex}`;
  const analysis = (n: SyntaxNode): Analysis => {
    let a = analysed.get(key(n));
    if (!a) { a = analyse(n); analysed.set(key(n), a); }
    return a;
  };

  // -- the rules ---------------------------------------------------------------------------------------------------------------

  function accept(n: SyntaxNode): boolean {
    if (n.type !== 'invocation_expression') return true;
    const fn = n.childForFieldName('function');
    return !(fn?.type === 'identifier' && fn.text === 'nameof');
  }

  function bindings(): ImportBinding[] {
    const needs: Need[] = [];
    for (const a of analysed.values()) needs.push(...a.needs);
    for (const n of root.descendantsOfType(INSTANCE_TYPES)) {
      const d = declaredInstance(n);
      if (d?.className && !BUILTINS.has(d.className) && !declaredHere.has(d.className)) {
        const t = aliases().has(d.className) ? ({ kind: 'alias', name: d.className } as Need) : ({ kind: 'type', name: d.className, ns: null } as Need);
        needs.push(t);
      }
    }
    const types = new Map<string, Set<string>>();   // type name -> the namespace lists asked ('*' = the ones the file sees)
    const others = new Map<string, ImportBinding | null>();
    const put = (b: ImportBinding): void => {
      const prev = others.get(b.local);
      if (prev === undefined) others.set(b.local, b);
      else if (prev !== null && (prev.spec !== b.spec || prev.imported !== b.imported)) others.set(b.local, null);
    };
    for (const need of needs) {
      if (need.kind === 'type') {
        const set = types.get(need.name) ?? new Set<string>();
        set.add(need.ns === null ? '*' : need.ns);
        types.set(need.name, set);
      } else if (need.kind === 'alias') {
        const al = aliases().get(need.name);
        if (al && al.spec) put({ local: need.name, imported: al.imported, spec: al.spec });
      } else {
        const spec = staticUsing();
        const typeName = spec ? spec.slice('static '.length).replace(/<.*$/, '').split('.').pop() : null;
        if (spec && typeName) put({ local: need.member, imported: `${typeName}.${need.member}`, spec });
      }
    }
    const out: ImportBinding[] = [];
    for (const [name, nss] of types) {
      if (others.has(name)) { others.set(name, null); continue; }   // an alias or a static member of the same name: ambiguous
      const list = [...nss].sort();
      out.push({ local: name, imported: name, spec: list.length === 1 && list[0] === '*' ? `type ${name}` : `type ${name} @ ${list.join(';')}`, byResolver: true });
    }
    for (const b of others.values()) if (b) out.push(b);
    return out;
  }

  return {
    calls: CALL_TYPES,
    accept,
    callee: (n) => analysis(n).hit,
    receiver: () => false,   // `this` is written by `analyse`
    instanceNodes: INSTANCE_TYPES,
    instance: (n): InstanceBinding | null => {
      const d = declaredInstance(n);
      if (!d?.className || BUILTINS.has(d.className)) return null;
      const all = declarations().get(d.name);
      return all && !all.untyped ? { name: d.name, className: d.className } : null;   // a name some declaration leaves untyped is not an instance of anything
    },
    bindings,
    builtins: BUILTINS,
    uses: () => [],
  };
}

/**
 * Call sites of one C# file (b593) through the kit's calls collector: methods, static and instance, constructors (`new T(..)`),
 * `this` / `base` calls and calls through `using` names, aliases and `using static` (see the header for how each is
 * written), with the instances (`var x = new T()`, `T x`, fields, parameters) and the type bindings the judge needs.
 * Owner: the nearest method, constructor or property of the outline, else MODULE_CALLER.
 */
export function extractCSharpCalls(tree: Tree, outline: FileOutline): FileCalls {
  return createCallsCollector(tree, outline, createRules(tree.rootNode, outline), 'csharp-calls');
}
