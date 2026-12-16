import type { ElementKind, FileOutline, PackHost, SyntaxNode, Tree } from './kit';
import { javaStubKind } from './stubs';

// Kind mapping (the convention of C# and TypeScript): class and record are 'class' (data plus methods); interface, enum and
// annotation type are 'type'. A method or constructor is a 'method' named `Type.name` (a constructor `Type.Type`, a record's
// compact constructor too); a repeat of a name gets `#2`, `#3` from the outline builder (overloads, and the same method name
// in two nested types of one name). A nested type is listed FLAT under its plain name with its own methods, to any depth
// (`Outer.Inner.m` is never written: the call graph splits a caller at its first '.'); a local class (declared in a method
// body) and an anonymous class (`new T() { ... }`, an enum constant's body) are no elements, nor are their methods.
// Lambdas are no elements. Interface methods (abstract, default, static) are listed like a trait's. Annotations are part of
// the declaration node (its line range starts at the first annotation or modifier); a Javadoc comment above is not.
// Fields are not elements; a constant is a value (side list) named `Type.NAME`: a `static final` field, any field of an
// interface or annotation type, and every enum constant.

const TYPE_KINDS: Record<string, ElementKind> = {
  class_declaration: 'class',
  record_declaration: 'class',
  interface_declaration: 'type',
  enum_declaration: 'type',
  annotation_type_declaration: 'type',
};
const METHOD_TYPES = new Set(['method_declaration', 'constructor_declaration', 'compact_constructor_declaration']);
const CONSTANT_HOLDERS = new Set(['interface_declaration', 'annotation_type_declaration']);

/** True when the declaration has the modifier keyword `word` (`static`, `final`): the keywords are unnamed children of `modifiers`. */
export function hasModifier(decl: SyntaxNode, word: string): boolean {
  return decl.children.find((c) => c.type === 'modifiers')?.children.some((c) => c.type === word) ?? false;
}

/** The members of a type body, `enum_body_declarations` included (the grammar puts an enum's members in that node). */
export function membersOf(body: SyntaxNode): SyntaxNode[] {
  return body.namedChildren.flatMap((c) => (c.type === 'enum_body_declarations' ? c.namedChildren : [c]));
}

/** The outline reader of the language, over the kit of `host`. */
export function createOutline(host: PackHost): (tree: Tree, file: string, code: string) => FileOutline {
  return (tree, file, code) => extractJavaOutline(host, tree, file, code);
}

function extractJavaOutline(host: PackHost, tree: Tree, file: string, code: string): FileOutline {
  const out = host.createOutlineBuilder('java-outline', tree, file, code);

  function addMembers(type: SyntaxNode, name: string, body: SyntaxNode): void {
    const constants = CONSTANT_HOLDERS.has(type.type);
    for (const member of membersOf(body)) {
      if (METHOD_TYPES.has(member.type)) {
        const memberName = member.childForFieldName('name')?.text;
        if (memberName) out.add(`${name}.${memberName}`, 'method', member, javaStubKind(member));
      } else if (member.type === 'enum_constant') {
        const constant = member.childForFieldName('name')?.text;
        if (constant) out.addValue(`${name}.${constant}`, member);
      } else if ((member.type === 'constant_declaration' || member.type === 'field_declaration') && (constants || (hasModifier(member, 'static') && hasModifier(member, 'final')))) {
        for (const d of member.childrenForFieldName('declarator')) {
          const field = d.childForFieldName('name')?.text;
          if (field) out.addValue(`${name}.${field}`, member);
        }
      }
    }
  }

  // The compilation unit and every type body hold type declarations; a body's own members were just added.
  function walk(parent: SyntaxNode): void {
    for (const node of parent.namedChildren) {
      const kind = TYPE_KINDS[node.type];
      if (kind) {
        const name = node.childForFieldName('name')?.text;
        if (!name) continue;
        out.add(name, kind, node);
        const body = node.childForFieldName('body');
        if (body) { addMembers(node, name, body); walk(body); }
      } else if (node.type === 'enum_body_declarations') {
        walk(node);
      }
    }
  }
  walk(tree.rootNode);
  return out.finish();
}
