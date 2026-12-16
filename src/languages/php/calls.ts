import type { Tree, SyntaxNode } from '../../syntax';
import type { FileCalls, FileOutline, ImportBinding, InstanceBinding } from '../../types';
import { createCallsCollector } from '../treesitter';
import type { CalleeHit, CallRules } from '../treesitter';
import { DYNAMIC_CALLS, NOT_CALLS, PHP_BUILTINS } from './builtins';

// b594 (LG-4, PHP): PHP calls through the kit's calls collector; the judge (callGraph/callResolve.ts) is unchanged. It sees
// the shapes it knows: `f`, `Type.m`, `this.m`, `x.m` (x an instance of a known class).
//
// What is a call: `f()`, `$o->m()`, `$o?->m()`, `T::m()`, and `new T(..)` (a call of the constructor element `T.__construct`).
// `isset`, `empty`, `die`, `exit`, `eval`, `unset`, `list` and `array` are constructs, not calls.
//
// How a callee is written (the outline names a method `Class.m`, a constructor `Class.__construct`):
//   `f()` declared in the file                     -> f                         `f()` of `use function A\f` -> f (the local name; imported f)
//   `f()` elsewhere, `A\f()`, `\A\f()`, `namespace\f()` -> the name written with its namespace (`A\f`), bound with spec `function A\f`
//                                                       (an unqualified `f` has the spec `function f @ NS`: PHP tries NS\f, then the global f)
//   `$this->m()`, `self::m()`, `static::m()`       -> this.m  (the class that holds the method the call sits in; not inside an anonymous class)
//   `parent::m()`, `parent::__construct()`         -> Base.m  (Base = the `extends` name of the class, resolved like any class name)
//   `T::m()`, `\A\T::m()`, `$o::m()`               -> T.m  /  A\T.m  /  $o.m
//   `$o->m()`                                      -> $o.m   `$this->p->m()` -> $this->p.m  (instances named as written, with the `$`)
//   `(new T)->m()`, `$this->make()->m()`           -> T.m  when the class is provable (see below)
//   `new T(..)`, `new self`, `new static`          -> T.__construct  /  this.__construct
//   `$f()` where `$f` is an instance of a class    -> $f.__invoke
//
// A class name is resolved as PHP does: `use` (alias included), the current namespace, a leading backslash, `namespace\`, and
// the file's own classes first. A class that is not declared in the file gets a binding with spec `class A\T` (`byResolver`):
// the resolver answers with the PSR-4 file of composer.json, else the one file of the repo that declares the class.
//
// Typed receivers (an instance is a name every declaration of which agrees; a name any other declaration leaves untyped is no
// instance of anything): typed parameters (also promoted), typed properties (`$this->p`), `$x = new T`, `$x = <call>` of a function
// or method declared in the file with a named return type (`: T`, `: ?T`, `: self`, `: static`). Union and intersection types,
// `@var` docblocks, `foreach` variables, `list()`, by-reference and `global` names are untyped.
//
// Not resolved (by design): dynamic calls (`$f()` of a callable, `$o->$name()`, `T::$name()`, `new $cls`, `call_user_func*`),
// magic methods (`__call`, `__callStatic`: Facade::bar() resolves to a class file but no element `bar`), methods inherited from a
// base class or a trait (`$this->m()` where m is not declared in the class itself), methods of interfaces and enums (the outline
// lists no members of them), calls on call results of another file, `@var`-typed variables, a class without an explicit constructor
// (`new T` has no element `T.__construct`), `static` is read as the class itself (late static binding is not followed).

const CALL_TYPES = ['function_call_expression', 'member_call_expression', 'nullsafe_member_call_expression', 'scoped_call_expression', 'object_creation_expression'];
const INSTANCE_TYPES = ['simple_parameter', 'property_promotion_parameter', 'property_element', 'assignment_expression', 'variable_name'];
const CLASS_LIKE = new Set(['class_declaration', 'trait_declaration', 'interface_declaration', 'enum_declaration', 'anonymous_class']);
const NAME_TYPES = new Set(['name', 'qualified_name', 'relative_name']);

/** A class a name refers to: `local` is the key the judge looks up, `here` when the file declares it. */
interface ClassRef { local: string; imported: string; spec: string | null; here: boolean }

interface Table { [name: string]: { classes: Map<string, ClassRef>; untyped: boolean } }

const clean = (s: string): string => s.replace(/\s+/g, '');
/** The last name of a written name (`foo` of `\A\foo`): the node a rename would edit. */
const lastName = (n: SyntaxNode): SyntaxNode => (n.type === 'name' ? n : n.namedChildren[n.namedChildren.length - 1] ?? n);
const last = (fq: string): string => fq.slice(fq.lastIndexOf('\\') + 1);
const join = (ns: string, name: string): string => (ns ? `${ns}\\${name}` : name);

function createRules(root: SyntaxNode, outline: FileOutline): CallRules {
  const declaredHere = new Set(outline.elements.filter((e) => e.kind === 'class' || e.kind === 'type').map((e) => e.name));
  const functionsHere = new Set(outline.elements.filter((e) => e.kind === 'function').map((e) => e.name));
  const wanted = new Map<string, ImportBinding | null>();   // local -> binding; null: two meanings in one file, left out
  const analysed = new Map<string, CalleeHit>();

  // -- namespaces and `use` ---------------------------------------------------------------------------------------------------
  const nsDefs = root.namedChildren.filter((c) => c.type === 'namespace_definition').map((c) => ({
    name: clean(c.childForFieldName('name')?.text ?? ''), start: c.startIndex, end: c.endIndex, braced: c.childForFieldName('body') !== null,
  }));
  const nsAt = (n: SyntaxNode): string => {
    let cur = '';
    for (const d of nsDefs) {
      if (d.braced) { if (n.startIndex >= d.start && n.startIndex < d.end) return d.name; } else if (d.start <= n.startIndex) cur = d.name;
    }
    return cur;
  };

  let useTables: { classes: Map<string, string | null>; functions: Map<string, { fq: string | null }> } | null = null;
  const uses = () => {
    if (useTables) return useTables;
    useTables = { classes: new Map(), functions: new Map() };
    for (const decl of root.descendantsOfType('namespace_use_declaration')) {
      const group = decl.childForFieldName('body');
      const prefix = group ? decl.namedChildren.find((c) => c.type === 'namespace_name') : undefined;
      const declKind = decl.children.some((c) => c.type === 'function') ? 'function' : decl.children.some((c) => c.type === 'const') ? 'const' : 'class';
      for (const clause of group ? group.namedChildren : decl.namedChildren) {
        if (clause.type !== 'namespace_use_clause') continue;
        const first = clause.namedChild(0);
        if (!first) continue;
        const own = /^(function|const)\s/.exec(clause.text)?.[1];
        const kind = own ?? declKind;
        if (kind === 'const') continue;
        const name = clean(first.text).replace(/^\\/, '');
        const fq = prefix ? `${clean(prefix.text).replace(/^\\/, '')}\\${name}` : name;
        const local = clause.childForFieldName('alias')?.text ?? last(fq);
        if (kind === 'function') {
          const prev = useTables.functions.get(local);
          useTables.functions.set(local, { fq: prev && prev.fq !== fq ? null : fq });
        } else {
          const prev = useTables.classes.get(local);
          useTables.classes.set(local, prev !== undefined && prev !== fq ? null : fq);
        }
      }
    }
    return useTables;
  };

  // -- class names -----------------------------------------------------------------------------------------------------------
  const enclosingClass = (n: SyntaxNode): SyntaxNode | null => {
    for (let p = n.parent; p; p = p.parent) if (CLASS_LIKE.has(p.type)) return p;
    return null;
  };
  /** The class `self` / `static` stands for at `at`: a class or trait declared in the file (not an anonymous class, interface or enum). */
  function selfRef(at: SyntaxNode): ClassRef | null {
    const cls = enclosingClass(at);
    const name = cls && (cls.type === 'class_declaration' || cls.type === 'trait_declaration') ? cls.childForFieldName('name')?.text : undefined;
    return name ? { local: name, imported: name, spec: null, here: true } : null;
  }
  function parentRef(at: SyntaxNode): ClassRef | null {
    const cls = enclosingClass(at);
    if (cls?.type !== 'class_declaration') return null;
    const base = cls.namedChildren.find((c) => c.type === 'base_clause')?.namedChild(0);
    return base && NAME_TYPES.has(base.type) ? nameRef(base, cls) : null;
  }

  /** The class a written name stands for at node `at`; null when it is none we can name. */
  function nameRef(nameNode: SyntaxNode, at: SyntaxNode): ClassRef | null {
    const text = clean(nameNode.text);
    const word = text.toLowerCase();
    if (word === 'self' || word === 'static') return selfRef(at);
    if (word === 'parent') return parentRef(at);
    const ns = nsAt(at);
    let fq: string;
    let local = text;
    if (text.startsWith('\\')) fq = text.slice(1);
    else if (nameNode.type === 'relative_name') fq = join(ns, text.replace(/^namespace\\/i, ''));
    else if (text.includes('\\')) {
      const head = text.slice(0, text.indexOf('\\'));
      const u = uses().classes.get(head);
      if (u === null) return null;
      fq = u ? `${u}${text.slice(head.length)}` : join(ns, text);
    } else {
      const u = uses().classes.get(text);
      if (u === null) return null;
      if (u) { fq = u; }
      else if (declaredHere.has(text)) return { local: text, imported: text, spec: null, here: true };
      else fq = join(ns, text);
    }
    if (fq !== text && (text.startsWith('\\') || text.includes('\\') || nameNode.type === 'relative_name')) local = fq;
    const short = last(fq);
    if (declaredHere.has(short) && fq === join(ns, short) && !uses().classes.has(short)) return { local: short, imported: short, spec: null, here: true };
    return { local, imported: short, spec: `class ${fq}`, here: false };
  }

  /** The class a written type names: `T`, `?T`, `self`, `static`; null for a union, an intersection or a builtin type. */
  function typeRef(type: SyntaxNode | null, at: SyntaxNode): ClassRef | null {
    if (!type) return null;
    if (type.type === 'optional_type') return typeRef(type.namedChild(0), at);
    if (type.type !== 'named_type') return null;
    const name = type.namedChild(0);
    return name && NAME_TYPES.has(name.type) ? nameRef(name, at) : null;
  }

  /** Marks `ref` as needed (it gets a binding) and gives back the key the judge looks up. */
  function need(ref: ClassRef): string {
    if (!ref.here && ref.spec) {
      const b: ImportBinding = { local: ref.local, imported: ref.imported, spec: ref.spec, byResolver: true };
      const prev = wanted.get(ref.local);
      if (prev === undefined) wanted.set(ref.local, b);
      else if (prev !== null && prev.spec !== b.spec) wanted.set(ref.local, null);
    }
    return ref.local;
  }

  // -- declared names: parameters, properties, variables; the classes each is declared as ------------------------------------------
  const methodReturns = new Map<string, SyntaxNode | null>();   // `Class.m` / `f` -> the return type node (null when declared twice)
  for (const m of root.descendantsOfType(['method_declaration', 'function_definition'])) {
    const name = m.childForFieldName('name')?.text;
    const cls = m.type === 'method_declaration' ? enclosingClass(m) : null;
    if (!name || (m.type === 'method_declaration' && cls?.type === 'anonymous_class')) continue;
    const key = m.type === 'method_declaration' ? `${cls?.childForFieldName('name')?.text}.${name}` : name;
    const rt = m.childForFieldName('return_type');
    methodReturns.set(key, methodReturns.has(key) ? null : rt);
  }

  let table: Table | null = null;
  const tableOf = (): Table => {
    if (table) return table;
    const note = (t: Table, name: string, ref: ClassRef | null): void => {
      const d = (t[name] ??= { classes: new Map(), untyped: false });
      if (ref) d.classes.set(ref.local, ref); else d.untyped = true;
    };
    const untypedIn = (t: Table, n: SyntaxNode | null): void => {
      if (!n) return;
      if (n.type === 'variable_name') note(t, n.text, null);
      else for (const v of n.descendantsOfType('variable_name')) note(t, v.text, null);
    };
    const inAnon = (n: SyntaxNode): boolean => enclosingClass(n)?.type === 'anonymous_class';
    const a: Table = Object.create(null);
    const later: { name: string; right: SyntaxNode }[] = [];
    for (const n of root.descendantsOfType(['simple_parameter', 'variadic_parameter', 'property_promotion_parameter', 'property_declaration', 'assignment_expression', 'augmented_assignment_expression', 'reference_assignment_expression', 'foreach_statement', 'catch_clause', 'global_declaration', 'static_variable_declaration'])) {
      switch (n.type) {
        case 'simple_parameter': case 'property_promotion_parameter': {
          const name = n.childForFieldName('name')?.text;
          if (!name) break;
          const ref = typeRef(n.childForFieldName('type'), n);
          note(a, name, ref);
          if (n.type === 'property_promotion_parameter') note(a, `$this->${name.slice(1)}`, inAnon(n) ? null : ref);
          break;
        }
        case 'variadic_parameter': untypedIn(a, n.childForFieldName('name')); break;
        case 'property_declaration': {
          const ref = inAnon(n) ? null : typeRef(n.childForFieldName('type'), n);
          for (const el of n.namedChildren) {
            if (el.type !== 'property_element') continue;
            const name = el.childForFieldName('name')?.text;
            if (name) note(a, `$this->${name.slice(1)}`, ref);
          }
          break;
        }
        case 'assignment_expression': {
          const left = n.childForFieldName('left');
          const right = n.childForFieldName('right');
          if (left?.type === 'variable_name' && right) {
            if (right.type === 'object_creation_expression') note(a, left.text, newRef(right));
            else later.push({ name: left.text, right });
          } else if (left && left.type !== 'member_access_expression' && left.type !== 'subscript_expression' && left.type !== 'scoped_property_access_expression') untypedIn(a, left);
          break;
        }
        case 'augmented_assignment_expression': untypedIn(a, n.childForFieldName('left')); break;
        case 'reference_assignment_expression': untypedIn(a, n); break;
        case 'foreach_statement': {
          const body = n.childForFieldName('body');
          n.namedChildren.slice(1).forEach((c) => { if (c.startIndex !== body?.startIndex) untypedIn(a, c); });
          break;
        }
        case 'catch_clause': untypedIn(a, n.childForFieldName('name')); break;
        default: untypedIn(a, n);   // global, static
      }
    }
    // a name assigned from a call: typed only when the call's class is provable from the names typed above
    const probe: Table = Object.create(null);
    for (const [k, v] of Object.entries(a)) probe[k] = { classes: new Map(v.classes), untyped: v.untyped };
    for (const l of later) note(probe, l.name, null);
    table = probe;
    const resolved = later.map((l) => ({ name: l.name, ref: classOf(l.right) }));
    table = a;
    for (const r of resolved) note(a, r.name, r.ref);
    return a;
  };

  /** The one class every declaration of `name` agrees on, else null. */
  const lookup = (name: string): ClassRef | null => {
    const d = tableOf()[name];
    return d && !d.untyped && d.classes.size === 1 ? [...d.classes.values()][0] : null;
  };

  /** `new T(..)`: the class T names (null for `new $x`, an anonymous class). */
  function newRef(n: SyntaxNode): ClassRef | null {
    const name = n.namedChildren.find((c) => NAME_TYPES.has(c.type));
    return name && name.startIndex === n.namedChildren[0].startIndex ? nameRef(name, n) : null;
  }

  /** The class an expression evaluates to, when provable: `new T`, `$x`, `$this`, `$this->p`, a call of a declared function or method with a return type. */
  function classOf(e: SyntaxNode | null): ClassRef | null {
    if (!e) return null;
    switch (e.type) {
      case 'parenthesized_expression': case 'clone_expression': return classOf(e.namedChild(0));
      case 'object_creation_expression': return newRef(e);
      case 'variable_name': return e.text === '$this' ? selfRef(e) : lookup(e.text);
      case 'member_access_expression': {
        const obj = e.childForFieldName('object');
        const name = e.childForFieldName('name');
        return obj?.text === '$this' && name?.type === 'name' ? lookup(`$this->${name.text}`) : null;
      }
      case 'function_call_expression': {
        const fn = e.childForFieldName('function');
        const decl = fn?.type === 'name' && functionsHere.has(fn.text) ? methodReturnOf(fn.text) : null;
        return decl ? typeRef(decl.type, decl.at) : null;
      }
      case 'member_call_expression': case 'nullsafe_member_call_expression': {
        const cls = classOf(e.childForFieldName('object'));
        const name = e.childForFieldName('name');
        return cls?.here && name?.type === 'name' ? returnOfMethod(cls.local, name.text) : null;
      }
      case 'scoped_call_expression': {
        const scope = e.childForFieldName('scope');
        const name = e.childForFieldName('name');
        const cls = scope ? scopeRef(scope) : null;
        return cls?.here && name?.type === 'name' ? returnOfMethod(cls.local, name.text) : null;
      }
      default: return null;
    }
  }
  function methodReturnOf(key: string): { type: SyntaxNode; at: SyntaxNode } | null {
    const rt = methodReturns.get(key);
    return rt ? { type: rt, at: rt } : null;
  }
  function returnOfMethod(cls: string, method: string): ClassRef | null {
    const rt = methodReturns.get(`${cls}.${method}`);
    if (!rt) return null;
    // `self` / `static` in the return type name the class that declares the method: read it where the method is
    return typeRef(rt, rt);
  }
  /** The class a scope (`T::`, `self::`, `parent::`) names. */
  function scopeRef(scope: SyntaxNode): ClassRef | null {
    if (scope.type === 'relative_scope' || NAME_TYPES.has(scope.type)) return nameRef(scope, scope);
    return null;
  }

  // -- the calls --------------------------------------------------------------------------------------------------------------
  const none: CalleeHit = { name: null, nameNode: null, head: null };
  const hit = (name: string, nameNode: SyntaxNode, head: SyntaxNode = nameNode): CalleeHit => ({ name, nameNode, head });

  /** The callee of a call to the function a name node writes. */
  function functionCallee(fn: SyntaxNode, call: SyntaxNode): CalleeHit {
    const written = clean(fn.text);
    const ns = nsAt(call);
    const markBound = (local: string, imported: string, spec: string): CalleeHit => {
      const b: ImportBinding = { local, imported, spec, byResolver: true };
      const prev = wanted.get(local);
      if (prev === undefined) wanted.set(local, b);
      else if (prev !== null && prev.spec !== spec) wanted.set(local, null);
      return hit(local, lastName(fn));
    };
    if (fn.type === 'name') {
      if (DYNAMIC_CALLS.has(written.toLowerCase())) return none;
      const u = uses().functions.get(written);
      if (u) return u.fq ? markBound(written, last(u.fq), `function ${u.fq}`) : none;
      if (functionsHere.has(written) || PHP_BUILTINS.has(written)) return hit(written, fn);
      return markBound(written, written, `function ${written} @ ${ns}`);
    }
    let fq: string;
    if (fn.type === 'relative_name') fq = join(ns, written.replace(/^namespace\\/i, ''));
    else if (written.startsWith('\\')) fq = written.slice(1);
    else {
      const head = written.slice(0, written.indexOf('\\'));
      const u = uses().classes.get(head);
      if (u === null) return none;
      fq = u ? `${u}${written.slice(head.length)}` : join(ns, written);
    }
    const short = last(fq);
    const fqNs = fq.includes('\\') ? fq.slice(0, fq.lastIndexOf('\\')) : '';
    if (fqNs === ns && functionsHere.has(short)) return hit(short, lastName(fn));
    if (!fq.includes('\\')) {
      if (DYNAMIC_CALLS.has(short.toLowerCase())) return none;
      if (PHP_BUILTINS.has(short)) return hit(short, lastName(fn));
      return markBound(`\\${fq}`, short, `function ${fq}`);
    }
    return markBound(fq, short, `function ${fq}`);
  }

  function analyse(call: SyntaxNode): CalleeHit {
    switch (call.type) {
      case 'function_call_expression': {
        const fn = call.childForFieldName('function');
        if (!fn) return none;
        if (NAME_TYPES.has(fn.type)) return functionCallee(fn, call);
        if (fn.type === 'variable_name') {   // `$f()`: a call of `__invoke` when $f is an instance of a class
          const cls = fn.text === '$this' ? null : lookup(fn.text);
          if (cls) { need(cls); return hit(`${fn.text}.__invoke`, fn); }
        }
        return none;
      }
      case 'object_creation_expression': {
        const name = call.namedChildren.find((c) => NAME_TYPES.has(c.type));
        if (!name || name.startIndex !== call.namedChildren[0].startIndex) return none;
        const ref = nameRef(name, call);
        if (!ref) return none;
        const word = clean(name.text).toLowerCase();
        return hit(word === 'self' || word === 'static' ? 'this.__construct' : `${need(ref)}.__construct`, lastName(name));
      }
      default: return analyseMethodCall(call);
    }
  }

  function analyseMethodCall(call: SyntaxNode): CalleeHit {
    const nameNode = call.childForFieldName('name');
    if (nameNode?.type !== 'name') return none;   // `$o->$m()`
    const method = nameNode.text;
    if (call.type === 'scoped_call_expression') {
      const scope = call.childForFieldName('scope');
      if (!scope) return none;
      if (scope.type === 'variable_name') return receiver(scope, method, nameNode, call);
      const word = clean(scope.text).toLowerCase();
      if (word === 'self' || word === 'static') return selfRef(call) ? hit(`this.${method}`, nameNode, scope) : none;
      if (word === 'parent') { const p = parentRef(call); return p ? hit(`${need(p)}.${method}`, nameNode, scope) : none; }
      const ref = NAME_TYPES.has(scope.type) ? nameRef(scope, call) : null;
      return ref ? hit(`${need(ref)}.${method}`, nameNode, scope) : none;
    }
    const obj = call.childForFieldName('object');
    return obj ? receiver(obj, method, nameNode, call) : none;
  }

  /** `<obj>->m()` / `$o::m()`: `this.m`, `$x.m` of a variable or property, `T.m` of an expression whose class is provable. */
  function receiver(obj: SyntaxNode, method: string, nameNode: SyntaxNode, call: SyntaxNode): CalleeHit {
    if (obj.type === 'variable_name') {
      if (obj.text === '$this') return selfRef(call) ? hit(`this.${method}`, nameNode, obj) : none;
      return hit(`${obj.text}.${method}`, nameNode, obj);
    }
    if (obj.type === 'member_access_expression') {
      const base = obj.childForFieldName('object');
      const prop = obj.childForFieldName('name');
      if (base?.text === '$this' && prop?.type === 'name' && enclosingClass(call)?.type !== 'anonymous_class') return hit(`$this->${prop.text}.${method}`, nameNode, obj);
      return none;
    }
    const ref = classOf(obj);
    return ref ? hit(`${need(ref)}.${method}`, nameNode, obj) : none;
  }

  const key = (n: SyntaxNode): string => `${n.type}@${n.startIndex}-${n.endIndex}`;
  const calleeOf = (n: SyntaxNode): CalleeHit => {
    let h = analysed.get(key(n));
    if (!h) { h = analyse(n); analysed.set(key(n), h); }
    return h;
  };

  /** The instance a node declares (a name and the class every declaration of the name agrees on). */
  function instanceOf(n: SyntaxNode): InstanceBinding | null {
    let names: string[] = [];
    switch (n.type) {
      case 'simple_parameter': { const v = n.childForFieldName('name')?.text; if (v) names = [v]; break; }
      case 'property_promotion_parameter': { const v = n.childForFieldName('name')?.text; if (v) names = [`$this->${v.slice(1)}`]; break; }
      case 'property_element': { const v = n.childForFieldName('name')?.text; if (v) names = [`$this->${v.slice(1)}`]; break; }
      case 'assignment_expression': { const l = n.childForFieldName('left'); if (l?.type === 'variable_name') names = [l.text]; break; }
      case 'variable_name': {   // the name of a promoted parameter is also a variable of the constructor
        if (n.parent?.type === 'property_promotion_parameter' && n.parent.childForFieldName('name')?.startIndex === n.startIndex) names = [n.text];
        break;
      }
    }
    for (const name of names) {
      const cls = lookup(name);
      if (cls) return { name, className: need(cls) };
    }
    return null;
  }

  return {
    calls: CALL_TYPES,
    accept: (n) => !(n.type === 'function_call_expression' && NOT_CALLS.has(n.childForFieldName('function')?.text.toLowerCase() ?? '')),
    callee: calleeOf,
    receiver: () => false,   // `this` is written by `analyse`
    instanceNodes: INSTANCE_TYPES,
    instance: instanceOf,
    bindings: () => [...wanted.values()].filter((b): b is ImportBinding => b !== null),
    builtins: PHP_BUILTINS,
    uses: () => [],
  };
}

/**
 * Call sites of one PHP file (b594) through the kit's calls collector: functions (own, `use function`, namespaced), static and instance
 * methods, `new T` (the constructor), `self` / `static` / `parent` / `$this` calls, with the instances (typed parameters and
 * properties, `new T`, calls with a return type) and the class and function bindings the judge needs (see the header for how each is
 * written). Owner: the nearest function or method of the outline, else MODULE_CALLER.
 */
export function extractPhpCalls(tree: Tree, outline: FileOutline): FileCalls {
  return createCallsCollector(tree, outline, createRules(tree.rootNode, outline), 'php-calls');
}
