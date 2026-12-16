import type { CalleeHit, CallRules, FileCalls, FileOutline, ImportBinding, InstanceBinding, PackHost, SyntaxNode, Tree } from './kit';
import { argsOf, constantPath, literalName, readModel } from './model';
import type { Decl, FileModel } from './model';

// b597 (LG-7): Ruby calls through the kit's calls collector. Ruby is dynamic, so the reader is built for precision: a
// call is traced only where the text proves what it reaches; the rest keeps its name and stays 'unresolved'.
//
// Resolved (the judge reads FileCalls):
//   m(x) / m x           inside a method of class C: `this.m` when the file defines C#m (a singleton method inside a
//                        singleton method), else the plain name `m` (a top-level `def m` of the file); a Kernel or Module
//                        method (puts, raise, attr_accessor, include ...) is external
//   self.m               the same, only methods of the class
//   Const.m, A::B.m      the class method `m` of the constant: same file (`def self.m`, `class << self`, `module_function`,
//                        `extend self`: an instance-only `m` is NOT a class method and is left unresolved), or through the
//                        file that defines the constant (resolver, `const:` spec, byResolver binding); a core / standard-library
//                        constant (File, Dir, JSON, Set ...) or a constant of a Gemfile gem is external
//   Const.new            the constructor: written `Const.initialize`, so it reaches `def initialize` of the class
//   x.m                  x is a local, `@ivar` or `let(:x) { Const.new }` bound ONLY to `Const.new` in the whole file (any other
//                        assignment, parameter, block variable or `def x` of the same name drops the typing): `Const.m`
//   super / super(...)   `Super.m` of the class's superclass, when the superclass is a constant and the class has no include
//                        or prepend (a module could answer first)
//   obj.send(:m), public_send("m")   a call of `m` on the same receiver when the name is a literal; `send(name)` is not
// Not resolved: a call on a call result (`a.b(1).c`), a literal or an expression, `a.b.c` chains, a method of a mixin or of
// an inherited class (`include`, a superclass in another file for an UNQUALIFIED call), `method_missing` and `define_method`
// with a computed name, `instance_eval` / `instance_exec` blocks, `Foo.send(name)`, a bare identifier `foo` (it may be a local
// variable: the grammar says identifier, not call), operators (`a + b`, `a[1]`: not call nodes), `yield`, `&:sym`.
// A class method and an instance method with the same name share the outline name `C.m` (the second is `C.m#2`): in the
// same file the reader writes the exact outline name; ACROSS files the judge finds the first one by line (documented, measured).

/** Kernel and Module methods called without a receiver, and the test frameworks' words: a call to one is external. */
const BUILTINS: ReadonlySet<string> = new Set([
  'puts', 'print', 'p', 'pp', 'printf', 'putc', 'sprintf', 'format', 'gets', 'readline', 'readlines', 'raise', 'fail', 'loop', 'lambda', 'proc',
  'block_given?', 'rand', 'srand', 'sleep', 'exit', 'exit!', 'abort', 'at_exit', 'catch', 'throw', 'binding', 'caller', 'caller_locations',
  'eval', 'open', 'select', 'system', 'exec', 'spawn', 'fork', 'trap', 'warn', 'freeze', 'frozen?', 'dup', 'clone', 'tap', 'then', 'yield_self',
  'send', 'public_send', '__send__', 'respond_to?', 'is_a?', 'kind_of?', 'instance_of?', 'nil?', 'class', 'object_id', 'instance_variable_get',
  'instance_variable_set', 'instance_variables', 'method', 'methods', 'define_singleton_method', 'singleton_class', 'extend', 'itself', 'display',
  'Integer', 'Float', 'String', 'Array', 'Hash', 'Rational', 'Complex', '__method__', 'autoload', 'require', 'require_relative', 'load', 'gem',
  'attr_accessor', 'attr_reader', 'attr_writer', 'attr', 'include', 'prepend', 'private', 'public', 'protected', 'module_function', 'private_class_method',
  'public_class_method', 'private_constant', 'public_constant', 'define_method', 'alias_method', 'remove_method', 'undef_method', 'using', 'refine',
  'instance_method', 'instance_methods', 'const_get', 'const_set', 'class_eval', 'module_eval', 'instance_eval', 'instance_exec', 'class_exec',
  'ruby2_keywords', 'protected_instance_methods', 'public_instance_methods', 'alias', 'included', 'extended', 'prepended', 'inherited',
  // RSpec and Minitest: their DSL is the framework's, not the repo's
  'describe', 'context', 'it', 'specify', 'example', 'before', 'after', 'around', 'let', 'let!', 'subject', 'subject!', 'expect', 'allow', 'double',
  'instance_double', 'class_double', 'spy', 'shared_examples', 'shared_examples_for', 'shared_context', 'include_examples', 'it_behaves_like',
  'it_should_behave_like', 'include_context', 'pending', 'skip', 'xit', 'fit', 'xdescribe', 'fdescribe', 'xcontext', 'fcontext', 'is_expected',
  'assert', 'assert_equal', 'assert_nil', 'assert_not_nil', 'assert_raises', 'assert_raise', 'assert_includes', 'assert_empty', 'assert_match',
  'assert_in_delta', 'assert_instance_of', 'assert_kind_of', 'assert_respond_to', 'assert_same', 'assert_predicate', 'assert_output', 'assert_silent',
  'assert_throws', 'assert_operator', 'assert_not', 'assert_not_equal', 'assert_difference', 'assert_no_difference', 'refute', 'refute_equal',
  'refute_nil', 'refute_includes', 'refute_empty', 'refute_match', 'refute_predicate', 'flunk', 'must_equal', 'wont_equal', 'setup', 'teardown', 'test',
]);

/** Methods of a call that are import statements: the imports reader has them, they are no call sites. */
const REQUIRE_CALLS = new Set(['require', 'require_relative', 'require_dependency', 'load', 'autoload']);
const SEND_CALLS = new Set(['send', 'public_send', '__send__']);
const LET_CALLS = new Set(['let', 'let!', 'subject', 'subject!']);

/** The per-file facts the callee, instance and binding rules share (one model walk, one binder scan). */
interface FileFacts {
  model: FileModel;
  /** Decl -> its final outline element name (with the `#2` suffix of a repeated name). */
  elementOf: Map<Decl, string>;
  /** Class names the file defines (last segment). */
  classes: Map<string, Decl[]>;
  /** Variable -> class of the one `Const.new` it is ever bound to (path as written, or the last segment for a class of this file). */
  typed: Map<string, string>;
  /** Constant heads the calls name -> the constant path (for the `const:` bindings). */
  refs: Map<string, string>;
}

const shortName = (name: string): string => name.slice(name.indexOf('.') + 1);

/** `Const.new` with no block: the constant path of the class it makes; else null. */
function createdClass(n: SyntaxNode | null | undefined): string | null {
  if (n?.type !== 'call') return null;
  if (n.childForFieldName('method')?.text !== 'new' || n.childForFieldName('block')) return null;
  return constantPath(n.childForFieldName('receiver'));
}

/** The names a parameter list binds. */
function parameterNames(params: SyntaxNode | null): string[] {
  const out: string[] = [];
  for (const p of params?.namedChildren ?? []) {
    if (p.type === 'identifier') out.push(p.text);
    else if (p.type === 'comment') continue;
    else {
      const name = p.childForFieldName('name');
      if (name) out.push(name.text);
      else for (const id of p.descendantsOfType('identifier')) out.push(id.text);   // destructured, block-local `; j`
    }
  }
  return out;
}

/** What binds each variable name in the file: classes of `= Const.new` and "something else" (see typed). */
function bindersOf(root: SyntaxNode, model: FileModel): Map<string, { classes: Set<string>; other: boolean }> {
  const binders = new Map<string, { classes: Set<string>; other: boolean }>();
  const slot = (name: string): { classes: Set<string>; other: boolean } => {
    let s = binders.get(name);
    if (!s) { s = { classes: new Set(), other: false }; binders.set(name, s); }
    return s;
  };
  const other = (name: string): void => { slot(name).other = true; };
  const asClass = (name: string, value: SyntaxNode | null): void => {
    const cls = createdClass(value);
    if (cls) slot(name).classes.add(cls); else other(name);
  };
  for (const n of root.descendantsOfType(['assignment', 'operator_assignment', 'method_parameters', 'block_parameters', 'lambda_parameters', 'for', 'exception_variable', 'call'])) {
    switch (n.type) {
      case 'assignment':
      case 'operator_assignment': {
        const left = n.childForFieldName('left');
        if (left?.type === 'identifier' || left?.type === 'instance_variable') asClass(left.text, n.childForFieldName('right'));
        else if (left?.type === 'left_assignment_list') for (const id of left.descendantsOfType(['identifier', 'instance_variable'])) other(id.text);
        break;
      }
      case 'method_parameters': case 'block_parameters': case 'lambda_parameters':
        for (const name of parameterNames(n)) other(name);
        break;
      case 'for': {
        const pattern = n.childForFieldName('pattern');
        for (const id of pattern?.type === 'identifier' ? [pattern] : pattern?.descendantsOfType('identifier') ?? []) other(id.text);
        break;
      }
      case 'exception_variable':
        for (const id of n.descendantsOfType('identifier')) other(id.text);
        break;
      case 'call': {
        const m = n.childForFieldName('method')?.text;
        if (!m || n.childForFieldName('receiver') || !LET_CALLS.has(m)) break;
        const block = n.childForFieldName('block');
        const name = m.startsWith('subject') ? (literalName(argsOf(n)[0]) ?? 'subject') : literalName(argsOf(n)[0]);
        if (!name) break;
        const body = (block?.childForFieldName('body') ?? block)?.namedChildren.filter((c) => c.type !== 'comment') ?? [];
        if (body.length === 1) asClass(name, body[0]); else other(name);
        break;
      }
      default: break;
    }
  }
  for (const d of model.decls) if (d.kind === 'method' || d.kind === 'function') other(shortName(d.name).replace(/=$/, ''));   // `def order` / attr_reader :order: `order` is a method call
  return binders;
}

/** The outline element name of every declaration (the `#2` suffix of repeated names), matched by name and order. */
function elementNames(model: FileModel, outline: FileOutline): Map<Decl, string> {
  const queues = new Map<string, string[]>();
  for (const e of [...outline.elements, ...(outline.values ?? [])]) {
    const base = e.name.replace(/#\d+$/, '');
    if (!queues.has(base)) queues.set(base, []);
    queues.get(base)!.push(e.name);
  }
  const out = new Map<Decl, string>();
  const used = new Map<string, number>();
  for (const d of model.decls) {
    if (d.kind === 'value') continue;
    const i = used.get(d.name) ?? 0;
    used.set(d.name, i + 1);
    const name = queues.get(d.name)?.[i];
    if (name) out.set(d, name);
  }
  return out;
}

function buildFacts(tree: Tree, outline: FileOutline): FileFacts {
  const root = tree.rootNode;
  const model = readModel(root);
  const classes = new Map<string, Decl[]>();
  for (const d of model.decls) if (d.kind === 'class') classes.set(d.name, [...(classes.get(d.name) ?? []), d]);
  const typed = new Map<string, string>();
  for (const [name, b] of bindersOf(root, model)) {
    if (b.other || b.classes.size !== 1) continue;
    typed.set(name, [...b.classes][0].replace(/^::/, ''));
  }
  return { model, elementOf: elementNames(model, outline), classes, typed, refs: new Map() };
}

const stripRoot = (path: string): string => path.replace(/^::/, '');
const lastSegment = (path: string): string => path.slice(path.lastIndexOf(':') + 1);

/** The class of this file a constant path names, by Ruby's lexical lookup as far as one file shows it; null when it is none of the file's. */
function ownClass(f: FileFacts, path: string): Decl | null {
  const decls = f.classes.get(lastSegment(path));
  if (!decls) return null;
  const q = stripRoot(path);
  const hits = decls.filter((d) => d.qname === q || d.qname!.endsWith(`::${q}`));
  const names = new Set(hits.map((d) => d.qname));
  return names.size === 1 ? hits[0] : null;
}

/** The def a node sits in: the nearest `method` / `singleton_method` of the model (a lambda or block inside it is part of it). */
function enclosingDef(f: FileFacts, n: SyntaxNode): Decl | null {
  for (let p = n.parent; p; p = p.parent) {
    if (p.type === 'method' || p.type === 'singleton_method') return f.model.byDef.get(p.id) ?? null;
    if (p.type === 'class' || p.type === 'module') return null;
  }
  return null;
}

/** The decls of class `cls` named `short`, of the kind asked for, first by line. */
function methodsOf(f: FileFacts, cls: string, short: string, want: 'instance' | 'callable'): Decl[] {
  return f.model.decls.filter((d) => d.kind === 'method' && d.cls === cls && shortName(d.name) === short && (want === 'instance' ? d.instance : d.callable));
}

/** The constant head a call names and the name the judge looks the class up by: the class's own name in this file, else the path as written. */
function headOf(f: FileFacts, path: string): { head: string; own: Decl | null } {
  const p = stripRoot(path);
  const own = ownClass(f, p);
  if (own) return { head: own.name, own };
  f.refs.set(p, p);
  return { head: p, own: null };
}

/** `name` read as the chain `a.b.c`: identifiers, `@ivar`, constants, `self`; a call without arguments continues it. Null for anything else. */
function chainName(n: SyntaxNode | null | undefined): string | null {
  if (!n) return null;
  switch (n.type) {
    case 'identifier': case 'instance_variable': case 'constant': case 'self': case 'class_variable': case 'global_variable':
      return n.text;
    case 'scope_resolution':
      return constantPath(n);
    case 'call': {
      const m = n.childForFieldName('method');
      if (!m || n.childForFieldName('arguments') || n.childForFieldName('block')) return null;
      const head = chainName(n.childForFieldName('receiver'));
      return n.childForFieldName('receiver') && head !== null ? `${head}.${m.text}` : null;
    }
    default: return null;
  }
}

/** The method a call names: `m`, or the literal of `send(:m)`. Also the argument list left after it (unused). */
function targetMethod(call: SyntaxNode): { name: string; node: SyntaxNode } | null {
  const m = call.childForFieldName('method');
  if (!m) return null;
  if (SEND_CALLS.has(m.text)) {
    const lit = literalName(argsOf(call)[0]);
    if (lit && /^[A-Za-z_]\w*[?!=]?$/.test(lit)) return { name: lit, node: argsOf(call)[0] };   // not a literal: `send(name)` stays a call of `send`
  }
  return { name: m.text, node: m };
}

function calleeOf(f: FileFacts, call: SyntaxNode): CalleeHit {
  const none: CalleeHit = { name: null, nameNode: null, head: null };
  const encl = enclosingDef(f, call);

  if (call.type === 'super' || call.childForFieldName('method')?.type === 'super') {
    const def = encl?.def;
    const cls = encl?.cls ? f.classes.get(encl.cls)?.[0] : undefined;
    const sup = cls?.superclass;
    const supPath = sup && /^(?:::)?[A-Z]\w*(?:::[A-Z]\w*)*$/.test(sup) ? sup : null;
    const node = call.type === 'super' ? call : call.childForFieldName('method')!;
    if (!def || !encl || !supPath || cls!.mixins || f.classes.get(encl.cls!)!.length !== 1) return { name: null, nameNode: node, head: null };
    const { head } = headOf(f, supPath);
    return { name: `${head}.${shortName(encl.name)}`, nameNode: node, head: null };
  }

  const target = targetMethod(call);
  const mNode = call.childForFieldName('method');
  if (!target) return { name: null, nameNode: mNode, head: null };
  const recv = call.childForFieldName('receiver');
  const { name: m, node: at } = target;

  // no receiver, or `self.`: the method of the class we are in, else a top-level function of the file
  if (!recv || recv.type === 'self') {
    if (encl?.cls && encl.def) {
      const want = encl.instance && !encl.callable ? 'instance' : 'callable';
      const hit = methodsOf(f, encl.cls, m, want)[0] ?? (encl.callable && encl.instance ? methodsOf(f, encl.cls, m, 'instance')[0] : undefined);
      if (hit) return { name: `this.${shortName(f.elementOf.get(hit) ?? hit.name)}`, nameNode: at, head: null };
    }
    if (recv) return { name: `self.${m}`, nameNode: at, head: null };
    const fn = f.model.decls.find((d) => d.kind === 'function' && d.name === m);
    return { name: fn ? (f.elementOf.get(fn) ?? m) : m, nameNode: at, head: null };
  }

  // a constant: `Foo.m`, `A::B.m`, `Foo.new`
  const path = recv.type === 'constant' || recv.type === 'scope_resolution' ? constantPath(recv) : null;
  if (path) {
    const { head, own } = headOf(f, path);
    if (m === 'new') {
      const init = own ? methodsOf(f, own.name, 'initialize', 'instance')[0] : undefined;
      return { name: `${head}.${init ? shortName(f.elementOf.get(init) ?? init.name) : 'initialize'}`, nameNode: at, head: null };
    }
    if (own) {
      const hit = methodsOf(f, own.name, m, 'callable')[0];
      if (hit) return { name: `${head}.${shortName(f.elementOf.get(hit) ?? hit.name)}`, nameNode: at, head: null };
      return { name: `${head}::${m}`, nameNode: at, head: null };   // not a class method of this file: never the instance method of the same name
    }
    return { name: `${head}.${m}`, nameNode: at, head: null };
  }

  // a variable, `@ivar` or a chain of them
  const chain = chainName(recv);
  if (chain === null) return { name: null, nameNode: at, head: null };
  const cls = f.typed.get(chain);
  if (cls) {
    const { own } = headOf(f, cls);
    const hit = own ? methodsOf(f, own.name, m, 'instance')[0] : undefined;
    if (hit) return { name: `${chain}.${shortName(f.elementOf.get(hit) ?? hit.name)}`, nameNode: at, head: null };
  }
  return { name: `${chain}.${m}`, nameNode: at, head: null };
}

function callRules(host: PackHost, f: FileFacts): CallRules {
  return {
    calls: ['call', 'super'],
    callee: (call) => calleeOf(f, call),
    accept(n) {
      if (n.type === 'super') return !(n.parent?.type === 'call' && n.parent.childForFieldName('method')?.id === n.id);
      const m = n.childForFieldName('method')?.text;
      const recv = n.childForFieldName('receiver');
      return !(m && REQUIRE_CALLS.has(m) && (!recv || recv.text === 'Kernel'));
    },
    receiver: () => false,
    instanceNodes: ['assignment', 'operator_assignment'],
    instance(n): InstanceBinding | null {
      const left = n.childForFieldName('left');
      if (left?.type !== 'identifier' && left?.type !== 'instance_variable') return null;
      const cls = f.typed.get(left.text);
      const created = createdClass(n.childForFieldName('right'));
      if (!cls || !created || stripRoot(created) !== cls) return null;
      return { name: left.text, className: headOf(f, cls).head };
    },
    bindings: () => [...f.refs.values()].sort().map((path): ImportBinding => ({ local: path, imported: lastSegment(path), spec: `const:${path}`, byResolver: true })),
    builtins: BUILTINS,
    uses: () => [],
  };
}

/**
 * Call sites of one Ruby file through the kit's calls collector (see the header for what resolves). Owner: the nearest
 * method, function or test case of the outline (a block belongs to its enclosing method), else MODULE_CALLER (a class body,
 * a Rakefile-style script). Also the `const:` bindings of every constant a call names (the resolver answers them), the
 * external bindings of the called Kernel and Module methods, and the instances (`x = Foo.new`, `let(:x) { Foo.new }`).
 */
export function createCalls(host: PackHost): (tree: Tree, outline: FileOutline) => FileCalls {
  return (tree, outline) => {
    const facts = buildFacts(tree, outline);
    // `let(:x) { Foo.new }` is a call node, which the collector never offers to `instance`: its instances are added here,
    // before the collector reads the bindings (the class of each is a constant the bindings must name)
    const lets: InstanceBinding[] = [];
    for (const n of tree.rootNode.descendantsOfType('call')) {
      const m = n.childForFieldName('method')?.text;
      if (!m || n.childForFieldName('receiver') || !LET_CALLS.has(m)) continue;
      const name = m.startsWith('subject') ? (literalName(argsOf(n)[0]) ?? 'subject') : literalName(argsOf(n)[0]);
      const block = n.childForFieldName('block');
      const body = (block?.childForFieldName('body') ?? block)?.namedChildren.filter((c) => c.type !== 'comment') ?? [];
      const cls = name ? facts.typed.get(name) : undefined;
      const created = body.length === 1 ? createdClass(body[0]) : null;
      if (name && cls && created && stripRoot(created) === cls && !lets.some((l) => l.name === name)) lets.push({ name, className: headOf(facts, cls).head });
    }
    const fc = host.createCallsCollector(tree, outline, callRules(host, facts), 'ruby-calls');
    for (const l of lets) if (!fc.instances.some((i) => i.name === l.name)) fc.instances.push(l);
    return fc;
  };
}
