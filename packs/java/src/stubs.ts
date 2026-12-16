import type { StubKind, SyntaxNode } from './kit';

/** The statements of a method or constructor body (`block` / `constructor_body`); comments are no statements. */
export function bodyStatements(body: SyntaxNode): SyntaxNode[] {
  return body.namedChildren.filter((c) => c.type !== 'line_comment' && c.type !== 'block_comment');
}

/** The message says the code is a placeholder: "not implemented", "TODO", "unimplemented", "FIXME", "not supported yet". */
export const PLACEHOLDER = /not\s+(?:yet\s+)?(?:implemented|supported)|\btodo\b|unimplemented|\bfixme\b/i;

/** The exceptions that, thrown alone, say "this is not written": `UnsupportedOperationException` and the commons-lang / Mockito / Guava kin. */
const NOT_WRITTEN = /(?:^|\.)(?:UnsupportedOperationException|NotImplementedException|NotImplementedError|NotYetImplementedException|UnimplementedException)$/;

/**
 * A Java method or constructor whose whole body is one `throw new X(...)` is a stub: 'todo' when the message says "not
 * implemented", "TODO", "unimplemented" or "FIXME" (any exception type), else 'throws' when X is UnsupportedOperationException
 * (or NotImplementedException ...). A lone `throw new IllegalStateException("closed")` is real code, not a stub. An empty
 * body is NOT a stub (a no-op override is legitimate Java, like Go's and Rust's); a body of only a `// TODO` comment is 'todo'.
 * An abstract or interface method has no body: no stub.
 */
export function javaStubKind(fn: SyntaxNode): StubKind | null {
  const body = fn.childForFieldName('body');
  if (!body || (body.type !== 'block' && body.type !== 'constructor_body')) return null;
  const statements = bodyStatements(body);
  if (statements.length === 0) {
    const comments = body.namedChildren.filter((c) => c.type === 'line_comment' || c.type === 'block_comment');
    return comments.length > 0 && comments.every((c) => PLACEHOLDER.test(c.text)) ? 'todo' : null;
  }
  if (statements.length !== 1 || statements[0].type !== 'throw_statement') return null;
  const thrown = statements[0].namedChildren[0];
  if (thrown?.type !== 'object_creation_expression') return null;
  const type = thrown.childForFieldName('type')?.text.replace(/<.*$/s, '') ?? '';
  const args = thrown.childForFieldName('arguments')?.text ?? '';
  if (PLACEHOLDER.test(args)) return 'todo';
  return NOT_WRITTEN.test(type) ? 'throws' : null;
}
