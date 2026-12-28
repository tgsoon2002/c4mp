import * as fs from 'fs';
import * as path from 'path';
import type { PackHost, ResolveResult } from './kit';

// The `source` resolver (spec 2.3). Only the forms below are read; each is what bash itself computes, so every answer is
// provable. It reads file text for the `#!` line and the `VAR=` lines and parses nothing.
//   - this file's folder: `${BASH_SOURCE%/*}`, `$(dirname "${BASH_SOURCE[0]}")`, ... (also `$( cd ... && pwd )`)
//   - the same from `$0`, only in a file that starts with `#!` (a sourced file's `$0` is its caller)
//   - `$VAR/...` with `VAR` assigned once, at the top level of this file, to one of those
//   - a literal relative path: this file's folder, then the repo root; exactly one existing file
// Quotes inside a path are removed as bash removes them (`"$DIR"/a.sh`).

/** A folder expression read at the start of a text: from `$0` or not, the literal path added to this file's folder, the rest. */
interface Folder { zero: boolean; add: string; rest: string }

const SOURCE_DIR = /^\$\{BASH_SOURCE(?:\[0\])?%\/\*\}/;
const ZERO_DIR = /^\$\{0%\/\*\}/;
const DIRNAME = /^\$\(\s*dirname(?:\s+--)?\s+("?)(\$\{BASH_SOURCE(?:\[0\])?\}|\$BASH_SOURCE|\$\{0\}|\$0)\1\s*\)/;
const CD = /^\$\(\s*cd(?:\s+--)?\s+/;
/** What may follow the folder of a `cd`: redirections that hide output, then `&& pwd )`. */
const AND_PWD = /^(?:\s*[12]?>\s*(?:\/dev\/null|&[12]))*\s*&&\s*pwd\s*\)/;
/** Literal path characters after a folder expression: no expansion, glob, blank or shell operator. */
const LITERAL_TAIL = /^(?:\/[^$`"'\\\s*?[()<>|;&#]*)*/;

/** The folder expression at the start of `text` (without quotes around it), or null. */
function folderBase(text: string): Folder | null {
  let m = SOURCE_DIR.exec(text);
  if (m) return { zero: false, add: '', rest: text.slice(m[0].length) };
  m = ZERO_DIR.exec(text);
  if (m) return { zero: true, add: '', rest: text.slice(m[0].length) };
  m = DIRNAME.exec(text);
  if (m) return { zero: /0/.test(m[2].replace('[0]', '')), add: '', rest: text.slice(m[0].length) };
  m = CD.exec(text);
  if (!m) return null;
  const inner = folderExpression(text.slice(m[0].length));
  const end = inner && AND_PWD.exec(inner.rest);
  return inner && end ? { zero: inner.zero, add: inner.add, rest: inner.rest.slice(end[0].length) } : null;
}

/** A folder expression with the literal path after it, quoted or not: `"$(dirname "$0")/.."`. */
function folderExpression(text: string): Folder | null {
  const quoted = text.startsWith('"');
  const base = folderBase(quoted ? text.slice(1) : text);
  if (!base) return null;
  const tail = LITERAL_TAIL.exec(base.rest)![0];
  const rest = base.rest.slice(tail.length);
  if (quoted && !rest.startsWith('"')) return null;
  return { zero: base.zero, add: base.add + tail, rest: quoted ? rest.slice(1) : rest };
}

/** The value of `name` when this file assigns it exactly once, at the top level, to a folder expression; else null. */
function assignedFolder(code: string, name: string): Folder | null {
  const lines = code.split('\n').filter((l) => !l.trimStart().startsWith('#'));
  const writes = new RegExp(`(?:^|[\\s;&|({])${name}\\+?=|\\bfor\\s+${name}\\b|\\bread\\s[^;|&]*\\b${name}\\b|\\bprintf\\s+-v\\s+${name}\\b`, 'g');
  const top = new RegExp(`^(?:(?:export|readonly|declare|typeset)(?:\\s+-\\w+)*\\s+)?${name}=(.*)$`);
  let count = 0;
  let value: string | null = null;
  for (const line of lines) {
    count += line.match(writes)?.length ?? 0;
    const m = top.exec(line);
    if (m) value = m[1];
  }
  if (count !== 1 || value === null) return null;
  const folder = folderExpression(value);
  return folder && /^\s*(?:[#;].*)?$/.test(folder.rest) ? folder : null;
}

/**
 * The resolver of the shell language: `source` specs of the scanned `.sh` / `.bash` files to a file of the repo.
 */
export function createShellResolver(
  host: PackHost,
  repoRoot: string,
  sourceFiles: string[]
): (fromFile: string, spec: string) => ResolveResult {
  const { createResolverKit, internal, external, unresolved, TARGET_IGNORED } = host.resolveKit;
  const kit = createResolverKit('shell', repoRoot, sourceFiles);
  const texts = new Map<string, string>();
  const textOf = (file: string): string => {
    let text = texts.get(file);
    if (text === undefined) texts.set(file, (text = fs.readFileSync(path.join(repoRoot, file), 'utf8')));
    return text;
  };
  const isFile = (rel: string): boolean => fs.statSync(path.join(repoRoot, rel), { throwIfNoEntry: false })?.isFile() ?? false;
  const inside = (rel: string): boolean => rel !== '..' && !rel.startsWith('../');

  /** The answer for the candidate paths of one spec (repo-relative, `..` folded): exactly one existing file is taken. */
  function answer(candidates: string[]): ResolveResult {
    const inRepo = [...new Set(candidates)].filter(inside);
    if (inRepo.length === 0) return external('outside repo');
    const hits = inRepo.filter((c) => kit.files.has(c) || isFile(c));
    if (hits.length > 1) return unresolved('ambiguous path');
    if (hits.length === 0) return unresolved('not found');
    const hit = hits[0];
    if (kit.files.has(hit)) return internal(hit);
    // a shell file the scan skipped (an ignored folder), else a file with no extension or of another kind
    return unresolved(/\.(?:sh|bash)$/.test(hit) ? TARGET_IGNORED : 'not a shell file c4mp reads');
  }

  /** This file's folder plus the path of a folder expression plus `tail`. */
  function fromFolder(fromFile: string, folder: Folder, tail: string): ResolveResult {
    if (folder.zero && !textOf(fromFile).startsWith('#!')) return unresolved('$0 is the caller in a sourced file');
    const rest = tail.replace(/"/g, '');
    if (rest !== '' && (!rest.startsWith('/') || /[$`\\*?[()<>]/.test(rest))) return unresolved('dynamic path');
    return answer([path.posix.join(kit.dirOf(fromFile), `.${folder.add}${rest}`)]);
  }

  return kit.resolver((fromFile, spec) => {
    const quoted = spec.startsWith('"');
    const base = folderBase(quoted ? spec.slice(1) : spec);
    if (base) return fromFolder(fromFile, base, base.rest);
    const variable = /^"?\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))"?(?=\/)/.exec(spec);
    const name = variable?.[1] ?? variable?.[2];
    if (variable && name !== 'HOME') {
      const folder = assignedFolder(textOf(fromFile), name!);
      return folder ? fromFolder(fromFile, folder, spec.slice(variable[0].length)) : unresolved('dynamic path');
    }
    if (spec.startsWith("'")) return unresolved('dynamic path');
    const plain = spec.replace(/"/g, '');
    if (/^(?:\/|~|\$HOME(?![\w])|\$\{HOME\})/.test(plain)) return external('system');
    if (/[$`\\*?[()<>]/.test(plain)) return unresolved('dynamic path');
    return answer([path.posix.join(kit.dirOf(fromFile), plain), path.posix.normalize(plain)]);
  });
}
