import type { ImportHit, ImportRule, PackHost, RawImport, SyntaxNode, Tree } from './kit';
import { argsOf, literalName } from './model';

// Ruby imports (b597): the calls `require 'x'`, `require_relative 'x'`, `load 'x.rb'` and `autoload :Const, 'x'` with a
// LITERAL path, anywhere in the file (a lazy `require` inside a method counts). The spec is the path as written, except
// that a path relative to the requiring file is written with its `./` or `../`:
//   require_relative 'a/b'                            -> ./a/b   (require_relative '../lib/x' stays ../lib/x)
//   require File.expand_path('../x', __FILE__)         -> ./x
//   require File.expand_path('x', __dir__)             -> ./x
//   require File.join(__dir__, 'a', 'b')               -> ./a/b
//   require File.dirname(__FILE__) + '/x'  and  require "#{__dir__}/x"   -> ./x
// A path that is not a literal (`require name`, `require "x/#{y}"`, `require File.join(root, 'x')`) gives no import: the
// pipeline only sees what the file says in plain text. `gem 'x'` (a Gemfile) is no import; Gemfile and Rakefile are not
// scanned (no extension).

const REQUIRES = new Set(['require', 'require_relative', 'require_dependency', 'load']);

interface PathValue { base: 'dir' | 'file' | null; rel: string }

/** A path expression made of literals, `__dir__`, `__FILE__`, `File.dirname`, `File.join`, `File.expand_path`, `+` and interpolated `__dir__`; null otherwise. */
export function pathValue(n: SyntaxNode | null | undefined): PathValue | null {
  if (!n) return null;
  if (n.type === 'string') {
    const lit = literalName(n);
    if (lit !== null) return { base: null, rel: lit };
    const [first, ...rest] = n.namedChildren;
    const interp = first?.type === 'interpolation' ? pathValue(first.namedChild(0)) : null;
    if (!interp || interp.rel !== '' || !rest.every((c) => c.type === 'string_content')) return null;
    return { base: interp.base, rel: rest.map((c) => c.text).join('') };
  }
  if (n.type === 'parenthesized_statements') return pathValue(n.namedChild(0));
  if (n.type === 'identifier' && n.text === '__dir__') return { base: 'dir', rel: '' };
  if (n.type === 'file' || (n.type === 'identifier' && n.text === '__FILE__')) return { base: 'file', rel: '' };
  if (n.type === 'binary' && n.childForFieldName('operator')?.text === '+') {
    const l = pathValue(n.childForFieldName('left'));
    const r = pathValue(n.childForFieldName('right'));
    return l && r && r.base === null ? { base: l.base, rel: l.rel + r.rel } : null;
  }
  if (n.type !== 'call') return null;
  const recv = n.childForFieldName('receiver');
  if (recv?.text !== 'File' && recv?.text !== '::File') return null;
  const m = n.childForFieldName('method')?.text;
  const args = argsOf(n);
  if (m === 'dirname' && args.length === 1) {
    const a = pathValue(args[0]);
    return a && a.rel === '' && a.base ? { base: 'dir', rel: '' } : null;
  }
  if (m === 'join' && args.length >= 1) {
    const parts = args.map(pathValue);
    if (parts.some((p, i) => p === null || (i > 0 && p.base !== null))) return null;
    const [head, ...tail] = parts as PathValue[];
    return { base: head.base, rel: [head.rel, ...tail.map((t) => t.rel)].filter((s, i) => i === 0 || s !== '').join('/').replace(/\/{2,}/g, '/') };
  }
  if (m === 'expand_path' && args.length === 2) {
    const rel = pathValue(args[0]);
    const base = pathValue(args[1]);
    if (!rel || rel.base !== null || !base || base.rel !== '' || !base.base) return null;
    if (base.base === 'dir') return { base: 'dir', rel: rel.rel };
    return rel.rel.startsWith('../') ? { base: 'dir', rel: rel.rel.slice(3) } : null;   // expand_path('../x', __FILE__): the file's own folder
  }
  return null;
}

/** The spec of the path argument of a require-like call, or null when it is no literal. */
function specOf(method: string, arg: SyntaxNode | undefined): string | null {
  const v = pathValue(arg);
  if (!v || (v.base === null && v.rel === '')) return null;
  if (v.base !== null) {
    const rel = v.rel.replace(/^\/+/, '');
    if (rel === '') return null;
    return rel.startsWith('../') || rel.startsWith('./') ? rel : `./${rel}`;
  }
  if (method === 'require_relative') return v.rel.startsWith('.') || v.rel.startsWith('/') ? v.rel : `./${v.rel}`;
  return v.rel;
}

const RULES: Record<string, ImportRule> = {
  call: {
    hits(node): ImportHit[] | null {
      const m = node.childForFieldName('method')?.text;
      const recv = node.childForFieldName('receiver');
      if (!m || (recv && recv.text !== 'Kernel')) return null;
      if (m === 'autoload') {
        const args = argsOf(node);
        const spec = args.length === 2 && args[0].type === 'simple_symbol' ? specOf('require', args[1]) : null;
        return spec ? [{ spec, kind: 'require' }] : null;
      }
      if (!REQUIRES.has(m)) return null;
      const spec = specOf(m, argsOf(node)[0]);
      return spec ? [{ spec, kind: 'require' }] : null;
    },
  },
};

/** The imports reader of the language: `host.collectImports` walks the tree with RULES. */
export function createImports(host: PackHost): (tree: Tree) => RawImport[] {
  return (tree) => host.collectImports(tree, RULES, 'ruby-imports');
}
