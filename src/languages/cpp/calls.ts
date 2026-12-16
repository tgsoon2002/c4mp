import type { Tree, SyntaxNode } from '../../syntax';
import type { FileCalls, FileOutline, ImportBinding, InstanceBinding } from '../../types';
import { createCallsCollector } from '../treesitter';
import type { CalleeHit, CallRules } from '../treesitter';
import { C_LIBRARY, fnSpecBare, fnSpecQualified, typeSpec } from './symbols';

// b594 (LG-4, C++): C++ calls through the kit's calls collector; the judge (callGraph/callResolve.ts) is unchanged. There is no
// preprocessor, no overload resolution and no template instantiation here: a name is read only where it is provable from the
// file's own text, and the resolver (resolve.ts, symbols.ts) answers for the other files of the translation unit.
//
// What is a call: `f(x)`, `ns::f(x)`, `::f(x)`, `x.m()`, `p->m()`, `T::m()`, `new T(..)` (a call of the constructor element
// `T.T`), `T x(..)` / `T x{..}` (the same), `delete p` of a typed pointer (`T.~T`). Not calls: a call written as a macro
// invocation (an ALL_CAPS name: `ASSERT_TRUE(x)`), the named casts, `assert`, `sizeof`, `T x;` and `T x = y;` (no explicit
// constructor call is written), operators (`a + b`, `a[i]`, `os << x`: unresolved by design), `f()()`, `(*fp)(x)`.
//
// How a callee is written (the outline names a method `Class.m`, a constructor `Class.Class`, a destructor `Class.~Class`; namespaces
// add no prefix, so `ns::f` is the element `f`):
//   `f(x)` of a function the file defines                       -> f
//   `f(x)` elsewhere                                            -> f, bound by `fn f ? <namespace> | <using namespaces>` (the resolver reads the
//                                                                  translation unit: the file, its includes, and the .cpp files of those headers)
//   `ns::f(x)`, `::f(x)`, `using ns::f; f(x)`                   -> `ns::f` bound by `fn f @ ns`; `std::` and any qualifier no file of the repo opens
//                                                                  as a namespace (a library) are external; a namespace alias is expanded
//   `T::m()`, `ns::T::m()`, `Base::m()`, `T<int>::m()`          -> `ns::T.m` (a qualifier that names a type, else a namespace), bound by `type T @ ns`
//   `x.m()` / `p->m()`                                          -> `x.m` with the instance x of type T (`.` needs a value or reference, `->` a pointer)
//   `this->m()`, `m()` of a member of the enclosing class       -> `Class.m`  (the class the method belongs to, also out of line: `void Class::f() {..}`)
//   `new T(..)`, `T x(..)`, `T x{..}`, `T(..)` of a known class -> `T.T`
// A call through a template-id (`f<int>(x)`, `obj.m<T>()`, `T<int>::m()`) reads the name without its arguments: the primary template.
//
// Typed receivers (an instance is a name every declaration of which agrees; one declaration that leaves it untyped, or two types, make it none):
// parameters, locals (`T x;`, `T* p`, `const T& r`, `T x(..)`, `auto x = new T(..)`, `auto x = T(..)`, `auto p = &x`, `auto* p = static_cast<T*>(..)`),
// members declared in the same file (also as `this->m_p`), `catch (const E& e)`, `for (T& x : xs)`. Type names that are template parameters or aliases
// (`using V = ..`, `typedef`), smart pointers (`p->m()` of a `unique_ptr<T>` would be the pointer's own operator), `auto` of a call, and a member whose
// class is declared in another file are untyped.
//
// Not resolved (by design): operators and conversions; virtual dispatch (a call through a base type reaches the base's element) and inherited
// members (a call of a member the class does not declare itself); calls through function pointers, `std::function` and lambdas; ADL (a bare call
// finds a function of its own namespace, an enclosing one or a `using namespace` one, never one found by argument type); overloads (one element per
// name: the first one); calls inside macro expansions and macro-defined functions; calls in `if constexpr` branches of other instantiations;
// a function declared in a header whose definition is in a file of another stem than the header; `ns::f` defined as `void ns::f() {}` (the outline
// names it `ns.f`); a member initializer `m_(x)` and a base initializer `Base(x)` of a constructor.

const CALL_TYPES = ['call_expression', 'new_expression', 'init_declarator', 'delete_expression'];
const CLASS_NODES = new Set(['class_specifier', 'struct_specifier', 'union_specifier']);
const CASTS = new Set(['static_cast', 'dynamic_cast', 'const_cast', 'reinterpret_cast', 'bit_cast']);
const NOT_CALLS = new Set(['assert', 'static_assert', 'offsetof', 'va_start', 'va_arg', 'va_end', 'va_copy', 'typeid', 'sizeof', 'alignof', 'decltype', 'noexcept', 'defined', 'setjmp']);
const MACRO_NAME = /^[A-Z][A-Z0-9_]+$/;
const STD_ROOT = 'std';

/** A type a name refers to: its path (`ns::T` is ['ns', 'T']) and whether the name is a pointer to it. */
interface Ref { path: string[]; ptr: boolean }
interface Decl { refs: Map<string, Ref>; untyped: boolean }
interface Cls { name: string; node: SyntaxNode | null }

const clean = (s: string): string => s.replace(/\s+/g, '');
const refKey = (r: Ref): string => `${r.path.join('::')}${r.ptr ? '*' : ''}`;
const nodeKey = (n: SyntaxNode): string => `${n.type}@${n.startIndex}-${n.endIndex}`;

/** A name's last identifier node, for the position a rename edits. */
function lastIdentifier(n: SyntaxNode): SyntaxNode {
  let cur = n;
  for (;;) {
    const next = cur.type === 'qualified_identifier' ? cur.childForFieldName('name')
      : cur.type === 'template_function' || cur.type === 'template_method' || cur.type === 'template_type' ? cur.childForFieldName('name')
      : cur.type === 'dependent_name' ? cur.namedChild(0) : null;
    if (!next) return cur;
    cur = next;
  }
}

/** The name path a type or function name node writes (`a::b::T` -> ['a','b','T']); template arguments are dropped; null for what is no plain name. */
function pathOf(n: SyntaxNode | null, allowTemplateScope = false): string[] | null {
  if (!n) return null;
  switch (n.type) {
    case 'identifier': case 'type_identifier': case 'field_identifier': case 'namespace_identifier': return [n.text];
    case 'template_type': case 'template_function': case 'template_method': return pathOf(n.childForFieldName('name'));
    case 'dependent_name': return pathOf(n.namedChild(0));
    case 'qualified_identifier': {
      const scope = n.childForFieldName('scope');
      const rest = pathOf(n.childForFieldName('name'), allowTemplateScope);
      if (!rest) return null;
      if (!scope) return ['', ...rest];   // `::f`
      const head = scope.type === 'namespace_identifier' ? [scope.text] : scope.type === 'template_type' && allowTemplateScope ? pathOf(scope) : null;
      return head ? [...head, ...rest] : null;
    }
    default: return null;
  }
}

function createRules(root: SyntaxNode, outline: FileOutline): CallRules & { usedInstances: Map<string, string> } {
  const elementNames = new Set(outline.elements.map((e) => e.name));
  const functionsHere = new Set(outline.elements.filter((e) => e.kind === 'function').map((e) => e.name));
  const wanted = new Map<string, ImportBinding | null>();   // local -> binding; null: two meanings in one file, left out
  const analysed = new Map<string, CalleeHit>();
  const usedInstances = new Map<string, string>();          // receiver name -> the key of its type's binding

  // -- the file's own names ---------------------------------------------------------------------------------------------------
  const typeNames = new Set(root.descendantsOfType('type_identifier').map((n) => n.text));
  const classLike = new Set<string>(outline.elements.filter((e) => e.kind === 'class').map((e) => e.name));
  const classNodes = new Map<string, SyntaxNode[]>();
  for (const c of root.descendantsOfType([...CLASS_NODES])) {
    const name = c.childForFieldName('name')?.text;
    if (!name) continue;
    classLike.add(name);
    if (c.childForFieldName('body')) classNodes.set(name, [...(classNodes.get(name) ?? []), c]);
  }
  const namespaceNames = new Set(root.descendantsOfType('namespace_definition').map((n) => n.childForFieldName('name')?.text ?? ''));
  const opaque = new Set<string>();   // template parameters and aliases: a name that stands for another type
  for (const n of root.descendantsOfType(['type_parameter_declaration', 'variadic_type_parameter_declaration', 'optional_type_parameter_declaration'])) {
    const id = n.namedChildren.find((c) => c.type === 'type_identifier');
    if (id) opaque.add(id.text);
  }
  for (const n of root.descendantsOfType('template_template_parameter_declaration')) for (const id of n.descendantsOfType('type_identifier')) opaque.add(id.text);
  for (const n of root.descendantsOfType('alias_declaration')) { const id = n.childForFieldName('name'); if (id) opaque.add(id.text); }
  for (const n of root.descendantsOfType('type_definition')) for (const d of n.childrenForFieldName('declarator')) { const p = pathOf(d); if (p) opaque.add(p[p.length - 1]); }

  const nsAlias = new Map<string, string[] | null>();
  for (const n of root.descendantsOfType('namespace_alias_definition')) {
    const nameNode = n.childForFieldName('name');
    const name = nameNode?.text;
    const target = n.namedChildren.find((c) => c.startIndex !== nameNode?.startIndex);
    const p = target ? clean(target.text).split('::').filter((s) => s) : null;
    if (name && p) nsAlias.set(name, nsAlias.has(name) ? null : p);
  }
  const usingNames = new Map<string, string[] | null>();   // `using ns::f;` -> f: ['ns','f']
  const usingNamespaces: string[][] = [];                  // `using namespace a::b;`
  for (const n of root.descendantsOfType('using_declaration')) {
    const arg = n.namedChildren[0];
    if (!arg) continue;
    const p = clean(arg.text).split('::').filter((s) => s);
    if (n.children.some((c) => c.type === 'namespace')) { if (!usingNamespaces.some((u) => u.join('::') === p.join('::'))) usingNamespaces.push(p); }
    else if (p.length >= 2) usingNames.set(p[p.length - 1], usingNames.has(p[p.length - 1]) ? null : p);
  }
  const expandAlias = (p: string[]): string[] => {
    const a = nsAlias.get(p[0]);
    return a && p.length > 1 ? [...a, ...p.slice(1)] : p;
  };

  // -- enclosing contexts -----------------------------------------------------------------------------------------------------
  const enclosingFunction = (n: SyntaxNode): SyntaxNode | null => {
    for (let p = n.parent; p; p = p.parent) if (p.type === 'function_definition') return p;
    return null;
  };
  const namespaceChain = (n: SyntaxNode): string[] => {
    const chain: string[] = [];
    for (let p = n.parent; p; p = p.parent) {
      if (p.type !== 'namespace_definition') continue;
      const name = p.childForFieldName('name')?.text;
      if (name) chain.unshift(...clean(name).split('::'));
    }
    return chain;
  };
  const classNamed = (name: string): SyntaxNode | null => (classNodes.get(name) ?? [])[0] ?? null;
  const enclosingClassNode = (n: SyntaxNode): SyntaxNode | null => {
    for (let p = n.parent; p; p = p.parent) if (CLASS_NODES.has(p.type) && p.childForFieldName('body')) return p;
    return null;
  };

  /** The class a method belongs to: the one it is written in, or the scope of `void Class::f()` (a namespace, if the file opens one of that name, is none). */
  function classContext(at: SyntaxNode): Cls | null {
    const fd = enclosingFunction(at);
    let decl = fd?.childForFieldName('declarator') ?? null;
    while (decl && (decl.type === 'pointer_declarator' || decl.type === 'reference_declarator')) decl = decl.childForFieldName('declarator');
    const name = decl?.type === 'function_declarator' ? decl.childForFieldName('declarator') : null;
    if (name?.type === 'qualified_identifier') {
      let q: SyntaxNode = name;
      while (q.childForFieldName('name')?.type === 'qualified_identifier') q = q.childForFieldName('name')!;
      const scope = q.childForFieldName('scope');
      const cls = scope ? pathOf(scope)?.[0] : undefined;
      if (!cls || namespaceNames.has(cls) || nsAlias.has(cls)) return null;
      return { name: cls, node: classNamed(cls) };
    }
    const node = enclosingClassNode(fd ?? at);
    const cname = node?.childForFieldName('name')?.text;
    return node && cname ? { name: cname, node } : null;
  }

  const memberCache = new Map<string, { methods: Set<string>; fields: Set<string>; bases: boolean }>();
  /** What a class body declares: its methods (declared or defined), its data members, and whether it has base classes. */
  function membersOf(cls: SyntaxNode): { methods: Set<string>; fields: Set<string>; bases: boolean } {
    const key = nodeKey(cls);
    let m = memberCache.get(key);
    if (m) return m;
    m = { methods: new Set(), fields: new Set(), bases: cls.namedChildren.some((c) => c.type === 'base_class_clause') };
    const walk = (body: SyntaxNode): void => {
      for (const member of body.namedChildren) {
        if (member.type === 'template_declaration' || member.type === 'access_specifier') { if (member.type === 'template_declaration') walk(member); continue; }
        if (member.type === 'using_declaration') { const p = clean(member.namedChildren[0]?.text ?? '').split('::'); m!.methods.add(p[p.length - 1]); continue; }
        if (!['function_definition', 'declaration', 'field_declaration'].includes(member.type)) continue;
        for (const d of member.type === 'function_definition' ? [member.childForFieldName('declarator')] : member.childrenForFieldName('declarator')) {
          if (!d) continue;
          const fnDecl = declaratorNamed(d, true);
          const fieldDecl = declaratorNamed(d, false);
          if (fnDecl) m!.methods.add(fnDecl); else if (fieldDecl) m!.fields.add(fieldDecl);
        }
      }
    };
    const body = cls.childForFieldName('body');
    if (body) walk(body);
    memberCache.set(key, m);
    return m;
  }
  /** The name a declarator declares: of a function (`fn`) or of a variable. */
  function declaratorNamed(d: SyntaxNode, fn: boolean): string | null {
    let cur: SyntaxNode | null = d;
    while (cur && ['pointer_declarator', 'reference_declarator', 'init_declarator', 'parenthesized_declarator', 'array_declarator'].includes(cur.type)) {
      cur = cur.childForFieldName('declarator') ?? cur.namedChild(0);
    }
    if (!cur) return null;
    if (cur.type === 'function_declarator') {
      const ptr = cur.childForFieldName('declarator');
      if (!fn && ptr && (ptr.type === 'parenthesized_declarator' || ptr.type === 'pointer_declarator')) return plainName(ptr);
      if (!fn) return null;
      const inner = cur.childForFieldName('declarator');
      if (inner && (inner.type === 'parenthesized_declarator' || inner.type === 'pointer_declarator')) return null;   // a function pointer is a field
      return inner && (inner.type === 'field_identifier' || inner.type === 'identifier') ? inner.text : inner?.type === 'destructor_name' ? `~${inner.text.replace(/^~/, '')}` : null;
    }
    if (fn) return null;
    return cur.type === 'field_identifier' || cur.type === 'identifier' ? cur.text : null;
  }

  // -- locals: a name the function declares hides a function of that name -----------------------------------------------------
  const localCache = new Map<string, Set<string>>();
  function localsOf(at: SyntaxNode): Set<string> {
    const fd = enclosingFunction(at);
    if (!fd) return new Set();
    const key = nodeKey(fd);
    let s = localCache.get(key);
    if (s) return s;
    s = new Set();
    const add = (d: SyntaxNode | null): void => { if (d) for (const id of d.type === 'identifier' ? [d] : d.descendantsOfType('identifier')) s!.add(id.text); };
    for (const n of fd.descendantsOfType(['parameter_declaration', 'optional_parameter_declaration', 'variadic_parameter_declaration', 'declaration', 'for_range_loop', 'structured_binding_declarator', 'init_capture', 'catch_clause'])) {
      if (n.type === 'declaration') for (const d of n.childrenForFieldName('declarator')) add(d.type === 'init_declarator' ? d.childForFieldName('declarator') : d);
      else if (n.type === 'structured_binding_declarator') add(n);
      else if (n.type === 'init_capture') add(n.namedChildren[0] ?? null);
      else if (n.type !== 'catch_clause') add(n.childForFieldName('declarator'));
    }
    localCache.set(key, s);
    return s;
  }

  // -- types and the instances they type --------------------------------------------------------------------------------------
  /** The path a written type names, or null (a primitive, `auto`, a template parameter or alias, a dependent type). */
  function typeOf(t: SyntaxNode | null): string[] | null {
    if (!t) return null;
    let p: string[] | null = null;
    if (t.type === 'struct_specifier' || t.type === 'class_specifier' || t.type === 'union_specifier') p = t.childForFieldName('body') ? null : pathOf(t.childForFieldName('name'));
    else if (t.type === 'type_identifier' || t.type === 'template_type' || t.type === 'qualified_identifier') p = pathOf(t);
    if (!p || p[0] === '' && p.length === 1) return null;
    if (p[0] === '') p = p.slice(1);
    p = expandAlias(p);
    return opaque.has(p[p.length - 1]) || opaque.has(p[0]) ? null : p;
  }

  /** The declarator's pointer depth and name: `* p` -> { depth: 1, name }, null for arrays, functions and pointers to pointers. */
  function declared(d: SyntaxNode | null): { name: string; ptr: boolean } | null {
    let depth = 0;
    let cur = d;
    while (cur) {
      if (cur.type === 'pointer_declarator') depth++;
      else if (cur.type === 'init_declarator') { /* the declarator is inside */ }
      else if (cur.type === 'parenthesized_declarator') { cur = cur.namedChild(0); continue; }
      else if (cur.type !== 'reference_declarator') break;
      cur = cur.childForFieldName('declarator') ?? cur.namedChild(0);
    }
    if (!cur || depth > 1 || (cur.type !== 'identifier' && cur.type !== 'field_identifier')) return null;
    return { name: cur.text, ptr: depth === 1 };
  }

  /** The name a declarator declares, through any pointer, reference, array, function and parenthesis. */
  function plainName(d: SyntaxNode | null): string | null {
    let cur = d;
    while (cur && cur.type !== 'identifier' && cur.type !== 'field_identifier') cur = cur.childForFieldName('declarator') ?? (cur.type === 'parenthesized_declarator' || cur.type === 'reference_declarator' ? cur.namedChild(0) : null);
    return cur?.text ?? null;
  }

  let table: Record<string, Decl> | null = null;
  const pending = new Map<string, number>();   // names an `auto` declaration still has to type
  const lookup = (name: string): Ref | null => {
    if ((pending.get(name) ?? 0) > 0) return null;
    const d = (table ?? {})[name];
    return d && !d.untyped && d.refs.size === 1 ? [...d.refs.values()][0] : null;
  };
  const note = (t: Record<string, Decl>, name: string, ref: Ref | null): void => {
    const d = (t[name] ??= { refs: new Map(), untyped: false });
    if (ref) d.refs.set(refKey(ref), ref); else d.untyped = true;
  };

  /** The type an expression has, when provable. */
  function exprRef(e: SyntaxNode | null): Ref | null {
    if (!e) return null;
    switch (e.type) {
      case 'parenthesized_expression': return exprRef(e.namedChild(0));
      case 'identifier': return lookup(e.text);
      case 'this': { const c = classContext(e); return c ? { path: [c.name], ptr: true } : null; }
      case 'new_expression': {
        if (e.childForFieldName('declarator')) return null;   // new T[n]
        const p = typeOf(e.childForFieldName('type'));
        return p ? { path: p, ptr: true } : null;
      }
      case 'compound_literal_expression': { const p = typeOf(e.childForFieldName('type')); return p ? { path: p, ptr: false } : null; }
      case 'call_expression': {
        const fn = e.childForFieldName('function');
        if (fn?.type === 'template_function' && CASTS.has(fn.childForFieldName('name')?.text ?? '')) {
          const td = fn.childForFieldName('arguments')?.namedChildren[0];
          return td?.type === 'type_descriptor' ? descriptorRef(td) : null;
        }
        const p = fn && (fn.type === 'identifier' || fn.type === 'qualified_identifier') ? pathOf(fn) : null;
        const last = p?.[p.length - 1];
        if (p && last && p.length === 1 && classLike.has(last) && !opaque.has(last) && !localsOf(e).has(last)) return { path: p, ptr: false };
        return null;
      }
      case 'cast_expression': { const td = e.childForFieldName('type'); return td ? descriptorRef(td) : null; }
      case 'pointer_expression': {
        const op = e.children.find((c) => !c.isNamed)?.type;
        const inner = exprRef(e.childForFieldName('argument'));
        if (op === '&' && inner && !inner.ptr) return { path: inner.path, ptr: true };
        if (op === '*' && inner?.ptr) return { path: inner.path, ptr: false };
        return null;
      }
      default: return null;
    }
  }
  /** The type a `type_descriptor` (`T*` of a cast) writes. */
  function descriptorRef(td: SyntaxNode): Ref | null {
    const p = typeOf(td.childForFieldName('type'));
    if (!p) return null;
    const dec = td.childForFieldName('declarator');
    if (!dec) return { path: p, ptr: false };
    return dec.type === 'abstract_pointer_declarator' && dec.namedChildCount === 0 ? { path: p, ptr: true } : null;
  }

  /** The type of one declared name: explicit (`T* p`) or `auto` from its value. */
  function refOfDeclarator(typeNode: SyntaxNode | null, d: SyntaxNode, value: SyntaxNode | null, declNode: SyntaxNode): { name: string; ref: Ref | null } | null {
    const dec = declared(d);
    if (!dec) return null;
    if (typeNode?.type === 'placeholder_type_specifier') {
      const v = value && value.type !== 'initializer_list' && value.type !== 'argument_list' ? exprRef(value) : null;
      if (!v) return { name: dec.name, ref: null };
      return { name: dec.name, ref: dec.ptr ? (v.ptr ? v : null) : v };   // `auto* p = ..` needs a pointer; `auto x = &y` is one
    }
    const p = typeOf(typeNode);
    void declNode;
    return { name: dec.name, ref: p ? { path: p, ptr: dec.ptr } : null };
  }

  const tableOf = (): Record<string, Decl> => {
    if (table) return table;
    const t: Record<string, Decl> = Object.create(null);
    table = t;
    const autos: { name: string; typeNode: SyntaxNode | null; d: SyntaxNode; value: SyntaxNode | null; node: SyntaxNode }[] = [];
    const visit = (typeNode: SyntaxNode | null, d: SyntaxNode, node: SyntaxNode): void => {
      const init = d.type === 'init_declarator';
      const target = init ? d.childForFieldName('declarator') : d;
      if (!target) return;
      if (target.type === 'structured_binding_declarator') { for (const id of target.descendantsOfType('identifier')) note(t, id.text, null); return; }
      const dec = declared(target);
      if (!dec) {   // a function, an array, a pointer to pointer: the name it declares is untyped
        const name = plainName(target);
        if (name) note(t, name, null);
        return;
      }
      const value = init ? d.childForFieldName('value') : null;
      if (typeNode?.type === 'placeholder_type_specifier') {
        pending.set(dec.name, (pending.get(dec.name) ?? 0) + 1);
        autos.push({ name: dec.name, typeNode, d: target, value, node });
      } else {
        const r = refOfDeclarator(typeNode, target, value, node);
        if (r) note(t, r.name, r.ref);
      }
    };
    for (const n of root.descendantsOfType(['parameter_declaration', 'optional_parameter_declaration', 'variadic_parameter_declaration', 'declaration', 'field_declaration', 'for_range_loop', 'init_capture', 'exception_declaration'])) {
      switch (n.type) {
        case 'parameter_declaration': case 'optional_parameter_declaration': {
          const d = n.childForFieldName('declarator');
          if (d) visit(n.childForFieldName('type'), d, n);
          break;
        }
        case 'variadic_parameter_declaration': for (const id of n.descendantsOfType('identifier')) note(t, id.text, null); break;
        case 'for_range_loop': {
          const d = n.childForFieldName('declarator');
          if (d) visit(n.childForFieldName('type'), d, n);
          break;
        }
        case 'init_capture': { const id = n.namedChildren[0]; if (id?.type === 'identifier') note(t, id.text, null); break; }
        case 'exception_declaration': break;
        default: {   // declaration, field_declaration
          if (n.parent?.type === 'for_range_loop') break;
          for (const d of n.childrenForFieldName('declarator')) visit(n.childForFieldName('type'), d, n);
        }
      }
    }
    for (const a of autos) {
      const r = refOfDeclarator(a.typeNode, a.d, a.value, a.node);
      pending.set(a.name, (pending.get(a.name) ?? 1) - 1);
      note(t, a.name, r?.ref ?? null);
    }
    return t;
  };
  const instanceRef = (name: string): Ref | null => { tableOf(); return lookup(name); };

  // -- bindings ---------------------------------------------------------------------------------------------------------------
  const add = (b: ImportBinding): string => {
    const prev = wanted.get(b.local);
    if (prev === undefined) wanted.set(b.local, b);
    else if (prev !== null && prev.spec !== b.spec) wanted.set(b.local, null);
    return b.local;
  };
  /** The binding of a type (`type T @ ns`); gives the key the judge looks up. */
  function needType(p: string[]): string {
    const path = expandAlias(p);
    const name = path[path.length - 1];
    return add({ local: path.join('::'), imported: name, spec: typeSpec(name, path.slice(0, -1)), byResolver: true });
  }
  function needFunction(p: string[], at: SyntaxNode): string {
    const name = p[p.length - 1];
    if (p.length === 1) {
      return add({ local: name, imported: name, spec: fnSpecBare(name, namespaceChain(at), usingNamespaces.map(expandAlias)), byResolver: true });
    }
    const mid = p[0] === '' ? p.slice(1, -1) : expandAlias(p).slice(0, -1);
    const qual = mid.length === 0 && p[0] === '' ? ('global' as const) : mid;
    const local = p[0] === '' ? `::${[...mid, name].join('::')}` : [...mid, name].join('::');
    return add({ local, imported: name, spec: fnSpecQualified(name, qual), byResolver: true });
  }

  // -- the calls --------------------------------------------------------------------------------------------------------------
  const none: CalleeHit = { name: null, nameNode: null, head: null };
  const hit = (name: string, nameNode: SyntaxNode, head: SyntaxNode = nameNode): CalleeHit => ({ name, nameNode, head });

  /** `Class.m` for a member the enclosing class owns. */
  const memberHit = (cls: Cls, member: string, nameNode: SyntaxNode): CalleeHit => hit(`${needType([cls.name])}.${member}`, nameNode);

  /** True when a base class of `cls` may declare `name`: one that is not declared in this file, or one that declares it (also through its own bases). */
  function maybeInherited(cls: SyntaxNode, name: string, depth: number): boolean {
    const clause = cls.namedChildren.find((c) => c.type === 'base_class_clause');
    if (!clause) return false;
    if (depth > 4) return true;
    for (const b of clause.namedChildren) {
      if (b.type === 'access_specifier' || b.type === 'virtual_specifier') continue;
      const p = pathOf(b);
      const node = p && p[0] !== STD_ROOT ? classNamed(p[p.length - 1]) : null;
      if (!node) return true;
      const m = membersOf(node);
      if (m.methods.has(name) || m.fields.has(name) || maybeInherited(node, name, depth + 1)) return true;
    }
    return false;
  }

  /** A bare name `f(..)`: a member of the enclosing class, a function of the file, a constructor, or a function of the translation unit. */
  function bareCall(id: SyntaxNode, call: SyntaxNode): CalleeHit {
    const name = id.text;
    if (broken && outsideFunctions(call)) return none;
    if (localsOf(call).has(name)) return none;
    const used = usingNames.get(name);
    if (used === null) return none;
    // the class scopes first: the enclosing class (and the classes around it), then namespaces
    const cc = classContext(call);
    if (cc) {
      const own = cc.node ? membersOf(cc.node) : null;
      if (own?.fields.has(name)) return none;                     // a callable member
      if (own?.methods.has(name)) return memberHit(cc, name, id);
      if (!own && elementNames.has(`${cc.name}.${name}`)) return memberHit(cc, name, id);
      if (own?.bases && maybeInherited(cc.node!, name, 0)) return none;   // maybe inherited
      for (let p = cc.node ? enclosingClassNode(cc.node) : null; p; p = enclosingClassNode(p)) {
        const m = membersOf(p);
        if (m.methods.has(name) || m.fields.has(name) || m.bases) return none;
      }
      const typeLike = (classLike.has(name) || (typeNames.has(name) && /^[A-Z]/.test(name))) && !opaque.has(name);
      if (!own && !functionsHere.has(name) && !used && !C_LIBRARY.has(name) && !typeLike) return memberHit(cc, name, id);   // the class is in a header: a member first
    }
    if (used) return qualified(used, id, call, id);
    if (functionsHere.has(name)) return hit(name, id);
    if (classLike.has(name) && !opaque.has(name)) return hit(`${needType([name])}.${name}`, id);
    if (typeNames.has(name) && /^[A-Z]/.test(name) && !opaque.has(name)) return hit(`${needType([name])}.${name}`, id);
    return hit(needFunction([name], call), id);
  }

  /** `a::b::f(..)`, `T::m(..)`, `::f(..)`. */
  function qualified(p: string[], nameNode: SyntaxNode, call: SyntaxNode, last: SyntaxNode): CalleeHit {
    const path = p[0] === '' ? p : expandAlias(p);
    const fname = path[path.length - 1];
    if (path.length < 2 || fname === '') return none;
    const scope = path[path.length - 2];
    if (path[0] !== '' && path[0] === STD_ROOT) return hit(needFunction(path, call), last);
    const isType = scope !== '' && !opaque.has(scope) && !namespaceNames.has(scope) && (typeNames.has(scope) || classLike.has(scope) || (!/^[a-z_]/.test(scope) && !nsAlias.has(scope)));
    void nameNode;
    if (isType && path.length >= 2 && path[0] !== '') return hit(`${needType(path.slice(0, -1))}.${fname}`, last);
    if (isType) return hit(`${needType(path.slice(1, -1))}.${fname}`, last);
    return hit(needFunction(path, call), last);
  }

  function analyseCall(call: SyntaxNode): CalleeHit {
    const fn = call.childForFieldName('function');
    if (!fn) return none;
    if (fn.type === 'identifier') return bareCall(fn, call);
    if (fn.type === 'template_function') {
      const name = fn.childForFieldName('name');
      return name?.type === 'identifier' ? bareCall(name, call) : none;
    }
    if (fn.type === 'qualified_identifier') {
      const p = pathOf(fn, true);
      if (!p) return none;
      const nameNode = lastIdentifier(fn);
      if (nameNode.type !== 'identifier' && nameNode.type !== 'field_identifier' && nameNode.type !== 'type_identifier') return none;   // operator, destructor
      if (localsOf(call).has(p[0]) && p[0] !== '') return none;
      return qualified(p, nameNode, call, nameNode);
    }
    if (fn.type === 'field_expression') return memberCall(fn, call);
    return none;
  }

  function memberCall(fe: SyntaxNode, call: SyntaxNode): CalleeHit {
    const field = fe.childForFieldName('field');
    const arg = fe.childForFieldName('argument');
    if (!field || !arg) return none;
    const method = field.type === 'field_identifier' ? field
      : field.type === 'template_method' ? field.childForFieldName('name')
      : field.type === 'dependent_name' && field.namedChild(0)?.type === 'template_method' ? field.namedChild(0)!.childForFieldName('name') : null;
    if (method?.type !== 'field_identifier') return none;   // `p->~T()`, `x.Base::m()`
    const arrow = fe.children.some((c) => !c.isNamed && c.type === '->');
    // `this->m()`
    if (arg.type === 'this') {
      const cc = classContext(call);
      return arrow && cc ? memberHit(cc, method.text, method) : none;
    }
    let recv: SyntaxNode = arg;
    let viaDeref = false;
    // `(*p).m()`
    if (recv.type === 'parenthesized_expression' && recv.namedChild(0)?.type === 'pointer_expression') {
      const inner = recv.namedChild(0)!;
      if (inner.children.find((c) => !c.isNamed)?.type === '*' && inner.childForFieldName('argument')?.type === 'identifier') { recv = inner.childForFieldName('argument')!; viaDeref = true; }
    }
    // `this->m_p->m()`
    if (recv.type === 'field_expression' && recv.childForFieldName('argument')?.type === 'this' && recv.childForFieldName('field')?.type === 'field_identifier'
      && recv.children.some((c) => !c.isNamed && c.type === '->')) recv = recv.childForFieldName('field')!;
    if (recv.type !== 'identifier' && recv.type !== 'field_identifier') return none;
    if (recv.type === 'identifier' && /^(?:nullptr|NULL)$/.test(recv.text)) return none;
    const ref = instanceRef(recv.text);
    if (!ref) return none;
    if (viaDeref ? !ref.ptr || arrow : ref.ptr !== arrow) return none;   // `.` on a value, `->` on a pointer; a class with operator-> is none
    usedInstances.set(recv.text, needType(ref.path));
    return hit(`${recv.text}.${method.text}`, method, recv);
  }

  // In a file with parse errors the structure around a call that sits outside every function of the outline is unreliable
  // (a macro hid a namespace, a class or a brace): a bare name there (`f(x)`, which needs the class and the namespace it sits in) has no callee.
  const broken = root.hasError;
  const functionLines = outline.elements.filter((e) => e.kind === 'function' || e.kind === 'method');
  const outsideFunctions = (n: SyntaxNode): boolean => {
    const line = n.startPosition.row + 1;
    return !functionLines.some((e) => e.startLine <= line && line <= e.endLine);
  };

  function analyse(n: SyntaxNode): CalleeHit {
    switch (n.type) {
      case 'call_expression': return analyseCall(n);
      case 'new_expression': {
        if (n.childForFieldName('declarator')) return none;
        const type = n.childForFieldName('type');
        const p = typeOf(type);
        return p && type ? hit(`${needType(p)}.${p[p.length - 1]}`, lastIdentifier(type), type) : none;
      }
      case 'init_declarator': {   // `T x(..)` / `T x{..}`
        const decl = n.parent;
        const type = decl?.childForFieldName('type') ?? null;
        const p = typeOf(type);
        const d = declared(n.childForFieldName('declarator'));
        return p && type && d && !d.ptr ? hit(`${needType(p)}.${p[p.length - 1]}`, lastIdentifier(type), type) : none;
      }
      case 'delete_expression': {   // `delete p`: the destructor of the type p points to
        const arg = n.namedChildren[n.namedChildren.length - 1];
        const ref = arg?.type === 'identifier' ? instanceRef(arg.text) : null;
        return ref?.ptr ? hit(`${needType(ref.path)}.~${ref.path[ref.path.length - 1]}`, arg, arg) : none;
      }
      default: return none;
    }
  }
  const calleeOf = (n: SyntaxNode): CalleeHit => {
    const k = nodeKey(n);
    let h = analysed.get(k);
    if (!h) { h = analyse(n); analysed.set(k, h); }
    return h;
  };

  /** True for a node of a `calls` type that is a call. */
  function accept(n: SyntaxNode): boolean {
    switch (n.type) {
      case 'call_expression': {
        const fn = n.childForFieldName('function');
        if (!fn) return false;
        const last = lastIdentifier(fn);
        const name = last.text;
        if (fn.type === 'template_function' || (fn.type === 'qualified_identifier' && fn.childForFieldName('name')?.type === 'template_function')) {
          if (CASTS.has(name)) return false;
        }
        return !(MACRO_NAME.test(name) && (last.type === 'identifier')) && !NOT_CALLS.has(name);
      }
      case 'init_declarator': {
        const value = n.childForFieldName('value');
        if (!value || (value.type !== 'argument_list' && value.type !== 'initializer_list')) return false;
        const type = n.parent?.childForFieldName('type');
        return !!type && (type.type === 'type_identifier' || type.type === 'qualified_identifier' || type.type === 'template_type') && n.parent?.type !== 'field_declaration';
      }
      case 'delete_expression': {
        const arg = n.namedChildren[n.namedChildren.length - 1];
        return arg?.type === 'identifier' && instanceRef(arg.text)?.ptr === true;
      }
      default: return true;
    }
  }

  return {
    calls: CALL_TYPES,
    accept,
    callee: calleeOf,
    receiver: () => false,   // `this` is written by `analyse`
    instanceNodes: [],
    instance: () => null,
    bindings: () => [...wanted.values()].filter((b): b is ImportBinding => b !== null),
    builtins: new Set<string>(),
    uses: () => [],
    usedInstances,
  };
}

/**
 * Call sites of one C++ file (b594) through the kit's calls collector: free functions (own, qualified, `using`, of the included headers
 * and their .cpp files), member calls on typed receivers, `this`, static calls, constructors (`new T`, `T x(..)`) and `delete` of a typed
 * pointer; see the header for how each is written. Owner: the nearest function or method of the outline, else MODULE_CALLER.
 */
export function extractCppCalls(tree: Tree, outline: FileOutline): FileCalls {
  const rules = createRules(tree.rootNode, outline);
  const result = createCallsCollector(tree, outline, rules, 'cpp-calls');
  // the typed receivers the calls used (the collector's own instance nodes cannot see `T a, b;` or a parameter)
  const instances: InstanceBinding[] = [...rules.usedInstances].map(([name, className]) => ({ name, className }));
  return instances.length > 0 ? { ...result, instances: [...result.instances, ...instances] } : result;
}
