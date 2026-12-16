import type { StubKind, SyntaxNode } from './kit';

/** The statements of a Go function body: the `block` holds them in a `statement_list`; comments are no statements. */
export function bodyStatements(body: SyntaxNode): SyntaxNode[] {
  const list = body.namedChildren.flatMap((c) => (c.type === 'statement_list' ? c.namedChildren : [c]));
  return list.filter((c) => c.type !== 'comment');
}

/** `panic("not implemented")`, `panic("TODO: ...")`, `panic(errors.New("unimplemented"))`: the message says it is a placeholder. */
const PLACEHOLDER = /not\s+(?:yet\s+)?(?:implemented|supported)|\btodo\b|unimplemented|\bfixme\b/i;

/**
 * A Go function or method whose whole body is one `panic(...)` is a stub: 'todo' when the message says "not implemented",
 * "TODO", "unimplemented" or "FIXME", else 'throws'. An empty body is NOT a stub (a no-op method is legitimate Go, like
 * Rust's empty body), nor is a body that only returns. A declaration without a body (assembly, linkname) has none.
 */
export function goStubKind(fn: SyntaxNode): StubKind | null {
  const body = fn.childForFieldName('body');
  if (!body || body.type !== 'block') return null;
  const statements = bodyStatements(body);
  if (statements.length !== 1) return null;
  const stmt = statements[0];
  const call = stmt.type === 'expression_statement' ? stmt.namedChild(0) : null;
  if (call?.type !== 'call_expression' || call.childForFieldName('function')?.text !== 'panic') return null;
  const args = call.childForFieldName('arguments')?.text ?? '';
  return PLACEHOLDER.test(args) ? 'todo' : 'throws';
}
