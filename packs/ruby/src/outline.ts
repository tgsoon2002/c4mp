import type { ElementKind, FileOutline, NestedRules, PackHost, SyntaxNode, Tree } from './kit';
import { readModel } from './model';
import { rubyStubKind } from './stubs';

// Kind mapping: `module` and `class` are both 'class' (the board: flat under the last name segment, `class A::B` is B);
// a `def` in a class or module is a 'method' `Class.name` (instance, `self.`, `class << self` and `module_function`
// alike: Ruby's own `Class#m` / `Class.m` split is not in the name, see README), a top-level `def` a 'function'.
// Generated members (attr_*, Struct.new(:a), define_method(:m) with a literal name) are 'method' elements too, spanning
// the declaring call, so a call `x.name` reaches them. Constants are values (`X`, `Class::X`). Visibility keywords
// (`private`, `protected`) change no name. A def inside a method body is a nested function `outer.inner`.

/** A `def` inside a method body: the name of the method it defines (b782 nested functions). */
function nestedRules(): NestedRules {
  return {
    scopes: ['method', 'singleton_method'],
    skip: ['class', 'module', 'singleton_class'],
    nameOf: (n) => (n.type === 'method' || n.type === 'singleton_method' ? n.childForFieldName('name')?.text ?? null : null),
    stub: (n) => (n.type === 'method' || n.type === 'singleton_method' ? rubyStubKind(n) : null),
  };
}

/** The outline reader of the language, over the kit of `host`. */
export function createOutline(host: PackHost): (tree: Tree, file: string, code: string) => FileOutline {
  return (tree, file, code) => extractRubyOutline(host, tree, file, code);
}

function extractRubyOutline(host: PackHost, tree: Tree, file: string, code: string): FileOutline {
  const out = host.createOutlineBuilder('ruby-outline', tree, file, code);
  const model = readModel(tree.rootNode);
  for (const d of model.decls) {
    const node: SyntaxNode = d.node;
    if (d.kind === 'value') out.addValue(d.name, node);
    else out.add(d.name, d.kind as ElementKind, node, d.def ? rubyStubKind(d.def) : null);
  }
  return out.finish(nestedRules());
}
