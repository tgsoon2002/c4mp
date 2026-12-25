/**
 * b1300: the parts of `edit rename` that top-level values, classes and types need (codeRename.ts plans and writes).
 * The sites come from nameSitesOf; what the data cannot prove is never edited and always said: a place where the new
 * name would mean something else refuses the rename (`rebindings`), an old name left in code is a note
 * (`codeMentionNotes`), and so is a name other projects can import (`publicNameNote`).
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Tree, SyntaxNode } from '../syntax';
import { EditError } from '../edit/errors';
import type { RenameEdit } from '../edit/rename';
import { getHandlers, handlerFor } from '../languages';
import { releaseTree } from '../languages/treesitter';
import type { QueryContext } from '../query/context';
import { nameSitesOf, nameTargets } from '../query/nameSites';
import type { NameSite, NameTarget } from '../query/nameSites';
import type { RenameEditSite } from '../query/renameSites';
import type { FileOutline, LanguageHandler, RenameSite } from '../types';

/** The sites of a name rename: `proven` and `unproven` as listed, `sites` the ones to edit, `kept` places whose text is another name, `offeredBy` the files that offer the name to others. */
export interface NameRenameEdits { proven: RenameSite[]; unproven: RenameSite[]; sites: RenameEditSite[]; kept: string[]; offeredBy: string[] }

/** One text of a file with its tree. */
export interface ParsedText { code: string; tree: Tree; outline: FileOutline }

/** A place the old name is still written after the rename (1-based). */
export interface Mention { file: string; line: number; column: number }

const at = (s: { file: string; line: number }): string => `${s.file}:${s.line}`;
const plain = (name: string): string => name.replace(/#\d+$/, '');

/** b1300: what a rename of `target` edits. Refused when the definition is not found, or a file already offers `newName`. */
export function nameRenameEdits(ctx: QueryContext, target: NameTarget, newName: string, allMatches: boolean): NameRenameEdits {
  const found = nameSitesOf(ctx, target);
  const own = found.sites.filter((s) => s.file === target.file && s.kind === 'definition');
  if (!own.some((s) => s.renameable && s.column !== undefined)) throw new EditError('invalid', `cannot find the name of ${target.name} in ${target.file}`);
  for (const other of nameTargets(ctx, newName)) {
    const both = nameSitesOf(ctx, other).offeredBy.filter((f) => found.offeredBy.includes(f));
    if (both.length > 0) throw new EditError('invalid', `${newName} is already a ${other.kinds[0]} (${at(other)}), and ${both[0]} has both names`);
  }
  const editable = (list: NameSite[]): NameSite[] => list.filter((s) => s.renameable && s.column !== undefined);
  const asSite = (s: NameSite): RenameSite => ({ file: s.file, line: s.line, column: s.column!, kind: s.kind });
  const asEdit = (s: NameSite): RenameEditSite => ({ file: s.file, line: s.line, column: s.column!, old: target.name, ...(s.shorthand && { text: 'shorthand' as const }) });
  const proven = editable(found.sites).sort((a, b) => Number(b.kind === 'definition') - Number(a.kind === 'definition'));
  const unproven = editable(found.unproven);
  return {
    proven: proven.map(asSite), unproven: unproven.map(asSite),
    sites: [...proven, ...(allMatches ? unproven : [])].map(asEdit),
    kept: [...new Set(found.sites.filter((s) => !s.renameable).map(at))],
    offeredBy: found.offeredBy,
  };
}

/** How a CommonJS export names a value: 'shorthand' (`{ X }`: one text for key and value) or the key's node (`X: X`, `exports.X = X`). */
export type ExportKey = 'shorthand' | SyntaxNode;
const isExports = (n: SyntaxNode | null): boolean => n?.text === 'module.exports' || n?.text === 'exports';

/** The CommonJS export key that gives the name at `site` to importers under the same name; null: there is none. */
export function exportKeyOf(site: SyntaxNode, old: string): ExportKey | null {
  const holder = site.parent;
  if (!holder) return null;
  if (holder.type === 'assignment_expression') {
    const left = holder.childForFieldName('left');
    const key = left?.type === 'member_expression' && isExports(left.childForFieldName('object')) ? left.childForFieldName('property') : null;
    return key?.text === old && holder.childForFieldName('right')?.id === site.id ? key : null;
  }
  const shorthand = site.type === 'shorthand_property_identifier';
  const object = shorthand ? holder : holder.type === 'pair' && holder.childForFieldName('value')?.id === site.id ? holder.parent : null;
  if (object?.type !== 'object' || object.parent?.type !== 'assignment_expression' || !isExports(object.parent.childForFieldName('left'))) return null;
  if (shorthand) return 'shorthand';
  const key = holder.childForFieldName('key');
  return key?.text === old ? key : null;
}

/** Every position (`line:column`) where the reader says `name` is written for a top-level or imported name. */
function positionsOf(handler: LanguageHandler, text: ParsedText, name: string): Set<string> {
  const out = new Set<string>();
  const add = (p: { line: number; column: number }): unknown => out.add(`${p.line}:${p.column}`);
  const calls = handler.calls!(text.tree, text.outline);
  for (const r of calls.nameRefs ?? []) {
    if (r.name === name) add(r);
    if (r.member?.name === name) add(r.member);
  }
  for (const b of calls.bindings) if (b.imported === name && b.at) add(b.at);
  for (const n of handler.submodules?.names(text.tree) ?? []) if (n.name === name && n.at) add(n.at);
  return out;
}

/** The names the file has at its top level: declared, or bound by an import. */
function topLevelNames(handler: LanguageHandler, text: ParsedText): Set<string> {
  const declared = [...text.outline.elements.filter((e) => e.kind !== 'test'), ...(text.outline.values ?? [])].map((e) => plain(e.name));
  const bound = handler.calls!(text.tree, text.outline).bindings.filter((b) => b.spec !== '<builtin>').map((b) => b.local);
  const inner = (handler.submodules?.names(text.tree) ?? []).map((n) => n.bind ?? n.name);
  return new Set([...declared, ...bound, ...inner]);
}

/**
 * b1300: the places of one touched file where the rename would change what a name means, [] when it is safe: the file has
 * its own `newName`; a local of that name hides a renamed place; or a place that already reads `newName` (a global)
 * would now read the renamed one. `sites` are the renamed places, `edits` every edit of the file. It asks the language
 * reader about the text before and after, so it follows the same scope rules as `refs`.
 */
export function rebindings(handler: LanguageHandler, before: ParsedText, after: ParsedText, sites: { line: number; column: number }[], edits: RenameEdit[], old: string, newName: string): string[] {
  const names = topLevelNames(handler, before);
  if (names.has(old) && names.has(newName)) return [`${newName} is already declared or imported in ${before.outline.file}`];
  const moved = (line: number, column: number): string => {
    const shift = edits.filter((e) => e.line === line && e.column < column).reduce((sum, e) => sum + e.text.length - e.old.length, 0);
    const here = edits.find((e) => e.line === line && e.column === column);
    return `${line}:${column + shift + (here ? here.text.length - newName.length : 0)}`;
  };
  const renamed = new Set(sites.map((s) => moved(s.line, s.column)));
  const known = new Set([...positionsOf(handler, before, newName)].map((p) => { const [l, c] = p.split(':').map(Number); return moved(l, c); }));
  const now = positionsOf(handler, after, newName);
  const lines = (ps: string[]): string => [...new Set(ps.map((p) => `${before.outline.file}:${p.split(':')[0]}`))].join(', ');
  const hidden = [...renamed].filter((p) => !now.has(p));
  const caught = [...now].filter((p) => !renamed.has(p) && !known.has(p));
  return [
    ...(hidden.length > 0 ? [`${newName} means another name at ${lines(hidden)} (a local, a parameter or an import there)`] : []),
    ...(caught.length > 0 ? [`${newName} is already used at ${lines(caught)} for something else (a global or built-in name)`] : []),
  ];
}

/** Node types that are prose, not code: comments, strings (codeRename.ts reads them too, b1385). */
export const PROSE = /comment|string|template|text|heredoc/;

/**
 * b1300: the places in code that still hold the old name: a name the reader does not know for something else, or a string
 * that is exactly the name (`ns['X']`, `__all__ = ['X']`). Covers `import('./m').X`, `export * as ns`, `const { X } = ns`
 * and Python `from m import *`. Comments and longer strings stay in the general mentions note.
 */
export function codeMentionNotes(ctx: QueryContext, left: Mention[], old: string): string[] {
  const handlers = getHandlers(ctx.config.languages);
  const byFile = new Map<string, Mention[]>();
  for (const m of left) byFile.set(m.file, [...(byFile.get(m.file) ?? []), m]);
  const found: string[] = [];
  for (const [file, mentions] of byFile) {
    const handler = handlerFor(file, handlers);
    if (!handler) continue;
    const other = new Set((ctx.snapshot.calls?.find((c) => c.file === file)?.nameRefs ?? []).map((r) => `${r.line}:${r.column}`));
    const tree = handler.parse(fs.readFileSync(path.join(ctx.repoRoot, file), 'utf8'), file);
    for (const m of mentions) {
      if (other.has(`${m.line}:${m.column}`)) continue;
      const node = tree.rootNode.descendantForPosition({ row: m.line - 1, column: m.column - 1 });
      if (!node) continue;
      const quoted = node.type.includes('string') && node.text.replace(/^['"`]|['"`]$/g, '') === old;
      if (quoted || !PROSE.test(node.type)) found.push(at(m));
    }
    releaseTree(tree);
  }
  if (found.length === 0) return [];
  const where = [...new Set(found)];
  return [`check by hand: '${old}' is still in code at ${where.slice(0, 20).join(', ')}${where.length > 20 ? ` and ${where.length - 20} more` : ''}; not proven to be the renamed name (a local or another ${old}, ns['${old}'], import(), export * as, import *)`];
}

const stem = (file: string): string => {
  let s = path.posix.normalize(file).replace(/(\.d)?\.[cm]?[jt]sx?$/, '');
  while (/^(dist|build|lib|out|src|esm|cjs|types)\//.test(s)) s = s.slice(s.indexOf('/') + 1);
  return s;
};

/** Every path the fields of a package.json that name its entry files hold. */
function entryPaths(pkg: Record<string, unknown>): string[] {
  const texts = (v: unknown): string[] => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(texts) : []);
  return ['main', 'module', 'types', 'typings', 'exports'].flatMap((k) => texts(pkg[k]));
}

/**
 * b1300: the note for a name other projects can import: a file that offers it is an entry file of its package.json, an
 * index file at the top of the package (or its src/), or the __init__.py of a top Python package. Null: none is.
 */
export function publicNameNote(repoRoot: string, offeredBy: string[], newName: string): string | null {
  const exists = (rel: string): boolean => fs.existsSync(path.join(repoRoot, rel));
  const isEntry = (file: string): boolean => {
    const dir = path.posix.dirname(file);
    if (path.posix.basename(file) === '__init__.py') return !exists(path.posix.join(dir, '..', '__init__.py'));
    for (let d = dir; ; d = path.posix.dirname(d)) {
      const manifest = path.posix.join(d, 'package.json');
      if (exists(manifest)) {
        const inside = stem(path.posix.relative(d, file));
        let entries: string[] = [];
        try {
          entries = entryPaths(JSON.parse(fs.readFileSync(path.join(repoRoot, manifest), 'utf8')) as Record<string, unknown>);
        } catch (e) {
          if (!(e instanceof SyntaxError)) throw e;   // a broken package.json names no entry file
        }
        return inside === 'index' || entries.some((p) => stem(p) === inside);
      }
      if (d === '.' || d === '/') return stem(file) === 'index';
    }
  };
  const entries = offeredBy.filter(isEntry);
  return entries.length === 0 ? null
    : `${entries.join(', ')} can offer this name to other projects: code outside this repo that imports it must change to ${newName} too`;
}
