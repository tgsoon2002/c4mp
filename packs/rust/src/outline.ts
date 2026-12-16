import type { CodeElement, ElementKind, FileOutline, PackHost, SyntaxNode, Tree } from './kit';
import { rustStubKind } from './stubs';

// Kind mapping (same convention as Python/TypeScript): struct and union are 'class' (data plus
// methods); enum and trait are 'type' (like TS interface/enum). A function is 'function' at file
// or module level, 'method' inside an impl or trait, named `Type.method` (the shared dotted
// convention). Modules are not elements. b1188: a fn of an inline `mod a { mod b { } }` is named by the mod path with
// the same dot, `a.b.f` (`tests.it_works`; the test runner writes it `tests::it_works`), and keeps its old plain name as
// `alias`; types, impls, methods and macros of a mod keep their plain names. b571: a `macro_rules! m` is the function
// `m`, a `fn f` written in its rules `m.f`.
const TYPE_KINDS: Record<string, ElementKind> = {
  struct_item: 'class',
  union_item: 'class',
  enum_item: 'type',
  trait_item: 'type',
};

/** Base name of an impl's `type` field: Foo<T> -> Foo, a::b::Foo -> Foo, &Foo -> Foo. */
export function typeName(node: SyntaxNode | null): string | null {
  if (!node) return null;
  if (node.type === 'type_identifier') return node.text;
  if (node.type === 'scoped_type_identifier') return node.childForFieldName('name')?.text ?? null;
  if (node.type === 'generic_type' || node.type === 'reference_type') return typeName(node.childForFieldName('type'));
  return node.text;
}

/**
 * b1188: sets `alias` on each element whose name differs from the one it had before the fns of an inline mod were named
 * by the mod (`tests.it_works` was `it_works`): the plain name with the same `#2` suffix rule, elements in line order.
 * Plan links, show and edit written with the old name still find the element (elementsNamed), and so does the call judge.
 */
export function setAliases(elements: CodeElement[], raw: Map<CodeElement, string>): void {
  const taken = new Set<string>();
  for (const e of elements) {
    const base = raw.get(e) ?? e.name;
    let old = base;
    for (let s = 2; taken.has(old); s++) old = `${base}#${s}`;
    taken.add(old);
    if (old !== e.name) e.alias = old;
  }
}

function extractRustOutline(host: PackHost, tree: Tree, file: string, code: string): FileOutline {
  const out = host.createOutlineBuilder('rust-outline', tree, file, code);
  const flat = new Map<CodeElement, string>();   // b1188: a fn of an inline mod -> its plain name (the name before b1188)

  // Methods of an impl or trait body; `owner` is the type name.
  function members(body: SyntaxNode | null, owner: string): void {
    for (const child of body?.namedChildren ?? []) {
      if (child.type !== 'function_item' && child.type !== 'function_signature_item') continue;
      const name = child.childForFieldName('name')?.text;
      if (name) out.add(`${owner}.${name}`, 'method', child, rustStubKind(child));
    }
  }

  // `mods`: the inline modules around `parent`, outermost first (b1188: a fn in them is `a.b.f`).
  function walk(parent: SyntaxNode, mods: string[]): void {
    for (const node of parent.namedChildren) {
      const name = node.childForFieldName('name')?.text;
      if (node.type === 'function_item' && name) {
        out.add([...mods, name].join('.'), 'function', node, rustStubKind(node));
        if (mods.length) flat.set(out.elements[out.elements.length - 1], name);
      } else if (TYPE_KINDS[node.type] && name) {
        out.add(name, TYPE_KINDS[node.type], node);
        if (node.type === 'trait_item') members(node.childForFieldName('body'), name);
      } else if (node.type === 'impl_item') {
        const owner = typeName(node.childForFieldName('type'));
        if (owner) members(node.childForFieldName('body'), owner);
      } else if (node.type === 'mod_item') {
        const body = node.childForFieldName('body');
        if (body && name) walk(body, [...mods, name]);
      } else if (node.type === 'macro_definition') {
        macro(node);
      }
    }
  }

  // b571: `macro_rules! m { ... }` is the function `m`; each `fn f(...) { ... }` written in its rules is the function
  // `m.f` (the rules are token trees, not items: `fn` then a plain name, up to the next `{ ... }` tree; `fn $name` is not read).
  function macro(node: SyntaxNode): void {
    const name = (node.childForFieldName('name') ?? node.namedChildren.find((c) => c.type === 'identifier'))?.text;
    if (!name) return;
    out.add(name, 'function', node);
    const visit = (tt: SyntaxNode): void => {
      const kids = tt.children;
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        if (k.type === 'token_tree' || k.type === 'token_repetition') visit(k);
        if (k.type !== 'fn' || kids[i + 1]?.type !== 'identifier') continue;
        let j = i + 2;
        while (j < kids.length && kids[j].type !== ';' && !(kids[j].type === 'token_tree' && kids[j].child(0)?.type === '{')) j++;
        if (kids[j]?.type !== 'token_tree') continue;
        out.addLines(`${name}.${kids[i + 1].text}`, 'function', k.startPosition.row + 1, kids[j].endPosition.row + 1);
      }
    };
    for (const rule of node.namedChildren) {
      if (rule.type === 'macro_rule') {
        const body = rule.childForFieldName('right') ?? rule.namedChildren.find((c) => c.type === 'token_tree');
        if (body) visit(body);
      }
    }
  }

  walk(tree.rootNode, []);
  const raw = new Map(out.elements.map((e) => [e, flat.get(e) ?? e.name] as const));
  const outline = out.finish();
  setAliases(outline.elements, raw);
  return outline;
}

/** The outline reader of the language, over the kit of `host`. */
export function createOutline(host: PackHost): (tree: Tree, file: string, code: string) => FileOutline {
  return (tree, file, code) => extractRustOutline(host, tree, file, code);
}
