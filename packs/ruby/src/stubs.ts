import type { StubKind, SyntaxNode } from './kit';

/** The statements of a method body: `body_statement` holds them (an endless `def m = expr` has the expression itself). */
export function bodyStatements(def: SyntaxNode): SyntaxNode[] {
  const body = def.childForFieldName('body');
  if (!body) return [];
  const list = body.type === 'body_statement' ? body.namedChildren : [body];
  return list.filter((c) => c.type !== 'comment');
}

/** `raise "not implemented"`, `fail "TODO: ..."`, `raise NotImplementedError, "#{self.class}#m"`: the message or the class says it is a placeholder. */
const PLACEHOLDER = /not\s+(?:yet\s+)?(?:implemented|supported)|\btodo\b|unimplemented|\bfixme\b|NotImplementedError/i;

/**
 * A Ruby method whose whole body is one `raise` / `fail` is a stub: 'todo' when it raises NotImplementedError or the
 * message says "not implemented", "TODO", "unimplemented" or "FIXME", else 'throws'. An empty body is NOT a stub (a
 * no-op `def setup; end` is legitimate Ruby; the board says so), except an empty body whose comment says TODO/FIXME/not
 * implemented ('todo'). A body that only returns nil is none.
 */
export function rubyStubKind(def: SyntaxNode): StubKind | null {
  const statements = bodyStatements(def);
  if (statements.length === 0) {
    const comments = def.descendantsOfType('comment').map((c) => c.text).join('\n');
    return /\bTODO\b|\bFIXME\b|not implemented/i.test(comments) ? 'todo' : null;
  }
  if (statements.length !== 1) return null;
  const stmt = statements[0];
  if (stmt.type !== 'call' || stmt.childForFieldName('receiver')) return null;
  const m = stmt.childForFieldName('method')?.text;
  if (m !== 'raise' && m !== 'fail') return null;
  const args = stmt.childForFieldName('arguments')?.text ?? '';
  return PLACEHOLDER.test(args) ? 'todo' : 'throws';
}
