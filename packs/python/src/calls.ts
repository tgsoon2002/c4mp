import type { CalleeHit, CallRules, FileCalls, FileOutline, ImportBinding, InstanceBinding, NameRef, PackHost, SyntaxNode, Tree, UseRules } from './kit';
import { getDottedNameSpec, getRelativeImportSpec } from './imports';

// b592 (LG-2): Python calls through the kit's calls collector. Python's scoping: a name bound anywhere in a function,
// lambda or comprehension is local to the whole of it (not to a block).

/** Python's builtin functions and exception classes: a call to one is external (its binding has spec '<builtin>'). */
const BUILTINS: ReadonlySet<string> = new Set([
  'abs', 'aiter', 'all', 'anext', 'any', 'ascii', 'bin', 'bool', 'breakpoint', 'bytearray', 'bytes', 'callable', 'chr',
  'classmethod', 'compile', 'complex', 'delattr', 'dict', 'dir', 'divmod', 'enumerate', 'eval', 'exec', 'filter',
  'float', 'format', 'frozenset', 'getattr', 'globals', 'hasattr', 'hash', 'help', 'hex', 'id', 'input', 'int',
  'isinstance', 'issubclass', 'iter', 'len', 'list', 'locals', 'map', 'max', 'memoryview', 'min', 'next', 'object',
  'oct', 'open', 'ord', 'pow', 'print', 'property', 'range', 'repr', 'reversed', 'round', 'set', 'setattr', 'slice',
  'sorted', 'staticmethod', 'str', 'sum', 'super', 'tuple', 'type', 'vars', 'zip', '__import__',
  'BaseException', 'BaseExceptionGroup', 'Exception', 'ExceptionGroup', 'ArithmeticError', 'AssertionError',
  'AttributeError', 'BlockingIOError', 'BrokenPipeError', 'BufferError', 'ChildProcessError', 'ConnectionAbortedError',
  'ConnectionError', 'ConnectionRefusedError', 'ConnectionResetError', 'EOFError', 'EnvironmentError', 'FileExistsError',
  'FileNotFoundError', 'FloatingPointError', 'GeneratorExit', 'IOError', 'ImportError', 'IndentationError', 'IndexError',
  'InterruptedError', 'IsADirectoryError', 'KeyError', 'KeyboardInterrupt', 'LookupError', 'MemoryError',
  'ModuleNotFoundError', 'NameError', 'NotADirectoryError', 'NotImplementedError', 'OSError', 'OverflowError',
  'PermissionError', 'ProcessLookupError', 'RecursionError', 'ReferenceError', 'RuntimeError', 'StopAsyncIteration',
  'StopIteration', 'SyntaxError', 'SystemError', 'SystemExit', 'TabError', 'TimeoutError', 'TypeError',
  'UnboundLocalError', 'UnicodeDecodeError', 'UnicodeEncodeError', 'UnicodeError', 'UnicodeTranslateError', 'ValueError',
  'ZeroDivisionError', 'Warning', 'UserWarning', 'DeprecationWarning', 'PendingDeprecationWarning', 'RuntimeWarning',
  'SyntaxWarning', 'FutureWarning', 'ImportWarning', 'UnicodeWarning', 'BytesWarning', 'ResourceWarning', 'EncodingWarning',
]);

/** Nodes a name is local to (Python scoping). A class body is not one: its names are not visible in its methods. */
export const SCOPE_TYPES = new Set(['function_definition', 'lambda', 'list_comprehension', 'set_comprehension', 'dictionary_comprehension', 'generator_expression']);
/** Target patterns a bound name may sit in (`a, (b, *c) = ...`, `*args`, `**kw`). */
const PATTERN_TYPES = new Set(['pattern_list', 'tuple_pattern', 'list_pattern', 'list_splat_pattern', 'dictionary_splat_pattern']);
export const IMPORT_TYPES = ['import_statement', 'import_from_statement'];
/** A name under one of these is never a value use. */
const NOT_VALUE = new Set([...IMPORT_TYPES, 'future_import_statement', 'global_statement', 'nonlocal_statement']);

/** True when field `field` of `parent` holds `child`. */
const inField = (parent: SyntaxNode, field: string, child: SyntaxNode): boolean =>
  parent.childForFieldName(field)?.startIndex === child.startIndex;

/** `f`, `a.b`, `self.m`, `a.b.c` as written; null when the node is anything else (a call result, a subscript, ...). */
function chainName(n: SyntaxNode | null): string | null {
  if (!n) return null;
  if (n.type === 'identifier') return n.text;
  if (n.type !== 'attribute') return null;
  const attr = n.childForFieldName('attribute');
  if (attr?.type !== 'identifier') return null;
  const head = chainName(n.childForFieldName('object'));
  return head === null ? null : `${head}.${attr.text}`;
}

/** The callee of a `call` node: the name chain, its last name (`at`) and its first name (the receiver rule). */
function calleeOf(call: SyntaxNode): CalleeHit {
  const fn = call.childForFieldName('function');
  const name = chainName(fn);
  if (!fn || name === null) return { name: null, nameNode: null, head: null };
  let head = fn;
  while (head.type === 'attribute') head = head.childForFieldName('object')!;
  return { name, nameNode: fn.type === 'identifier' ? fn : fn.childForFieldName('attribute'), head };
}

/** The name node of one parameter (`x`, `x=1`, `x: int`, `x: int = 1`, `*args`, `**kw`); null for `/` and `*`. */
function parameterName(p: SyntaxNode): SyntaxNode | null {
  if (p.type === 'identifier') return p;
  if (p.type === 'default_parameter' || p.type === 'typed_default_parameter') return p.childForFieldName('name');
  if (p.type === 'typed_parameter' || PATTERN_TYPES.has(p.type)) {
    const inner = p.namedChildren.find((c) => c.type === 'identifier' || PATTERN_TYPES.has(c.type));
    return inner ? parameterName(inner) : null;
  }
  return null;
}

/** True when function node `fn` is a method of a top-level class (the outline lists those as `Class.method`) and not
 *  a `@staticmethod`: its first parameter is then the receiver (`self`, or `cls` of a classmethod). */
function hasReceiver(fn: SyntaxNode): boolean {
  const decorated = fn.parent?.type === 'decorated_definition' ? fn.parent : null;
  if (decorated?.namedChildren.some((d) => d.type === 'decorator' && d.namedChild(0)?.type === 'identifier' && d.namedChild(0)!.text === 'staticmethod')) return false;
  const holder = decorated ?? fn;
  const cls = holder.parent?.type === 'block' ? holder.parent.parent : null;
  if (cls?.type !== 'class_definition') return false;
  const clsHolder = cls.parent?.type === 'decorated_definition' ? cls.parent : cls;
  return clsHolder.parent?.type === 'module';
}

/**
 * The receiver rule: the nearest function or lambda around `head` that has a parameter of that name decides; the head is
 * the receiver when that is the first parameter (a plain or typed name) of a method with a receiver. A closure in a
 * method without its own parameter of the name therefore keeps the method's `self`.
 */
function isReceiver(head: SyntaxNode): boolean {
  for (let p = head.parent; p; p = p.parent) {
    if (p.type !== 'function_definition' && p.type !== 'lambda') continue;
    const params = (p.childForFieldName('parameters')?.namedChildren ?? []).filter((c) => c.type !== 'comment');
    if (!params.some((c) => parameterName(c)?.text === head.text)) continue;
    const first = params[0];
    const plain = first.type === 'identifier' || (first.type === 'typed_parameter' && first.namedChild(0)?.type === 'identifier');
    return p.type === 'function_definition' && plain && parameterName(first)?.text === head.text && hasReceiver(p);
  }
  return false;
}

/** True when name node `id` is bound here: an assignment, `for` or `with ... as` / `except ... as` target, a walrus
 *  name, a parameter, a `def` or `class` name. */
function bindsName(id: SyntaxNode): boolean {
  let n = id;
  while (n.parent && PATTERN_TYPES.has(n.parent.type)) n = n.parent;
  const p = n.parent;
  if (!p) return false;
  switch (p.type) {
    case 'assignment': case 'augmented_assignment': case 'for_statement': case 'for_in_clause': return inField(p, 'left', n);
    case 'named_expression': case 'function_definition': case 'class_definition':
    case 'default_parameter': case 'typed_default_parameter': return inField(p, 'name', n);
    case 'as_pattern_target': case 'parameters': case 'lambda_parameters': case 'typed_parameter': return true;
    default: return false;
  }
}

/**
 * One name an import statement binds: the local name node, the imported name ('*' for `import m`), its node and the spec.
 * `bare`: from `from . import x`, where x is the module .x or a name of __init__.py (submodules.ts tells which).
 */
interface ImportedName { local: SyntaxNode; imported: string; spec: string; name?: SyntaxNode; bare?: true }

/** The module a `from ... import` statement names ('' when there is none): `a.b`, `.m`, `..`. */
export function fromSpec(stmt: SyntaxNode): string {
  const mod = stmt.childForFieldName('module_name');
  return mod?.type === 'dotted_name' ? getDottedNameSpec(mod) : mod?.type === 'relative_import' ? getRelativeImportSpec(mod) : '';
}

/**
 * The names an import statement binds, specs as imports.ts writes them: `import a.b` -> local a, spec a.b;
 * `import m as x` -> local x; `from m import f as g` -> local g, imported f; `from . import x` -> imported x, spec .x,
 * bare; `from m import *` -> none.
 */
export function importedNames(stmt: SyntaxNode): ImportedName[] {
  const out: ImportedName[] = [];
  const names = stmt.childrenForFieldName('name');
  if (stmt.type === 'import_statement') {
    for (const n of names) {
      const dotted = n.type === 'aliased_import' ? n.childForFieldName('name') : n;
      const local = n.type === 'aliased_import' ? n.childForFieldName('alias') : n.namedChild(0);
      if (dotted?.type === 'dotted_name' && local) out.push({ local, imported: '*', spec: getDottedNameSpec(dotted) });
    }
    return out;
  }
  const spec = fromSpec(stmt);
  if (!spec) return out;
  for (const n of names) {
    const dotted = n.type === 'aliased_import' ? n.childForFieldName('name') : n;
    const local = n.type === 'aliased_import' ? n.childForFieldName('alias') : n.namedChild(0);
    if (dotted?.type !== 'dotted_name' || !local) continue;
    const imported = getDottedNameSpec(dotted);
    const name = dotted.namedChild(0) ?? dotted;
    // `from . import x`: imports.ts writes the spec '.x'
    if (/^\.+$/.test(spec)) out.push({ local, imported, spec: spec + imported, name, bare: true });
    else out.push({ local, imported, spec, name });
  }
  return out;
}

/** The top-level import statements' bindings (nothing deeper is read, like the TypeScript reader). */
function importBindings(host: PackHost, root: SyntaxNode): ImportBinding[] {
  return root.children.filter((s) => IMPORT_TYPES.includes(s.type)).flatMap(importedNames)
    .map(({ local, imported, spec, name, bare }) => (bare ? { local: local.text, imported: '*', spec }
      : { local: local.text, imported, spec, ...(name && { at: host.nodePosition(name) }) }));
}

const identifiers = new WeakMap<SyntaxNode, SyntaxNode[]>();

/** b1297: the file's identifiers in file order, read from the tree once per root node (uses, ownUses and nameRefs walk them). */
function identifiersOf(root: SyntaxNode): SyntaxNode[] {
  let ids = identifiers.get(root);
  if (!ids) identifiers.set(root, ids = root.descendantsOfType('identifier'));
  return ids;
}

/** Byte ranges where a name of `names` is local to a function, lambda or comprehension that binds it (not declared
 *  `global` / `nonlocal` there). A top-level binding is the name itself, never a shadow. */
function localRanges(root: SyntaxNode, names: Set<string>): Map<string, [number, number][]> {
  const out = new Map<string, [number, number][]>();
  const add = (id: SyntaxNode, from: SyntaxNode): void => {
    if (!names.has(id.text)) return;
    let scope = from.parent;
    while (scope && !SCOPE_TYPES.has(scope.type)) scope = scope.parent;
    if (!scope) return;
    const freed = scope.descendantsOfType(['global_statement', 'nonlocal_statement']).some((s) => s.namedChildren.some((c) => c.text === id.text));
    if (!freed) out.set(id.text, [...(out.get(id.text) ?? []), [scope.startIndex, scope.endIndex]]);
  };
  for (const id of identifiersOf(root)) {
    if (!names.has(id.text) || !bindsName(id)) continue;
    // a def or class name is bound in the scope around the definition; any other name in the scope it sits in
    const def = id.parent!.type === 'function_definition' || id.parent!.type === 'class_definition' ? id.parent! : id;
    add(id, def);
  }
  for (const stmt of root.descendantsOfType(IMPORT_TYPES)) for (const n of importedNames(stmt)) add(n.local, stmt);
  return out;
}

const USE_RULES: UseRules = {
  identifiers: ['identifier'],
  shadowed: localRanges,
  // a binding, a keyword argument's name (`f(key=1)`) and a member name (`x.name`) are no value uses
  declares: (id) => bindsName(id)
    || (id.parent?.type === 'keyword_argument' && inField(id.parent, 'name', id))
    || (id.parent?.type === 'attribute' && inField(id.parent, 'attribute', id)),
  notValue: NOT_VALUE,
  extend: (chain) => {
    const p = chain.parent;
    return p?.type === 'attribute' && inField(p, 'object', chain) && p.childForFieldName('attribute')?.type === 'identifier' ? p : null;
  },
  chainName,
  isCallee: (chain) => chain.parent?.type === 'call' && inField(chain.parent, 'function', chain),
};

/** What a scope says about a name: bound there (from byte `end` on in a class body), declared `global`, or imported. */
interface ScopeName { end: number; typeParam?: true; global?: true; source?: ImportedName }

/** The function, lambda, comprehension or class body around `n`; null at module level. */
function scopeAround(n: SyntaxNode): SyntaxNode | null {
  let p = n.parent;
  while (p && !SCOPE_TYPES.has(p.type) && p.type !== 'class_definition') p = p.parent;
  return p;
}

/** The `def` or `class` whose type parameter `id` is (`T` in `def f[T: Bound](...)`), else null. */
function typeParamOwner(id: SyntaxNode): SyntaxNode | null {
  let n = id;
  while (n.parent && (n.parent.type === 'type' || n.parent.type === 'constrained_type') && n.parent.startIndex === n.startIndex) n = n.parent;
  const owner = n.parent?.type === 'type_parameter' ? n.parent.parent : null;
  return owner?.type === 'function_definition' || owner?.type === 'class_definition' ? owner : null;
}

/** `case name:` binds the name. */
const isCapture = (id: SyntaxNode): boolean =>
  id.parent?.type === 'dotted_name' && id.parent.namedChildCount === 1 && id.parent.parent?.type === 'case_pattern';

/**
 * What name `name` written at `at` means: 'local' (a name of a function, class body or type parameter list), an import
 * inside the function around it, or null for the module's name. A parameter's default and annotation are read outside
 * the function; a class body's names are seen in the body only, not in its methods.
 */
function nameMeaning(at: SyntaxNode, name: string, scopes: Map<number, Map<string, ScopeName>>): ImportedName | 'local' | null {
  let innermost = true;
  for (let child = at, p = at.parent; p; child = p, p = p.parent) {
    const isClass = p.type === 'class_definition';
    if (!isClass && !SCOPE_TYPES.has(p.type)) continue;
    const hit = scopes.get(p.id)?.get(name);
    const inBody = (p.type !== 'function_definition' && p.type !== 'lambda' && !isClass) || inField(p, 'body', child);
    if (hit?.global && inBody) return null;
    if (hit && (hit.typeParam || (inBody && (!isClass || (innermost && hit.end <= at.startIndex))))) return hit.source ?? 'local';
    if (inBody) innermost = false;
  }
  return null;
}

/** 'type' inside an annotation, else 'value'. */
function positionKind(n: SyntaxNode): 'type' | 'value' {
  for (let p = n.parent; p && p.type !== 'block' && p.type !== 'argument_list'; p = p.parent) if (p.type === 'type') return 'type';
  return 'value';
}

/** The last name `X` of a chain `a.b.X` that namespace import `spec` is read through (`import a.b`, or `import a.b as m`
 *  and `m.X`), else null. */
function moduleMember(head: SyntaxNode, spec: string): SyntaxNode | null {
  const rest = spec.split('.');
  const path = rest.shift() === head.text ? rest : [];   // `import a.b` is read as `a.b.X`
  let chain = head;
  for (const want of [...path, null]) {
    const p = chain.parent;
    if (p?.type !== 'attribute' || !inField(p, 'object', chain)) return null;
    const attr = p.childForFieldName('attribute');
    if (attr?.type !== 'identifier' || (want !== null && attr.text !== want)) return null;
    if (want === null) return attr;
    chain = p;
  }
  return null;
}

/** Names in string annotations (`x: "Foo"`, `List["Foo"]`), one-line strings without escapes; not in `Literal["..."]`. */
function quotedNames(host: PackHost, root: SyntaxNode): { name: string; at: SyntaxNode; line: number; column: number }[] {
  const out: { name: string; at: SyntaxNode; line: number; column: number }[] = [];
  for (const type of root.descendantsOfType('type')) {
    const str = type.namedChild(0);
    if (str?.type !== 'string' || /[\\\n]/.test(str.text)) continue;
    const generic = type.parent?.type === 'type_parameter' ? type.parent.parent : null;
    if (generic && /(^|\.)Literal$/.test(generic.namedChild(0)?.text ?? '')) continue;
    const content = str.namedChildren.find((c) => c.type === 'string_content');
    if (!content) continue;
    const { line, column } = host.nodePosition(content);
    for (const m of content.text.matchAll(/(?<![\w.])[A-Za-z_]\w*/g)) out.push({ name: m[0], at: str, line, column: column + m.index! });
  }
  return out;
}

/**
 * b1297: FileCalls.nameRefs of a Python file. Imports below the top level (in a function, `if TYPE_CHECKING:`, `try:`)
 * have no binding, so their names are listed here ('import') and their uses carry `from` like those of the bindings.
 */
function nameRefs(host: PackHost, root: SyntaxNode, outline: FileOutline, bindings: ImportBinding[]): NameRef[] {
  const nodePosition = host.nodePosition;
  const bound = new Map(bindings.map((b) => [b.local, b]));
  const own = host.ownRefNames(outline);
  const names = new Set([...own, ...bound.keys()]);
  const scopes = new Map<number, Map<string, ScopeName>>();
  const setName = (scope: SyntaxNode, name: string, info: ScopeName): void => {
    const known = scopes.get(scope.id) ?? new Map<string, ScopeName>();
    scopes.set(scope.id, known);
    const old = known.get(name);
    if (!old || info.global) known.set(name, info);
  };
  const out: NameRef[] = [];

  for (const stmt of root.descendantsOfType(IMPORT_TYPES)) {
    if (stmt.parent?.type === 'module') {
      for (const n of importedNames(stmt)) if (n.bare) bound.set(n.local.text, { local: n.local.text, imported: n.imported, spec: n.spec });
      continue;
    }
    const scope = scopeAround(stmt);
    for (const n of importedNames(stmt)) {
      const local = n.local.text;
      names.add(local);
      if (scope) setName(scope, local, { end: stmt.endIndex, source: n });
      else if (!bound.has(local) && !own.has(local)) bound.set(local, { local, imported: n.imported, spec: n.spec });
      if (n.name) out.push({ name: n.name.text, ...nodePosition(n.name), at: 'import', from: n.spec, ...(local !== n.name.text && { as: local }) });
    }
  }

  const used: SyntaxNode[] = [];
  const declared: { id: SyntaxNode; scope: SyntaxNode | null }[] = [];
  for (const id of identifiersOf(root)) {
    if (!names.has(id.text)) continue;
    const parent = id.parent!;
    const owner = typeParamOwner(id);
    if (owner) { setName(owner, id.text, { end: id.endIndex, typeParam: true }); continue; }
    if (parent.type === 'global_statement') {
      const scope = scopeAround(parent);
      if (scope) setName(scope, id.text, { end: id.endIndex, global: true });
      used.push(id);
      continue;
    }
    if (bindsName(id) || isCapture(id)) {
      const isDef = parent.type === 'function_definition' || parent.type === 'class_definition';
      const scope = scopeAround(isDef ? parent : id);
      declared.push({ id, scope });
      if (scope) {
        let stmt: SyntaxNode = id;   // in a class body the name counts after its statement: `X = X` reads the outer X
        while (stmt.parent && stmt.parent.type !== 'block' && stmt.parent.id !== scope.id) stmt = stmt.parent;
        setName(scope, id.text, { end: stmt.endIndex });
      }
      continue;
    }
    if (!USE_RULES.declares(id)) used.push(id);
  }

  const add = (name: string, at: SyntaxNode, pos: { line: number; column: number }, kind: NameRef['at']): void => {
    const meaning = nameMeaning(at, name, scopes);
    if (meaning === 'local') return;
    const source = meaning ?? bound.get(name);
    if (!source) { if (own.has(name)) out.push({ name, ...pos, at: kind }); return; }
    const isModule = source.imported === '*';
    const member = at.type === 'identifier' ? moduleMember(at, isModule ? source.spec : '') : null;
    if (member && isModule) out.push({ name: member.text, ...nodePosition(member), at: kind, from: source.spec });
    else out.push({
      name, ...pos, at: kind, from: source.spec, ...(source.imported !== name && { imported: source.imported }),
      ...(member && { member: { name: member.text, ...nodePosition(member) } }),   // b1306: the scan knows whether `name` is a module
    });
  };
  for (const id of used) {
    let p = id.parent;
    while (p && !NOT_VALUE.has(p.type) && !/_statement$/.test(p.type) && p.type !== 'block') p = p.parent;
    if (p && NOT_VALUE.has(p.type) && p.type !== 'global_statement') continue;   // part of an import or `nonlocal`
    add(id.text, id, nodePosition(id), positionKind(id));
  }
  for (const { id, scope } of declared) {
    if (!scope) { if (own.has(id.text) && !bound.has(id.text)) out.push({ name: id.text, ...nodePosition(id), at: 'declaration' }); }
    else if (scopes.get(scope.id)?.get(id.text)?.global) add(id.text, id, nodePosition(id), 'value');
  }
  for (const q of quotedNames(host, root)) if (names.has(q.name)) add(q.name, q.at, q, 'type');
  return out.sort((a, b) => a.line - b.line || a.column - b.column);
}

/** `x = C(...)` with a plain name on both sides: x is an instance of C (C may be a function: the judge then finds no
 *  method and leaves the call unresolved). */
function instanceOf(n: SyntaxNode): InstanceBinding | null {
  const left = n.childForFieldName('left');
  const right = n.childForFieldName('right');
  const ctor = right?.type === 'call' ? right.childForFieldName('function') : null;
  return left?.type === 'identifier' && ctor?.type === 'identifier' ? { name: left.text, className: ctor.text } : null;
}

function callRules(host: PackHost): CallRules {
  return {
    calls: ['call'],
    callee: calleeOf,
    receiver: isReceiver,
    instanceNodes: ['assignment'],
    instance: instanceOf,
    bindings: (root) => importBindings(host, root),
    builtins: BUILTINS,
    uses: (root, names) => host.collectNameUses(root, names, USE_RULES, identifiersOf(root)),
    nameRefs: (root, outline, bindings) => nameRefs(host, root, outline, bindings),
  };
}

/**
 * Call sites of one Python file (b592) through the kit's calls collector: `f()`, `m.f()`, `self.m()` (written
 * `this.m`), `C.m()`, `x.m()` after `x = C()`; a call that is no name chain (`super().m()`, `obj[i]()`, `f()()`) has a
 * null callee. Also the import bindings, external bindings of the called builtins, and the value uses of imported and
 * own names. Owner: the nearest function, method or test case of the outline, else MODULE_CALLER.
 */
export function createCalls(host: PackHost): (tree: Tree, outline: FileOutline) => FileCalls {
  const rules = callRules(host);
  return (tree, outline) => host.createCallsCollector(tree, outline, rules, 'python-calls');
}
