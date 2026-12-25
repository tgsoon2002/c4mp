import type { CalleeHit, CallRules, FileCalls, FileOutline, ImportBinding, PackHost, SyntaxNode, Tree } from './kit';
import { fnSpec } from './symbols';

// b1366 (C4): C calls through the kit's calls collector; the judge (callGraph/callResolve.ts) is unchanged. C has one name space
// for functions, no methods and no overloads, so a call is read only where it is provable from the text, and the resolver
// (symbols.ts) answers for the other files of the translation unit.
//
//   `f(x)` of a function the file defines          -> `f` (the judge finds it in the same file)
//   `f(x)` elsewhere                               -> `f`, bound by `fn f` (`byResolver`): the resolver reads the unit (symbols.ts)
//   `f(x)` where `f` is a parameter or a local of the enclosing function (a function pointer)
//                                                  -> no callee (an unresolved site, never a call of a global `f`)
//   `s->cb(x)`, `s.cb(x)`, `(*fp)(x)`, `fns[i](x)` -> no callee (unresolved: a function pointer)
//   `ASSERT(x)` (an ALL_CAPS name) and `sizeof`, `offsetof`, `va_arg`, `assert` ... -> not a call (no site)
//   `zfree(p)` of a lower-case macro `#define zfree(p)` -> `zfree`, an element of the file that defines it (the outline lists macros)
// Not resolved (by design): calls through function pointers, calls written in macro bodies (the parser reads a macro body as
// text), a name a block declares in an inner scope (any declaration of the name in the function drops the callee).

/** Names that look like calls and are not: language operators and the macros of <stddef.h>, <stdarg.h>, <assert.h>, <setjmp.h>. */
const NOT_CALLS = new Set(['sizeof', 'offsetof', 'va_start', 'va_arg', 'va_end', 'va_copy', 'assert', 'static_assert', '_Static_assert',
  'defined', 'alignof', '_Alignof', 'typeof', 'setjmp']);
const MACRO_NAME = /^[A-Z][A-Z0-9_]+$/;
/** Declarators that wrap the one that holds the name. */
const WRAPPERS = new Set(['pointer_declarator', 'parenthesized_declarator', 'attributed_declarator', 'array_declarator', 'init_declarator']);

const innerDeclarator = (d: SyntaxNode): SyntaxNode | null =>
  d.childForFieldName('declarator') ?? d.namedChildren.find((c) => /declarator$/.test(c.type)) ?? null;

/**
 * The variable a declarator declares, else null. A function pointer (`void (*cb)(int)`) declares `cb`; a plain prototype
 * (`int f(int);`) declares the function `f`, which is a variable only as a parameter (`int f(int)` as a parameter is a pointer).
 */
function declaredName(d: SyntaxNode | null, parameter: boolean): string | null {
  while (d) {
    if (d.type === 'identifier') return d.text;
    if (d.type === 'function_declarator') {
      const inner = d.childForFieldName('declarator');
      if (inner?.type === 'identifier') return parameter ? inner.text : null;
      d = inner;
    } else if (WRAPPERS.has(d.type)) {
      d = innerDeclarator(d);
    } else {
      return null;
    }
  }
  return null;
}

/** The innermost function_declarator of a function definition: the one with the function's name and parameters. */
function ownDeclarator(fn: SyntaxNode): SyntaxNode | null {
  let found: SyntaxNode | null = null;
  for (let d: SyntaxNode | null = fn.childForFieldName('declarator'); d; d = innerDeclarator(d)) {
    if (d.type === 'function_declarator') found = d;
    else if (d.type === 'identifier') break;
  }
  return found;
}

function createRules(root: SyntaxNode, outline: FileOutline): CallRules {
  const functionsHere = new Set(outline.elements.filter((e) => e.kind === 'function').map((e) => e.name.replace(/#\d+$/, '')));
  const wanted = new Map<string, ImportBinding>();
  const localCache = new Map<number, Set<string>>();

  /** The names a function declares: its parameters and every variable declared in its body (the whole function: no block scopes). */
  function localsOf(fn: SyntaxNode): Set<string> {
    let names = localCache.get(fn.startIndex);
    if (names) return names;
    names = new Set();
    const add = (n: string | null): void => { if (n) names!.add(n); };
    for (const p of ownDeclarator(fn)?.childForFieldName('parameters')?.namedChildren ?? []) {
      if (p.type === 'parameter_declaration') add(declaredName(p.childForFieldName('declarator'), true));
    }
    for (const decl of fn.descendantsOfType('declaration')) for (const d of decl.childrenForFieldName('declarator')) add(declaredName(d, false));
    localCache.set(fn.startIndex, names);
    return names;
  }

  const enclosingFunction = (n: SyntaxNode): SyntaxNode | null => {
    for (let p = n.parent; p; p = p.parent) if (p.type === 'function_definition') return p;
    return null;
  };

  const none: CalleeHit = { name: null, nameNode: null, head: null };
  function calleeOf(call: SyntaxNode): CalleeHit {
    const fn = call.childForFieldName('function');
    if (fn?.type !== 'identifier') return none;   // `s->cb(x)`, `(*fp)(x)`, `fns[i](x)`: a function pointer, unresolved
    const name = fn.text;
    const around = enclosingFunction(call);
    if (around && localsOf(around).has(name)) return none;   // a parameter or local of that name: not the function `name`
    if (!functionsHere.has(name) && !wanted.has(name)) wanted.set(name, { local: name, imported: name, spec: fnSpec(name), byResolver: true });
    return { name, nameNode: fn, head: fn };
  }

  /** False for a node that is no call: an ALL_CAPS macro invocation and the operator-like names. */
  function accept(call: SyntaxNode): boolean {
    const fn = call.childForFieldName('function');
    return fn?.type !== 'identifier' || !(MACRO_NAME.test(fn.text) || NOT_CALLS.has(fn.text));
  }

  return {
    calls: ['call_expression'],
    accept,
    callee: calleeOf,
    receiver: () => false,
    instanceNodes: [],
    instance: () => null,
    bindings: () => [...wanted.values()],
    builtins: new Set<string>(),
    uses: () => [],
  };
}

/**
 * The calls reader of the language: `f(x)` of a function of the file, or of another file through the resolver's `fn f` answers;
 * see the header for what is no call and what stays unresolved. Owner: the nearest function (or function-like macro) of the
 * outline, else MODULE_CALLER.
 */
export function createCalls(host: PackHost): (tree: Tree, outline: FileOutline) => FileCalls {
  return (tree, outline) => host.createCallsCollector(tree, outline, createRules(tree.rootNode, outline), 'c-calls');
}
