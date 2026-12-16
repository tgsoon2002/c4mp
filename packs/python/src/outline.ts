import type { FileOutline, NestedRules, PackHost, StubKind, SyntaxNode, Tree } from './kit';
import { pythonStubKind } from './stubs';

/**
 * True when a decorated_definition carries `@overload` or `@<module>.overload` (typing, typing_extensions):
 * a type-only signature stub. It is not an element, like a TypeScript overload signature, so the real
 * implementation keeps the plain name instead of getting `#N`.
 */
function isOverloadStub(decorated: SyntaxNode): boolean {
  return decorated.namedChildren.some((d) => {
    if (d.type !== 'decorator') return false;
    const expr = d.namedChild(0);
    if (expr?.type === 'identifier') return expr.text === 'overload';
    return expr?.type === 'attribute' && expr.childForFieldName('attribute')?.text === 'overload';
  });
}

/** b782: the function a statement declares inside a function body: `def f`, a decorated `def f` (its decorators included),
 *  or `f = lambda ...` (b579). */
export function pythonNestedName(node: SyntaxNode): string | null {
  const def = node.type === 'decorated_definition' ? node.childForFieldName('definition') : node;
  if (def?.type === 'function_definition') return def.childForFieldName('name')?.text || null;
  return lambdaName(node);   // b579: `f = lambda ...` in a body
}

/** b579: the NAME of a `NAME = lambda ...` statement (also `NAME: T = lambda ...`), else null. */
export function lambdaName(stmt: SyntaxNode): string | null {
  if (stmt.type !== 'expression_statement') return null;
  const a = stmt.namedChild(0);
  if (a?.type !== 'assignment') return null;
  const left = a.childForFieldName('left');
  return left?.type === 'identifier' && a.childForFieldName('right')?.type === 'lambda' ? left.text : null;
}

/** b782: nested functions of Python; a class inside a body is not walked here (b579: it is an element, classesInBody). */
function nestedRules(host: PackHost): NestedRules {
  return {
    scopes: ['function_definition', 'lambda'],
    skip: ['class_definition'],
    nameOf: pythonNestedName,
    stub: (n) => lambdaName(n) ? null : pythonStubKind(host, n.type === 'decorated_definition' ? n.childForFieldName('definition') ?? n : n),
  };
}

/** The outline reader of the language, over the kit of `host`. */
export function createOutline(host: PackHost): (tree: Tree, file: string, code: string) => FileOutline {
  return (tree, file, code) => extractPythonOutline(host, tree, file, code);
}

function extractPythonOutline(host: PackHost, tree: Tree, file: string, code: string): FileOutline {
  const log = host.log;
  const out = host.createOutlineBuilder('python-outline', tree, file, code);

  /** Skip (and log) an @overload stub; true when skipped. */
  function skipOverload(decorated: SyntaxNode): boolean {
    if (!isOverloadStub(decorated)) return false;
    log('python-outline', 'skip', { file, type: decorated.type, line: decorated.startPosition.row + 1, reason: '@overload signature stub' });
    return true;
  }

  /** A module-level `NAME = value` (also `NAME: T = value`) goes to the side list (b681). Tuple, attribute and
   *  subscript targets, and an annotation without a value (`X: int`), are skipped; `X = Y = 1` lists X only. */
  function addAssignment(stmt: SyntaxNode): void {
    const a = stmt.namedChild(0);
    if (a?.type !== 'assignment') return;
    const left = a.childForFieldName('left');
    if (left?.type !== 'identifier' || !a.childForFieldName('right')) {
      log('python-outline', 'skip', { file, type: a.type, line: stmt.startPosition.row + 1, reason: 'assignment is not a single NAME = value' });
      return;
    }
    out.addValue(left.text, stmt);
  }

  /** b579: class `def` (the class_definition of `node`, itself or its decorated_definition) named `prefix.Name`
   *  (`Name` at module level), then its body. */
  function addClass(node: SyntaxNode, def: SyntaxNode, prefix?: string): void {
    const name = def.childForFieldName('name')?.text;
    if (!name) return;
    const full = prefix ? `${prefix}.${name}` : name;
    out.add(full, 'class', node);
    processClassBody(def, full);
  }

  /** A function `def` (of `node`, itself or its decorated_definition) named `name`, then the classes in its body. */
  function addFunction(node: SyntaxNode, def: SyntaxNode, name: string, kind: 'function' | 'method'): void {
    // __init__ never gets a stub
    out.add(name, kind, node, kind === 'method' && name.endsWith('.__init__') ? null : pythonStubKind(host, def));
    classesInBody(def, name);
  }

  /**
   * b579: the classes declared inside a function body (a factory's local class, django's ManyRelatedManager), named
   * `fn.Class` with their members. A def on the way extends the prefix the way b782 names nested functions
   * (`outer.inner.Class`); the defs themselves stay b782's nested list.
   */
  function classesInBody(fn: SyntaxNode, prefix: string): void {
    const visit = (node: SyntaxNode, at: string): void => {
      for (const child of node.namedChildren) {
        const def = child.type === 'decorated_definition' ? child.childForFieldName('definition') : child;
        if (def?.type === 'class_definition') {
          addClass(child, def, at);
        } else if (def?.type === 'function_definition') {
          const name = def.childForFieldName('name')?.text;
          if (name) visit(def, `${at}.${name}`);
        } else if (child.type !== 'lambda') {
          visit(child, at);
        }
      }
    };
    const body = fn.childForFieldName('body');
    if (body) visit(body, prefix);
  }

  /** The members of a class body: methods (`Class.method`), `NAME = lambda ...` attributes as methods (b579) and
   *  nested classes (`Class.Inner`, b579). Plain attributes are not elements (there is no field kind). */
  function processClassBody(classNode: SyntaxNode, className: string): void {
    const body = classNode.childForFieldName('body');
    if (!body) return;

    for (const child of body.namedChildren) {
      const def = child.type === 'decorated_definition' ? child.childForFieldName('definition') : child;
      if (def?.type === 'class_definition') {
        addClass(child, def, className);
        continue;
      }
      if (def?.type === 'function_definition') {
        if (child !== def && skipOverload(child)) continue;
        const methodName = def.childForFieldName('name');
        if (methodName?.text) addFunction(child, def, `${className}.${methodName.text}`, 'method');
        continue;
      }
      const lambda = lambdaName(child);
      if (lambda) out.add(`${className}.${lambda}`, 'method', child);
    }
  }

  // Process top-level definitions
  for (const node of tree.rootNode.children) {
    const def = node.type === 'decorated_definition' ? node.childForFieldName('definition') : node;
    if (!def) {
      log('python-outline', 'skip', { file, type: node.type, line: node.startPosition.row + 1, reason: 'decorated without definition' });
      continue;
    }

    if (def.type === 'class_definition') {
      // a decorated class uses the decorated_definition's line range
      addClass(node, def);
      continue;
    }

    if (def.type === 'function_definition') {
      if (node !== def && skipOverload(node)) continue;
      const name = def.childForFieldName('name')?.text;
      // a module-level function's range starts at its `def`, below its decorators
      if (name) addFunction(def, def, name, 'function');
      continue;
    }

    if (node.type === 'expression_statement') {
      // b579: `f = lambda ...` is a function; any other `NAME = value` a value
      const lambda = lambdaName(node);
      if (lambda) out.add(lambda, 'function', node);
      else addAssignment(node);
    }

    // Log skipped types for debugging
    if (['import_statement', 'import_from_statement', 'assignment', 'expression_statement', 'comment'].includes(node.type)) {
      // These are expected at module level, don't log them
      continue;
    }

    log('python-outline', 'skip', { file, type: node.type, line: node.startPosition.row + 1, reason: 'not a function or class' });
  }

  return out.finish(nestedRules(host));
}
