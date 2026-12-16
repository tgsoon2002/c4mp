import type { CalleeHit, CallRules, FileCalls, FileOutline, ImportBinding, InstanceBinding, PackageScope, PackHost, SyntaxNode, Tree, UseRules } from './kit';
import { importPath } from './imports';

// b595 (LG-5): Go calls through the kit's calls collector. What is resolved (the call graph's judge reads FileCalls):
//   f()                  a function of the same file; a builtin (append, len, make, panic, string(x), int64(x) ...) is external
//   pkg.F()              through the import binding (alias, or the package name read from the path: last segment, a /vN
//                        suffix and a go- prefix or .vN suffix dropped); an external package is external, an internal
//                        one reaches its files (multi-target: LG-2b/b598 widens the judge to every file of the package)
//   s.M() in a method    the receiver `s` is written `this`, so it reaches `T.M` of the same file
//   x.M()                x is `x := T{}` / `&T{}` / `new(T)`, `var x T` / `*T` / `= T{}`, or a parameter `x T` / `*T`
//                        of ONE type in the file (a name two types claim is dropped): `T.M` of the same file or, for an
//                        imported type, nothing (the binding of a qualified type `pkg.T` is not an instance)
//   F[T](x), F[A, B](x)  generic calls (a single type argument is the grammar's type_conversion_expression)
//   go f() / defer f()   the call inside is a call like any other, owned by the enclosing function
// Not resolved (the verdict stays 'unresolved'): a call on a call result (`a.B().C()`), a field chain (`s.items.Push()`),
// a method promoted from an embedded struct, a method of a package-level variable, a call through a func-typed variable or
// a map/slice of funcs (written `h[i](x)`: it is a call with callee `h`), a dot-import's unqualified names, and a call to
// an embedded type's method. The judge's package scope (b1130, `packageScope` below) reaches the other files of the SAME
// package: `f()`, `x.M()` / `s.M()` where `T.M` is declared in another file (see packageScope for what it offers to whom).

/** Predeclared functions and types: a call to one is external (spec '<builtin>'). */
const BUILTINS: ReadonlySet<string> = new Set([
  'append', 'cap', 'clear', 'close', 'complex', 'copy', 'delete', 'imag', 'len', 'make', 'max', 'min', 'new', 'panic', 'print',
  'println', 'real', 'recover',
  'any', 'bool', 'byte', 'comparable', 'complex64', 'complex128', 'error', 'float32', 'float64', 'int', 'int8', 'int16', 'int32',
  'int64', 'rune', 'string', 'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uintptr',
]);

/** Nodes a name declared inside is local to (Go block scoping; a declaration is visible in the whole of its scope here). */
const SCOPE_TYPES = new Set([
  'block', 'function_declaration', 'method_declaration', 'func_literal', 'if_statement', 'for_statement', 'expression_switch_statement',
  'type_switch_statement', 'select_statement', 'expression_case', 'default_case', 'type_case', 'communication_case',
]);
const FUNCTION_TYPES = new Set(['function_declaration', 'method_declaration', 'func_literal']);
/** A name under one of these is never a value use. */
const NOT_VALUE = new Set(['import_declaration', 'package_clause']);

const inField = (parent: SyntaxNode, field: string, child: SyntaxNode): boolean =>
  parent.childrenForFieldName(field).some((c) => c.startIndex === child.startIndex);

/** `f`, `a.b`, `s.items.Push` as written; null when the node is anything else (a call result, an index, a literal ...). */
function chainName(n: SyntaxNode | null): string | null {
  if (!n) return null;
  if (n.type === 'identifier') return n.text;
  if (n.type !== 'selector_expression') return null;
  const field = n.childForFieldName('field');
  const head = chainName(n.childForFieldName('operand'));
  return field && head !== null ? `${head}.${field.text}` : null;
}

/** The callee of a `call_expression` / `type_conversion_expression` (`F[T](x)`): name chain, last name node, first name node. */
function calleeOf(call: SyntaxNode): CalleeHit {
  const none: CalleeHit = { name: null, nameNode: null, head: null };
  if (call.type === 'type_conversion_expression') {
    // `F[int](x)` and `pkg.F[int](x)` read as a conversion to a generic type; `[]byte(s)` and `map[K]V(m)` are real conversions
    const generic = call.childForFieldName('type');
    const t = generic?.type === 'generic_type' ? generic.childForFieldName('type') : null;
    if (t?.type === 'type_identifier') return { name: t.text, nameNode: t, head: t };
    if (t?.type === 'qualified_type') {
      const pkg = t.childForFieldName('package');
      const name = t.childForFieldName('name');
      return pkg && name ? { name: `${pkg.text}.${name.text}`, nameNode: name, head: pkg } : none;
    }
    return none;
  }
  let fn = call.childForFieldName('function');
  if (fn?.type === 'index_expression') fn = fn.childForFieldName('operand');   // `F[a, b](x)` in older trees
  const name = chainName(fn);
  if (!fn || name === null) return none;
  let head = fn;
  while (head.type === 'selector_expression') head = head.childForFieldName('operand')!;
  return { name, nameNode: fn.type === 'identifier' ? fn : fn.childForFieldName('field'), head };
}

/** The parameter names a `parameter_list` declares. */
function parameterNames(list: SyntaxNode | null): string[] {
  return (list?.namedChildren ?? []).flatMap((p) => p.childrenForFieldName('name').map((n) => n.text));
}

/**
 * The receiver rule: the nearest function around `head` decides. A method whose receiver has the name of `head` (and no
 * parameter of the same name) makes it the receiver; a closure that declares a parameter of that name shadows it.
 */
function isReceiver(head: SyntaxNode): boolean {
  if (head.type !== 'identifier') return false;
  for (let p = head.parent; p; p = p.parent) {
    if (p.type === 'func_literal') {
      if (parameterNames(p.childForFieldName('parameters')).includes(head.text)) return false;
    } else if (p.type === 'method_declaration') {
      const recv = parameterNames(p.childForFieldName('receiver'));
      return recv.length === 1 && recv[0] === head.text && !parameterNames(p.childForFieldName('parameters')).includes(head.text);
    } else if (p.type === 'function_declaration') {
      return false;
    }
  }
  return false;
}

/** True when name node `id` is bound (declared) at its place: `:=` and range targets, var/const/parameter names, a type switch alias, a keyed literal's key. */
function bindsName(id: SyntaxNode): boolean {
  const p = id.parent;
  if (!p) return false;
  switch (p.type) {
    case 'expression_list': {
      const g = p.parent;
      if (!g) return false;
      if (g.type === 'short_var_declaration' || g.type === 'range_clause' || g.type === 'receive_statement') return inField(g, 'left', p);
      return g.type === 'type_switch_statement' && inField(g, 'alias', p);
    }
    case 'var_spec': case 'const_spec': case 'parameter_declaration': case 'variadic_parameter_declaration':
    case 'type_parameter_declaration': case 'function_declaration': case 'method_declaration':
      return inField(p, 'name', id);
    case 'literal_element': {   // `T{name: v}`: the key is a field name (or a constant map key: no value use either way)
      const kv = p.parent;
      return kv?.type === 'keyed_element' && inField(kv, 'key', p);
    }
    default: return false;
  }
}

/** Byte ranges where a name of `names` is local to the function or block that binds it (not a package-level binding). */
function localRanges(root: SyntaxNode, names: Set<string>): Map<string, [number, number][]> {
  const out = new Map<string, [number, number][]>();
  for (const id of root.descendantsOfType('identifier')) {
    if (!names.has(id.text) || !bindsName(id)) continue;
    const p = id.parent!;
    if (p.type === 'function_declaration' || p.type === 'method_declaration' || p.type === 'literal_element') continue;
    let scope: SyntaxNode | null = p;
    // a parameter is local to its whole function; any other binding to the nearest scope node around it
    if (p.type === 'parameter_declaration' || p.type === 'variadic_parameter_declaration') {
      while (scope && !FUNCTION_TYPES.has(scope.type)) scope = scope.parent;
    } else {
      while (scope && !SCOPE_TYPES.has(scope.type)) scope = scope.parent;
    }
    if (scope) out.set(id.text, [...(out.get(id.text) ?? []), [scope.startIndex, scope.endIndex]]);
  }
  return out;
}

const USE_RULES: UseRules = {
  identifiers: ['identifier'],
  shadowed: localRanges,
  declares: bindsName,
  notValue: NOT_VALUE,
  extend: (chain) => {
    const p = chain.parent;
    return p?.type === 'selector_expression' && inField(p, 'operand', chain) ? p : null;
  },
  chainName,
  isCallee: (chain) => (chain.parent?.type === 'call_expression' && inField(chain.parent, 'function', chain)),
};

/** The name a Go package gets from its import path when no alias says otherwise (a guess: the package clause may differ). */
export function packageNameOf(spec: string): string {
  const seg = spec.split('/');
  let last = seg[seg.length - 1];
  if (/^v(?:[2-9]|\d\d+)$/.test(last) && seg.length > 1) last = seg[seg.length - 2];   // .../redis/v8 -> redis
  last = last.replace(/\.v\d+$/, '').replace(/^go-/, '').replace(/-go$/, '');           // gopkg.in/yaml.v3, go-multierror
  return last.replace(/[-.]/g, '_');
}

/** The names the file's import declarations bind: alias or package name -> path. `.` and `_` imports bind no name. */
function importBindings(host: PackHost, root: SyntaxNode): ImportBinding[] {
  const out: ImportBinding[] = [];
  for (const decl of root.children) {
    if (decl.type !== 'import_declaration') continue;
    for (const spec of decl.descendantsOfType('import_spec')) {
      const path = importPath(spec);
      if (!path) continue;
      const alias = spec.childForFieldName('name');
      if (alias && (alias.type === 'dot' || alias.type === 'blank_identifier')) continue;
      out.push({ local: alias ? alias.text : packageNameOf(path), imported: '*', spec: path });
    }
  }
  return out;
}

/** The class of `T`, `*T`, `T[A]`, `*T[A]` (a type declared in this package); null for `pkg.T`, `[]T`, `map[...]`, `func(...)`. */
function plainTypeName(t: SyntaxNode | null): string | null {
  while (t && (t.type === 'pointer_type' || t.type === 'parenthesized_type')) t = t.namedChild(0);
  if (t?.type === 'generic_type') t = t.childForFieldName('type');
  return t?.type === 'type_identifier' && !BUILTINS.has(t.text) ? t.text : null;   // `x int`, `err error`: a predeclared type has no methods of the file
}

/** The type of a composite literal, `&T{}` or `new(T)`: the class an expression creates; null for anything else. */
function createdClass(e: SyntaxNode | null): string | null {
  if (!e) return null;
  if (e.type === 'unary_expression') return createdClass(e.childForFieldName('operand'));
  if (e.type === 'composite_literal') return plainTypeName(e.childForFieldName('type'));
  if (e.type === 'call_expression' && e.childForFieldName('function')?.text === 'new') return plainTypeName(e.childForFieldName('arguments')?.namedChild(0) ?? null);
  return null;
}

/**
 * `x := T{...}` / `&T{}` / `new(T)`, `var x T`, `var x = T{}`, and a parameter `x T` / `*T` bind x to an instance of T.
 * A receiver is no instance (the `this` rule has it); a name bound twice to different types is dropped by the collector.
 */
function instanceOf(n: SyntaxNode): InstanceBinding | null {
  if (n.type === 'short_var_declaration') {
    const left = n.childForFieldName('left')?.namedChildren ?? [];
    const right = n.childForFieldName('right')?.namedChildren ?? [];
    const cls = left.length === 1 && right.length === 1 && left[0].type === 'identifier' ? createdClass(right[0]) : null;
    return cls ? { name: left[0].text, className: cls } : null;
  }
  const names = n.childrenForFieldName('name');
  if (names.length !== 1 || names[0].type !== 'identifier') return null;
  if (n.type === 'parameter_declaration') {
    if (n.parent?.parent?.type === 'method_declaration' && n.parent.parent.childForFieldName('receiver')?.startIndex === n.parent.startIndex) return null;
    const cls = plainTypeName(n.childForFieldName('type'));
    return cls ? { name: names[0].text, className: cls } : null;
  }
  if (n.type === 'var_spec') {
    const cls = plainTypeName(n.childForFieldName('type')) ?? createdClass(n.childForFieldName('value')?.namedChildren[0] ?? null);
    return cls ? { name: names[0].text, className: cls } : null;
  }
  return null;
}

function callRules(host: PackHost): CallRules {
  return {
    calls: ['call_expression', 'type_conversion_expression'],
    callee: calleeOf,
    receiver: isReceiver,
    instanceNodes: ['short_var_declaration', 'var_spec', 'parameter_declaration'],
    instance: instanceOf,
    bindings: (root) => importBindings(host, root),
    builtins: BUILTINS,
    uses: (root, names) => host.collectNameUses(root, names, USE_RULES),
  };
}

/**
 * Call sites of one Go file through the kit's calls collector (see the header for what resolves). Also the import
 * bindings, the external bindings of the called builtins and the value uses of imported and own names. Owner: the nearest
 * function, method or test case of the outline (a closure belongs to its enclosing function), else MODULE_CALLER
 * (package-level `var x = f()`).
 */
export function createCalls(host: PackHost): (tree: Tree, outline: FileOutline) => FileCalls {
  const rules = callRules(host);
  return (tree, outline) => dropShadowed(tree, host.createCallsCollector(tree, outline, rules, 'go-calls'));
}

/** `x := x(a)` / `var x = x(a)`: the name a statement binds is not yet in scope in its own right-hand side. */
function initializesItself(node: SyntaxNode, name: string): boolean {
  for (let p: SyntaxNode | null = node.parent; p; p = p.parent) {
    if (p.type === 'short_var_declaration') return (p.childForFieldName('left')?.namedChildren ?? []).some((n) => n.text === name);
    if (p.type === 'var_spec') return p.childrenForFieldName('name').some((n) => n.text === name);
    if (p.type === 'block' || FUNCTION_TYPES.has(p.type)) return false;
  }
  return false;
}

/**
 * b1130: a bare callee `f()` whose name a local variable, parameter or closure binds around the call is that local, not the
 * function `f` of the file or the package: its callee is dropped (null). Before the package scope existed this was a rare wrong
 * same-file edge; with it the name would also be looked up in every other file of the package.
 */
function dropShadowed(tree: Tree, fc: FileCalls): FileCalls {
  const names = new Set(fc.calls.filter((c) => c.callee !== null && !c.callee.includes('.') && c.at).map((c) => c.callee as string));
  if (names.size === 0) return fc;
  const ranges = localRanges(tree.rootNode, names);
  if (ranges.size === 0) return fc;
  for (const c of fc.calls) {
    const rs = c.callee !== null && c.at ? ranges.get(c.callee) : undefined;
    const node = rs ? tree.rootNode.descendantForPosition({ row: c.at!.line - 1, column: c.at!.column - 1 }) : null;
    if (!rs || !node) continue;
    if (rs.some(([from, to]) => node.startIndex >= from && node.startIndex < to) && !initializesItself(node, c.callee!)) c.callee = null;
  }
  return fc;
}

/**
 * b1130 (LG-2c): the package scope of a Go file: the folder and the package clause (a folder can hold `p` and `p_test`).
 * Every file of the scope offers its functions and methods to the others, except a `_test.go` file, whose names only
 * other `_test.go` files of the scope see (a file of `package p_test` has its own scope: it reaches `p` through an import).
 * Two files declaring the same name (build-tag variants `x_linux.go` / `x_windows.go`) make the name ambiguous: unresolved.
 */
export function packageScope(tree: Tree, outline: FileOutline): PackageScope | null {
  const clause = tree.rootNode.children.find((c) => c.type === 'package_clause');
  const name = clause?.namedChildren.find((c) => c.type === 'package_identifier')?.text;
  if (!name || name === '_') return null;
  const slash = outline.file.lastIndexOf('/');
  return { key: `${slash < 0 ? '' : outline.file.slice(0, slash)}\0${name}`, ...(outline.file.endsWith('_test.go') && { hidden: true as const }) };
}
