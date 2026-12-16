import type { CalleeHit, CallRules, FileCalls, FileOutline, ImportBinding, InstanceBinding, PackHost, SyntaxNode, Tree, UseRules } from './kit';
import { inlineModules, relativeToFile } from './imports';
import { typeName } from './outline';

// b593 (LG-3): Rust calls through the kit's calls collector; the judge (callGraph/callResolve.ts) is unchanged and sees
// the same shapes as for Python: `f`, `Type.f`, `this.f`, `x.f`, `module.f`.
//
// What is a call: a `call_expression` whose callee is a name (`f()`, `Type::new()`, `a::b::f()`, `x.m()`, `self.a.m()`,
// each with or without turbofish); a callee that is no name (`f()()`, `(self.cb)(1)`, `a.b().c()` for `c`, `<T as Tr>::f()`)
// is a call with a null callee. A macro invocation is NOT a call (b593), but the tree-sitter grammar leaves the arguments
// of a macro as a flat token tree, so the calls inside the macros of the standard library whose arguments are
// expressions (`assert_eq!(f(1), 2)`, `println!("{}", x.len())`, `vec![Foo::new()]`) are read from the tokens: an
// identifier path followed by a parenthesised token tree. Calls inside a user's or another crate's macro are not read.
//
// How a callee is written (names are joined with '.', the judge's separator; the kit writes the receiver as `this`):
//   `f`                     -> f
//   `Type::f`, `module::f`  -> Type.f, module.f          (two names, the head not crate/self/super)
//   `self.m`, `Self::f`     -> this.m, this.f            (the caller `Type.method` gives the type)
//   `crate::util::f`        -> crate::util.f             (any longer path, or one that starts with crate/self/super:
//                                                         the module path as written joined by '::', then '.', then the name)
//   `x.m`, `x.a.m`          -> x.m, x.a.m
// A path longer than two names gets a binding of its own (`byResolver`, spec = the module path as `use` would write it,
// with a leading imported name expanded: `use crate::models; models::Order::new()` -> crate::models::Order), so the
// import resolver of the file answers for it. The binding's imported name is '*' for a module path (lower-case last
// name) and the type for `Type` (upper-case last name): `crate::models::Order::new()` -> Order.new in models.rs.
//
// b1188: a fn of an inline `mod a { mod b { } }` is the outline's `a.b.f`. A call that names one of the file's own (`f()`
// inside the mod, `a::b::f()`, `self::f()`, `super::f()`, `f()` after `use a::b::f`) is written by that name
// (moduleQualifier), and the judge finds it in the file. Calls into the inline mods of another file (`crate::x::a::f()`,
// a glob re-export `pub use imp::*`) reach the fn by its old plain name, CodeElement.alias, as before.

/** Names a call may be headed by with no `use` and no declaration: the prelude, the primitive types and the std crates. */
const BUILTINS: ReadonlySet<string> = new Set([
  'Some', 'Ok', 'Err', 'Vec', 'String', 'Box', 'Option', 'Result', 'drop', 'Default', 'From', 'Into', 'TryFrom', 'TryInto',
  'Iterator', 'IntoIterator', 'ToString', 'ToOwned', 'Clone', 'PartialEq', 'PartialOrd', 'Ord', 'AsRef', 'AsMut', 'Drop',
  'Fn', 'FnMut', 'FnOnce', 'Extend', 'FromIterator', 'DoubleEndedIterator', 'ExactSizeIterator',
  'i8', 'i16', 'i32', 'i64', 'i128', 'isize', 'u8', 'u16', 'u32', 'u64', 'u128', 'usize', 'f32', 'f64', 'bool', 'char', 'str',
  'std', 'core', 'alloc',
]);

/** Macros of the standard library whose arguments are expressions: the calls written inside them are read from the tokens. */
const EXPRESSION_MACROS: ReadonlySet<string> = new Set([
  'println', 'print', 'eprintln', 'eprint', 'format', 'format_args', 'write', 'writeln', 'assert', 'assert_eq', 'assert_ne',
  'debug_assert', 'debug_assert_eq', 'debug_assert_ne', 'vec', 'panic', 'dbg', 'unreachable', 'todo', 'unimplemented',
]);

/** `Type::new(...)` and friends: associated functions that, by convention, return the type itself. */
const CONSTRUCTOR = /^(?:new|default|from|with_\w+)$/;

const STD_CRATES = new Set(['std', 'core', 'alloc']);
const NAME_TOKENS = new Set(['identifier', 'self', 'crate', 'super']);
const PATH_HEADS = new Set(['crate', 'self', 'super']);
const upper = (s: string): boolean => /^[A-Z]/.test(s);

/** True when two nodes are the same node. */
const same = (a: SyntaxNode | null, b: SyntaxNode | null): boolean => !!a && !!b && a.startIndex === b.startIndex && a.endIndex === b.endIndex && a.type === b.type;
const inField = (parent: SyntaxNode | null, field: string, child: SyntaxNode): boolean => same(parent?.childForFieldName(field) ?? null, child);

/** The names of a path node (`a::b::C`, generics dropped), or null when it is not a plain path (`<T as Tr>::f`, `::global`). */
function pathNames(n: SyntaxNode | null): string[] | null {
  if (!n) return null;
  switch (n.type) {
    case 'identifier': case 'type_identifier': case 'crate': case 'self': case 'super': case 'metavariable':
      return [n.text];
    case 'generic_type': case 'generic_type_with_turbofish':
      return pathNames(n.childForFieldName('type'));
    case 'scoped_identifier': case 'scoped_type_identifier': {
      const path = n.childForFieldName('path');
      const name = n.childForFieldName('name');
      const head = pathNames(path);
      return path && head && name ? [...head, name.text] : null;
    }
    default:
      return null;
  }
}

/** The leftmost name node of a path or member chain. */
function leftmost(n: SyntaxNode): SyntaxNode {
  let cur = n;
  for (;;) {
    const next = cur.childForFieldName('path') ?? cur.childForFieldName('value') ?? (cur.type === 'generic_type' ? cur.childForFieldName('type') : null);
    if (!next) return cur;
    cur = next;
  }
}

/** A callee, with the names of its path when it was written as one of two or more names (null: a plain name or a member). */
interface Callee extends CalleeHit { segs: string[] | null }
const NONE: Callee = { name: null, nameNode: null, head: null, segs: null };

/** Callee of a path call `segs` (names of the path, `nameNode` the last one, `head` the first). */
function pathCallee(segs: string[], nameNode: SyntaxNode, head: SyntaxNode): Callee {
  const last = segs[segs.length - 1];
  if (segs.length === 1) return { name: last, nameNode, head, segs: null };
  if (segs[0] === 'Self' && segs.length === 2) return { name: `this.${last}`, nameNode, head, segs: null };
  if (segs.length === 2 && !PATH_HEADS.has(segs[0])) return { name: `${segs[0]}.${last}`, nameNode, head, segs };
  return { name: `${segs.slice(0, -1).join('::')}.${last}`, nameNode, head, segs };
}

/** Callee of a member chain `a.b.m` (the names in order; the first may be `self`). */
function memberCallee(names: string[], nameNode: SyntaxNode, head: SyntaxNode): Callee {
  return { name: names.map((x, i) => (i === 0 && x === 'self' ? 'this' : x)).join('.'), nameNode, head, segs: null };
}

/** The names of a member chain `self.a.b`, root identifier or `self` first; null for a call result, an index, `.0`. */
function memberNames(n: SyntaxNode | null): string[] | null {
  if (!n) return null;
  if (n.type === 'identifier' || n.type === 'self') return [n.text];
  if (n.type !== 'field_expression') return null;
  const field = n.childForFieldName('field');
  const head = memberNames(n.childForFieldName('value'));
  return field?.type === 'field_identifier' && head ? [...head, field.text] : null;
}

/** The callee of a `call_expression`. */
function calleeOfCall(call: SyntaxNode): Callee {
  let fn = call.childForFieldName('function');
  while (fn?.type === 'generic_function') fn = fn.childForFieldName('function');
  if (!fn) return NONE;
  if (fn.type === 'identifier') return pathCallee([fn.text], fn, fn);
  if (fn.type === 'field_expression') {
    const names = memberNames(fn);
    const field = fn.childForFieldName('field');
    return names && field ? memberCallee(names, field, leftmost(fn)) : NONE;
  }
  if (fn.type === 'scoped_identifier') {
    const segs = pathNames(fn);
    const name = fn.childForFieldName('name');
    return segs && name ? pathCallee(segs, name, leftmost(fn)) : NONE;
  }
  return NONE;
}

/** True for a token tree written with round brackets. */
const isArguments = (n: SyntaxNode | null): boolean => n?.type === 'token_tree' && n.firstChild?.type === '(';

/** The macro a token tree belongs to (through enclosing token trees), by its last name. */
function macroOf(tt: SyntaxNode): string | null {
  let p = tt.parent;
  while (p?.type === 'token_tree') p = p.parent;
  if (p?.type !== 'macro_invocation') return null;
  const m = p.childForFieldName('macro');
  return m ? m.text.split('::').pop() ?? null : null;
}

/** The callee a token tree is the arguments of, in the flat tokens of a macro: `f(`, `a::b(`, `x.m(`, `self.a.m(`. */
function calleeOfTokens(tt: SyntaxNode): Callee {
  const last = tt.previousSibling;
  if (!last || !NAME_TOKENS.has(last.type)) return NONE;
  const nodes = [last];
  let sep: string | null = null;
  for (let cur = last.previousSibling; cur && (cur.type === '.' || cur.type === '::'); cur = nodes[0].previousSibling) {
    const before = cur.previousSibling;
    if (sep !== null && sep !== cur.type) return NONE;
    if (!before || !NAME_TOKENS.has(before.type)) return cur.type === '.' && before ? { ...NONE, nameNode: null } : NONE;   // `g(1).h(2)`: a call whose callee is no name
    sep = cur.type;
    nodes.unshift(before);
  }
  const names = nodes.map((x) => x.text);
  return sep === '.' ? memberCallee(names, last, nodes[0]) : pathCallee(names, last, nodes[0]);
}

/** A token tree is a call when it is the arguments of a name inside an expression macro of the standard library. */
function tokenCall(tt: SyntaxNode): boolean {
  if (!isArguments(tt)) return false;
  const prev = tt.previousSibling;
  if (!prev || (!NAME_TOKENS.has(prev.type) && prev.type !== 'token_tree')) return false;
  const macro = macroOf(tt);
  if (macro === null || !EXPRESSION_MACROS.has(macro)) return false;
  // `g(1).h(2)`: the arguments `(2)` of `h` follow a name; `(1)(2)` and a bare `(a, b)` are no calls
  return NAME_TOKENS.has(prev.type);
}

function isCall(n: SyntaxNode): boolean {
  return n.type === 'call_expression' || tokenCall(n);
}

function calleeOf(n: SyntaxNode): Callee {
  return n.type === 'call_expression' ? calleeOfCall(n) : calleeOfTokens(n);
}

// -- bindings ----------------------------------------------------------------------------------------------------------

/** One name of a `use` tree: its path as written, the node of the last name, the alias, and whether it is a glob. */
interface UseItem { segs: string[]; node: SyntaxNode | null; alias: string | null; glob: boolean }

/** The paths of a use-tree node, like imports.ts reads them, with the node of the last name and the alias. */
function useItems(node: SyntaxNode, prefix: string[]): UseItem[] {
  switch (node.type) {
    case 'identifier': case 'crate': case 'super': case 'metavariable':
      return [{ segs: [...prefix, node.text], node, alias: null, glob: false }];
    case 'self':
      return [{ segs: prefix.length ? prefix : ['self'], node, alias: null, glob: false }];
    case 'scoped_identifier': {
      const p = node.childForFieldName('path');
      const name = node.childForFieldName('name');
      if (!name) return [];
      const head = p ? useItems(p, prefix)[0]?.segs ?? prefix : node.text.startsWith('::') ? [...prefix, ''] : prefix;
      return [{ segs: name.type === 'self' ? head : [...head, name.text], node: name, alias: null, glob: false }];
    }
    case 'use_as_clause': {
      const p = node.childForFieldName('path');
      const alias = node.childForFieldName('alias')?.text ?? null;
      return p ? useItems(p, prefix).map((i) => ({ ...i, alias })) : [];
    }
    case 'use_wildcard': {
      const inner = node.namedChild(0);
      return (inner ? useItems(inner, prefix) : prefix.length ? [{ segs: prefix, node: null, alias: null, glob: false }] : []).map((i) => ({ ...i, glob: true }));
    }
    case 'use_list':
      return node.namedChildren.flatMap((c) => useItems(c, prefix));
    case 'scoped_use_list': {
      const p = node.childForFieldName('path');
      const list = node.childForFieldName('list');
      const head = p ? useItems(p, prefix)[0]?.segs ?? prefix : prefix;
      return list ? useItems(list, head) : [];
    }
    default:
      return [];
  }
}

/** Adds a binding; a local that two bindings give different specs is left out (null). */
function addBinding(into: Map<string, ImportBinding | null>, b: ImportBinding): void {
  const prev = into.get(b.local);
  if (prev === undefined) into.set(b.local, b);
  else if (prev !== null && (prev.spec !== b.spec || prev.imported !== b.imported)) into.set(b.local, null);
}

/**
 * The names the file binds that a call can start from, specs exactly as imports.ts writes them (so the import record gives
 * the target): `use a::b::C` (local C, imported C), `use a::b::m as n` (local n), a `use` of a module (imported '*', unless
 * the file calls the name itself: then it is a function), `mod x;` (spec `mod x`), the inline modules (spec `self`: the
 * file; the callee of a fn of the mod is written `a.f` by moduleQualifier), plus the path bindings of calls (see the header). A glob brings no name.
 */
function bindingsOf(host: PackHost, root: SyntaxNode): ImportBinding[] {
  const calls = root.descendantsOfType(['call_expression', 'token_tree']).filter(isCall).map((n) => ({ n, c: calleeOf(n) }));
  const called = new Set(calls.filter(({ c }) => c.name !== null && !c.name.includes('.')).map(({ c }) => c.name as string));
  const out = new Map<string, ImportBinding | null>();
  const globs: string[][] = [];   // the inline-module chain of each glob `use`: it brings names in scope there and below

  for (const decl of root.descendantsOfType('use_declaration')) {
    const arg = decl.childForFieldName('argument');
    if (!arg) continue;
    const chain = inlineModules(decl);
    for (const item of useItems(arg, [])) {
      if (item.glob) { globs.push(chain); continue; }
      const segs = relativeToFile(item.segs, chain);
      if (segs.length === 1 && segs[0] === 'self' && chain.length) continue;
      const last = item.segs[item.segs.length - 1];
      const local = item.alias ?? last;
      if (!local || local === '_' || PATH_HEADS.has(local)) continue;
      const moduleLike = !upper(last) && /^[a-z_]/.test(last);
      const imported = moduleLike && !called.has(local) ? '*' : last;
      addBinding(out, { local, imported, spec: segs.join('::'), ...(item.node && item.node.type !== 'self' && { at: host.nodePosition(item.node) }) });
    }
  }
  const useSpec = new Map<string, string>();
  for (const [local, b] of out) if (b) useSpec.set(local, b.spec);

  for (const mod of root.descendantsOfType('mod_item')) {
    const name = mod.childForFieldName('name')?.text;
    if (!name) continue;
    if (mod.childForFieldName('body')) {
      if (!out.has(name)) addBinding(out, { local: name, imported: '*', spec: 'self', byResolver: true });
    } else {
      addBinding(out, { local: name, imported: '*', spec: 'mod ' + [...inlineModules(mod), name].join('::') });
    }
  }

  /** True when a glob `use` may have brought a module name in scope where `n` is written. */
  const globbed = (n: SyntaxNode): boolean => {
    const at = inlineModules(n);
    return globs.some((g) => g.every((m, i) => at[i] === m));
  };
  for (const { n, c } of calls) {
    const segs = c.segs;
    if (!segs) continue;
    const head = segs[0];
    if (head === 'Self' || out.get(head) === null) continue;
    if (segs.length === 2 && !PATH_HEADS.has(head)) {
      // `m::f()`: a module no `use` or `mod` of the file names (an extern crate, or a module reached by its path)
      if (upper(head) || out.has(head) || BUILTINS.has(head) || globbed(n)) continue;
      addBinding(out, { local: head, imported: '*', spec: head, byResolver: true });
      continue;
    }
    // a longer path, or one that starts with crate/self/super: a binding of the module path (see the header)
    const prefix = segs.slice(0, -1);
    let spec: string;
    if (PATH_HEADS.has(head)) spec = relativeToFile(prefix, inlineModules(n)).join('::');
    else if (useSpec.has(head)) spec = [useSpec.get(head), ...prefix.slice(1)].join('::');
    else if (out.has(head) || STD_CRATES.has(head) || (!upper(head) && !globbed(n))) spec = prefix.join('::');
    else continue;
    const lastName = prefix[prefix.length - 1];
    addBinding(out, { local: prefix.join('::'), imported: upper(lastName) ? lastName : '*', spec, byResolver: true });
  }
  return [...out.values()].filter((b): b is ImportBinding => b !== null);
}

// -- b1188: callees named by the inline-module path ---------------------------------------------------------------------

/** True when `prefix` is the start of `chain`. */
const startsWith = (chain: string[], prefix: string[]): boolean => prefix.every((m, i) => chain[i] === m);

/**
 * The places a path written in the inline modules `chain` may name in the file, most likely first: `self::x` and
 * `super::x` the one they say (none when `super` leaves the file; `crate::` is left to the resolver), any other path the
 * module itself and then each module around it (Rust looks in the module only, but `use super::*` brings the names of
 * the outer modules in, as `mod tests` does).
 */
function inFilePaths(segs: string[], chain: string[]): string[][] {
  if (segs[0] === 'crate') return [];
  if (segs[0] === 'self') return [[...chain, ...segs.slice(1)]];
  if (segs[0] === 'super') {
    let i = 0;
    while (segs[i] === 'super') i++;
    return i <= chain.length ? [[...chain.slice(0, chain.length - i), ...segs.slice(i)]] : [];
  }
  const out: string[][] = [];
  for (let k = chain.length; k >= 0; k--) out.push([...chain.slice(0, k), ...segs]);
  return out;
}

/**
 * b1188: the callee rewriter of one file. A plain or path call (`f()`, `a::f()`, `self::f()`, `super::f()`, and `f()` after
 * a `use a::f` or `use super::f` of the file) that names a function of the file's own inline modules gets that function's
 * name, `a.b.f` (the outline's), so the judge finds it in the file; `self::f()` / `super::f()` that reach a fn of the file
 * itself get its plain name `f`. Any other callee is unchanged.
 */
function moduleQualifier(root: SyntaxNode, outline: FileOutline): (c: Callee, n: SyntaxNode) => Callee {
  const fns = new Set(outline.elements.filter((e) => e.kind === 'function' || e.kind === 'test').map((e) => e.name));
  if (![...fns].some((f) => f.includes('.'))) return (c) => c;
  // a path of one name is the plain name as written, unless `self::` / `super::` led to it (then it is the file's own fn)
  const find = (segs: string[], chain: string[]): string | null => {
    const min = segs[0] === 'self' || segs[0] === 'super' ? 1 : 2;
    for (const p of inFilePaths(segs, chain)) if (p.length >= min && fns.has(p.join('.'))) return p.join('.');
    return null;
  };
  // `use a::f` / `use self::a::f` / `use super::f` (an alias too) of a function of an inline module: chain of the use, local, name
  const used: { chain: string[]; local: string; name: string }[] = [];
  for (const decl of root.descendantsOfType('use_declaration')) {
    const arg = decl.childForFieldName('argument');
    if (!arg) continue;
    const chain = inlineModules(decl);
    for (const item of useItems(arg, [])) {
      const local = item.alias ?? item.segs[item.segs.length - 1];
      const name = item.glob || !local ? null : find(item.segs, chain);
      if (name) used.push({ chain, local, name });
    }
  }
  used.sort((a, b) => b.chain.length - a.chain.length);
  return (c, n) => {
    if (c.name === null) return c;
    const segs = c.segs ?? (c.name.includes('.') ? null : [c.name]);
    if (!segs) return c;
    const chain = inlineModules(n);
    const own = segs.length === 1 && chain.length ? find([...chain, segs[0]], []) : null;
    const viaUse = segs.length === 1 ? used.find((u) => u.local === segs[0] && startsWith(chain, u.chain))?.name ?? null : null;
    const name = own ?? viaUse ?? find(segs, chain);
    return name && name !== c.name ? { ...c, name } : c;
  };
}

// -- instances ---------------------------------------------------------------------------------------------------------

/** The type `Self` stands for at a node: the type of the impl around it, or the trait. */
function selfType(n: SyntaxNode): string | null {
  for (let p = n.parent; p; p = p.parent) {
    if (p.type === 'impl_item') return typeName(p.childForFieldName('type'));
    if (p.type === 'trait_item') return p.childForFieldName('name')?.text ?? null;
  }
  return null;
}

/** The class a written type names: `Foo`, `&Foo`, `&mut Foo`, `a::Foo`; null for anything else (`Vec<Foo>`, `dyn Tr`, `impl Tr`). */
function classOf(t: SyntaxNode | null): string | null {
  if (!t) return null;
  if (t.type === 'type_identifier') return t.text === 'Self' ? selfType(t) : t.text;
  if (t.type === 'reference_type') return classOf(t.childForFieldName('type'));
  if (t.type === 'scoped_type_identifier') return t.childForFieldName('name')?.text ?? null;
  return null;
}

/** The class of a value written `Type::new(..)` or `Type { .. }`. */
function classOfValue(v: SyntaxNode | null): string | null {
  if (v?.type === 'struct_expression') return classOf(v.childForFieldName('name'));
  if (v?.type !== 'call_expression') return null;
  const fn = v.childForFieldName('function');
  const segs = fn?.type === 'scoped_identifier' ? pathNames(fn) : null;
  if (!fn || !segs || segs.length !== 2 || !upper(segs[0]) || !CONSTRUCTOR.test(segs[1])) return null;
  return segs[0] === 'Self' ? selfType(fn) : segs[0];
}

/**
 * `let x = Type::new(..)`, `let x = Type { .. }`, `let x: Type = ..` and a parameter `x: Type` / `x: &Type` / `x: &mut Type`:
 * x is an instance of Type (a name two types claim is left out by the kit).
 */
function instanceOf(n: SyntaxNode): InstanceBinding | null {
  const pattern = n.childForFieldName('pattern');
  if (pattern?.type !== 'identifier') return null;
  const className = classOf(n.childForFieldName('type')) ?? (n.type === 'let_declaration' ? classOfValue(n.childForFieldName('value')) : null);
  return className ? { name: pattern.text, className } : null;
}

// -- value uses --------------------------------------------------------------------------------------------------------

/** Pattern nodes a bound name may sit in (`let (a, Some(b)) = ...`, `for (k, v) in ...`, `|&x|`). */
const PATTERN_TYPES = new Set(['tuple_pattern', 'tuple_struct_pattern', 'struct_pattern', 'slice_pattern', 'reference_pattern', 'or_pattern', 'mut_pattern', 'ref_pattern', 'captured_pattern', 'field_pattern']);
/** Items whose name node is a declaration. */
const NAMED_ITEMS = new Set(['function_item', 'function_signature_item', 'const_item', 'static_item', 'mod_item', 'enum_variant', 'macro_definition', 'let_declaration']);

/** True when name node `id` is bound as a variable here: a `let`, `if let` or `for` pattern, a parameter, a closure parameter, a match arm pattern. */
function bindsVariable(id: SyntaxNode): boolean {
  let n = id;
  if (n.parent?.type === 'tuple_struct_pattern' && inField(n.parent, 'type', n)) return false;   // `Some` of `Some(x)`
  while (n.parent && PATTERN_TYPES.has(n.parent.type)) n = n.parent;
  const p = n.parent;
  if (!p) return false;
  switch (p.type) {
    case 'let_declaration': case 'parameter': case 'for_expression': case 'let_condition': return inField(p, 'pattern', n);
    case 'closure_parameters': case 'match_pattern': return true;
    default: return false;
  }
}

/** True when name node `id` is the name an item declares. */
const declaresItem = (id: SyntaxNode): boolean => !!id.parent && NAMED_ITEMS.has(id.parent.type) && inField(id.parent, 'name', id);

/** Byte ranges where a name of `names` is a local variable: the whole function or closure that binds it. */
function localRanges(root: SyntaxNode, names: Set<string>): Map<string, [number, number][]> {
  const out = new Map<string, [number, number][]>();
  for (const id of root.descendantsOfType('identifier')) {
    if (!names.has(id.text) || !bindsVariable(id)) continue;
    let scope = id.parent;
    while (scope && scope.type !== 'function_item' && scope.type !== 'closure_expression') scope = scope.parent;
    if (scope) out.set(id.text, [...(out.get(id.text) ?? []), [scope.startIndex, scope.endIndex]]);
  }
  return out;
}

/** `a`, `a::b`, `a.b`, `a.b.c` as written (joined with '.'); null for anything else. */
function chainName(n: SyntaxNode): string | null {
  if (n.type === 'identifier') return n.text;
  if (n.type === 'scoped_identifier') return pathNames(n)?.join('.') ?? null;
  return memberNames(n)?.join('.') ?? null;
}

const USE_RULES: UseRules = {
  identifiers: ['identifier'],
  shadowed: localRanges,
  // a binding, an item's name, a name after `::` and a name inside a macro's tokens that is a path segment or a member are no value uses
  declares: (id) => bindsVariable(id) || declaresItem(id)
    || (id.parent?.type === 'scoped_identifier' && inField(id.parent, 'name', id))
    || (id.parent?.type === 'token_tree' && (id.previousSibling?.type === '.' || id.previousSibling?.type === '::' || id.nextSibling?.type === '::')),
  notValue: new Set(['use_declaration', 'extern_crate_declaration', 'attribute_item', 'inner_attribute_item', 'visibility_modifier', 'macro_definition', 'scoped_type_identifier']),
  extend: (chain) => {
    const p = chain.parent;
    if (p?.type === 'scoped_identifier' && inField(p, 'path', chain)) return p;
    return p?.type === 'field_expression' && inField(p, 'value', chain) && p.childForFieldName('field')?.type === 'field_identifier' ? p : null;
  },
  chainName,
  isCallee: (chain) => {
    const p = chain.parent;
    if (p?.type === 'generic_function' && inField(p, 'function', chain)) return p.parent?.type === 'call_expression' && inField(p.parent, 'function', p);
    if (p?.type === 'token_tree') return isArguments(chain.nextSibling);
    return p?.type === 'call_expression' && inField(p, 'function', chain);
  },
};

function callRules(host: PackHost): CallRules {
  return {
    calls: ['call_expression', 'token_tree'],
    accept: isCall,
    callee: calleeOf,
    receiver: () => false,   // `self` and `Self` are written `this` by calleeOf
    instanceNodes: ['let_declaration', 'parameter'],
    instance: instanceOf,
    bindings: (root) => bindingsOf(host, root),
    builtins: BUILTINS,
    uses: (root, names) => host.collectNameUses(root, names, USE_RULES),
  };
}

/**
 * Call sites of one Rust file (b593) through the kit's calls collector: functions, associated functions and methods (see
 * the header for how each is written), plus the calls inside the expression macros of the standard library. Also the
 * bindings (`use`, `mod`, inline modules, module paths), the instances (`let x = Type::new()`, `x: &Type`) and the value
 * uses of imported and own names. Owner: the nearest function, method or test case of the outline, else MODULE_CALLER.
 */
export function createCalls(host: PackHost): (tree: Tree, outline: FileOutline) => FileCalls {
  const rules = callRules(host);
  return (tree, outline) => {
    const qualify = moduleQualifier(tree.rootNode, outline);
    return host.createCallsCollector(tree, outline, { ...rules, callee: (n) => qualify(calleeOf(n), n) }, 'rust-calls');
  };
}
