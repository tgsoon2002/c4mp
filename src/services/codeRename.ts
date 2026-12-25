/**
 * Phase 32 (ED-4, b1004): the code rename service behind `c4mp edit rename`. `planCodeRename` is the dry run: every
 * refusal in the order of b998 4.1, the new text of every touched code file (definition, proven call sites, imports,
 * value uses; a test case: its title), the plan edit (links, test cases, the c-item: codeRenamePlanEdit) and the
 * report. `commitCodeRename` writes code and plan all or nothing through commitCodeAndPlan; `runCodeRename` does both.
 * The sites come from the call graph only (renameSitesOf): nothing the graph cannot prove is edited without
 * `--all-matches`; the rest is a note (D5 other definitions, D6 other mentions). b1383: a top-level function follows
 * its re-exports through the name references; a re-export it cannot follow (`export * as ns`, a module the scan did not
 * resolve) refuses the rename (D1). b1300: top-level values, classes and types take their sites from the name
 * references instead (renameNames.ts), also through re-exports.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Tree, SyntaxNode } from '../syntax';
import { EditError } from '../edit/errors';
import { parseErrorCount } from '../edit/parseCheck';
import { elementsNamed, releaseTree } from '../languages/treesitter';
import { applyRenames, definitionNameNodes, prototypeNameNodes, testTitleNode } from '../edit/rename';
import type { RenameEdit } from '../edit/rename';
import { elementSpan } from '../edit/span';
import { unifiedDiff } from '../c4/textDiff';
import { getHandlers, handlerFor } from '../languages';
import { localId, TEST_NAME_SEP } from '../names';
import { contentHash } from '../parseCache';
import { resolveCallTarget } from '../query/calls';
import { loadQueryContext } from '../query/context';
import type { QueryContext } from '../query/context';
import { QueryError } from '../query/errors';
import { nameTargets } from '../query/nameSites';
import { renameSitesOf } from '../query/renameSites';
import type { RenameSitesResult } from '../query/renameSites';
import { escapeRegex, splitLines } from '../util/text';
import type { FileChange } from '../util/fsCommit';
import type { C4pmConfig, CodeElement, ElementKind, IdentifierRule, LanguageHandler, RenameKind, RenameSite } from '../types';
import {
  asTestName, commitCodeAndPlan, editErrorOf, editErrorReport, readFileOutline, readTarget, uncommittedNotes, withPlanReport,
} from './codeEdit';
import type { FileRead, ParsedTarget, PlanCommit, PlanWriter } from './codeEdit';
import { cItemsOfRename, codeRenamePlanEdit } from './planCodeRename';
import type { CodeRenameReq } from './planCodeRename';
import { loadPlanState, runWrite } from './planState';
import type { WriteReport } from './planState';
import { writeSpecOf } from './planOps';
import { codeMentionNotes, exportKeyOf, nameRenameEdits, PROSE, publicNameNote, rebindings } from './renameNames';

const COMMAND = 'edit rename';

/** What `edit rename` asks: `target` as `edit` takes it, `newName` the NEW LAST SEGMENT only, `allMatches` also edits the unproven same-name calls (D7). */
export interface RenameRequest { target: string; newName: string; allMatches?: boolean }

/** The dry run: the files to write (`changes`, with the parse check `verify`), the plan part and the report. */
export interface RenamePlan {
  changes: FileChange[];
  verify: (file: string, text: string) => string | null;
  /** The plan edit and its state; null when nothing in the plan names the code (code only). */
  planCommit: Pick<PlanCommit, 'state' | 'edit'> | null;
  report: WriteReport;
}

/** The element a rename takes: its whole `name`, the last segment `old`, the separator of the segments (null: none) and the name nodes to rewrite (a test title when `viaTitle`). */
interface RenameTarget { element: CodeElement; name: string; old: string; sep: string | null; viaTitle: boolean; nodes: SyntaxNode[] }

/** One code file a rename touches, read at plan time. */
interface TouchedFile { read: FileRead; lines: string[]; edits: RenameEdit[] }

/**
 * D1 (b1383): one re-export statement of a file whose name is that of a home file (the target's, or one that offers it
 * on): `export { ..old.. } from` (`star` false), `export * from` ('all') or `export * as ns from` ('as'), on lines
 * `line`..`endLine`, with its module `spec` as written.
 */
interface ReexportText { file: string; line: number; endLine: number; spec: string; star: false | 'all' | 'as' }

/** D6 and D1: the word matches of the old name (with column) and the re-exports that may name it. */
interface TextMentions { mentions: { file: string; line: number; column: number }[]; reexports: ReexportText[] }

/** LP-3b: the rule of a language without `identifier` (TypeScript/JavaScript). */
const DEFAULT_IDENTIFIER: IdentifierRule = { rule: /^[A-Za-z_$][\w$]*$/, label: 'TypeScript/JavaScript' };
const invalid = (message: string): EditError => new EditError('invalid', message);
const RENAMABLE = new Set<ElementKind>(['function', 'method', 'test']);
/** b1300: the kinds renamed through the name references (nameSitesOf) instead of the call graph. */
const NAMED = new Set<ElementKind>(['class', 'type', 'value']);

/** Does the language name a test case by its definition (`Class.test_x`) rather than by describe titles (LP-3b)? */
const dottedTests = (handler: LanguageHandler): boolean => handler.testCaseNames === 'dotted';

/**
 * b998 4.1 step 1: same as old, a test title (one line, no ` › ` / ` > `, whitespace collapsed) or an identifier of
 * the language (its `identifier` rule and keywords, LP-3b).
 */
function checkNewName(handler: LanguageHandler, kind: ElementKind, old: string, newName: string): void {
  if (newName === old) throw invalid(`nothing to rename: ${newName} is the current name`);
  if (kind === 'test' && !dottedTests(handler)) {
    if (newName === '' || /[\r\n]/.test(newName) || newName.includes(TEST_NAME_SEP) || newName.includes(' > ') || newName !== newName.replace(/\s+/g, ' ').trim()) {
      throw invalid(`'${newName}' is not a test name the scan reads back: it must be one non-empty line, with no ' › ' or ' > ' and no repeated or edge spaces`);
    }
    return;
  }
  const { rule, label, keywords } = handler.identifier ?? DEFAULT_IDENTIFIER;
  if (!rule.test(newName) || keywords?.includes(newName)) throw invalid(`'${newName}' is not a valid ${label} name`);
}

/** Property reads and implicit calls are not call sites: a TS `get`/`set`, a Python `@property` / `.setter`. */
function isAccessor(def: SyntaxNode | null): boolean {
  if (!def) return false;
  if (def.children.some((c) => c.type === 'get' || c.type === 'set')) return true;
  const decorators = def.parent?.type === 'decorated_definition' ? def.parent.namedChildren.filter((c) => c.type === 'decorator') : [];
  return decorators.some((d) => /^@\s*(property|[\w.]+\.(setter|getter|deleter)|(functools\.)?cached_property)\b/.test(d.text));
}

/** The line of a top-level TypeScript interface, type, enum or namespace `name`: the outline lists one element per name, so next to a function it is not there. */
function typeDeclarationLine(tree: Tree, name: string): number | null {
  const types = ['interface_declaration', 'type_alias_declaration', 'enum_declaration', 'internal_module'];
  const found = tree.rootNode.descendantsOfType(types).find((n) => n.childForFieldName('name')?.text === name
    && (n.parent?.type === 'program' || n.parent?.parent?.type === 'program'));
  return found ? found.startPosition.row + 1 : null;
}

/** b1300: the target when the element is a top-level value, class or type (null: a function, method or test case); refused inside another element, as a special name, and when the file has a function of the same name. */
function resolveNameTarget(t: ParsedTarget, element: CodeElement): RenameTarget | null {
  if (element.kind === 'test') return null;
  const name = element.name.replace(/#\d+$/, '');
  const same = [...t.outline.elements, ...(t.outline.values ?? [])].filter((e) => e.kind !== 'test' && e.name.replace(/#\d+$/, '') === name);
  const fn = same.find((e) => RENAMABLE.has(e.kind));
  const named = same.find((e) => NAMED.has(e.kind));
  const other = named?.startLine ?? (fn && !name.includes('.') ? typeDeclarationLine(t.tree, name) : null);
  if (fn && other !== null) throw invalid(`${name} is a function and a ${named?.kind ?? 'type'} in ${t.rel} (lines ${fn.startLine} and ${other}): one rename cannot tell their uses apart, rename it by hand`);
  if (!named) return null;
  if (name.includes('.')) throw invalid(`${name} is a ${element.kind} inside another one; rename takes top-level values, classes and types only, rename it by hand`);
  if (t.handler.identifier?.implicit?.test(name) === true) throw invalid(`${name} is a special name read by the language itself, rename it by hand`);
  return { element, name, old: name, sep: '.', viaTitle: false, nodes: [] };
}

/** b998 4.1 steps 1-6: the element a rename takes (see RenameTarget) or the refusal, in that order. */
function resolveRenameTarget(t: ParsedTarget, newName: string): RenameTarget {
  let element: CodeElement | undefined;
  let failure: EditError | undefined;
  try {
    element = elementSpan(t.outline, t.lines, t.name).element;
  } catch (e) {
    if (!(e instanceof EditError)) throw e;
    failure = e;
  }
  const name = element?.name ?? t.name;
  const isTest = element?.kind === 'test';
  const dotted = dottedTests(t.handler);
  const sep = isTest ? (name.includes(TEST_NAME_SEP) ? TEST_NAME_SEP : dotted ? '.' : null) : '.';
  const old = sep === null ? name : sep === '.' ? localId(name) : (name.split(sep).pop() as string);
  if (element && RENAMABLE.has(element.kind)) checkNewName(t.handler, element.kind, old, newName);
  const describe = !element && (t.outline.testBlocks ?? []).some((b) => b.kind === 'describe' && b.name === asTestName(t.name));
  if (failure && !describe) {
    const dot = t.name.lastIndexOf('.');
    const holder = dot > 0 && failure.code === 'not-found' ? elementsNamed(t.outline, t.name.slice(0, dot))[0] : undefined;
    if (!holder) throw failure;
    throw new EditError('not-found', `${failure.message}; ${holder.name} is there, but class fields, enum members and local variables cannot be renamed by this command: rename them by hand`);
  }
  if (t.handler.calls === undefined) {
    throw invalid(`rename needs call sites; the ${t.handler.id} language reads none yet`);
  }
  const takes = (what: string): EditError => invalid(`rename takes a function, method, test case, top-level value, class or type (${name} is ${what})`);
  if (!element) throw takes('a describe block');
  const named = resolveNameTarget(t, element);
  if (named) {
    checkNewName(t.handler, element.kind, named.old, newName);
    return named;
  }
  if (!RENAMABLE.has(element.kind)) throw takes(`a ${element.kind}`);
  const elements = t.outline.elements;
  const suffix = isTest ? (n: string) => `${n} (2)` : (n: string) => `${n}#2`;
  const counted = isTest ? / \(\d+\)$/ : /#\d+$/;
  if (counted.test(name) && elements.some((e) => e.name === name.replace(counted, ''))) {
    throw invalid(`${name} is a repeated name; rename needs a unique name`);
  }
  if (elements.some((e) => e.name === suffix(name))) {
    throw invalid(`${name} is a repeated name (${suffix(name)} exists); rename needs a unique name`);
  }
  const nested = !elements.some((e) => e.name === name) ? t.outline.nested?.find((n) => n.name === name) : undefined;
  if (nested) throw invalid(`${name} is declared inside ${nested.outer}; its calls are not traced, rename it by hand`);
  const viaTitle = isTest && !dotted;
  const title = viaTitle ? testTitleNode(t.tree, element) : null;
  const nodes = viaTitle ? (title ? [title] : []) : definitionNameNodes(t.tree, element, name);
  if (nodes.length === 0) throw invalid(`cannot find the ${viaTitle ? 'title (a string literal)' : 'name'} of ${name} in ${t.rel}`);
  if (!viaTitle && (old === 'constructor' || t.handler.identifier?.implicit?.test(old) === true || isAccessor(nodes[nodes.length - 1].parent))) {
    throw invalid(`${name} is a constructor, accessor or special method: property reads and implicit calls are not call sites, rename it by hand`);
  }
  return { element, name, old, sep, viaTitle, nodes };
}

/** The string literal of a renamed test title: the quote kept, quote and backslash escaped; a template with `${` is refused (b671 section 3). */
function titleLiteral(node: SyntaxNode, newName: string): string {
  if (node.startPosition.row !== node.endPosition.row) throw invalid('the test title spans several lines; rename it by hand');
  const quote = node.text[0];
  if (quote === '`' && (node.text.includes('${') || newName.includes('${'))) throw invalid("a template title with '${' cannot be renamed; rename it by hand");
  return `${quote}${newName.replace(/\\/g, '\\\\').split(quote).join(`\\${quote}`)}${quote}`;
}

const FUNCTION_NODES = new Set([
  'function_declaration', 'generator_function_declaration', 'function_expression', 'function', 'generator_function', 'arrow_function',
  'method_definition', 'function_definition', 'lambda',
]);
/** Node types whose `name` field declares a name in the scope around them. */
const NAME_DECLARERS = new Set(['function_declaration', 'generator_function_declaration', 'class_declaration', 'function_definition', 'class_definition']);
/** Node types whose first named child, an identifier, is a parameter or an import name. */
const FIRST_CHILD_DECLARERS = new Set([
  'required_parameter', 'optional_parameter', 'formal_parameters', 'parameters', 'default_parameter', 'typed_parameter', 'typed_default_parameter',
  'assignment_pattern', 'import_clause', 'namespace_import',
]);

/** Is the identifier `n` the declaration of its name (parameter, local, function, class, import)? */
function declares(n: SyntaxNode): boolean {
  const p = n.parent;
  if (!p) return false;
  if (n.type === 'shorthand_property_identifier_pattern') return true;
  if (p.type === 'variable_declarator') return p.childForFieldName('name')?.id === n.id;
  if (NAME_DECLARERS.has(p.type)) return p.childForFieldName('name')?.id === n.id;
  if (FIRST_CHILD_DECLARERS.has(p.type)) return p.namedChild(0)?.id === n.id;
  if (p.type === 'import_specifier') return (p.childForFieldName('alias') ?? p.childForFieldName('name'))?.id === n.id;
  if (p.type === 'aliased_import') return p.childForFieldName('alias')?.id === n.id;
  if (p.type === 'assignment') return p.childForFieldName('left')?.id === n.id;
  const imported = p.type === 'dotted_name' ? p.parent : null;
  return imported?.type === 'import_from_statement' && imported.childForFieldName('module_name')?.id !== p.id;
}

/** `(line, column)` 0-based is inside `node`. */
const holds = (node: SyntaxNode, row: number, column: number): boolean => {
  const { startPosition: a, endPosition: b } = node;
  return (row > a.row || (row === a.row && column >= a.column)) && (row < b.row || (row === b.row && column <= b.column));
};

/**
 * b998 4.1 step 7: the lines of the declarations of `newName` (top level, parameter, local, import) whose scope holds
 * one of the renamed bare-name `sites` (1-based line and column): that site would then read the other binding.
 */
function shadowCollisions(tree: Tree, newName: string, sites: { line: number; column: number }[]): number[] {
  const lines = new Set<number>();
  for (const n of tree.rootNode.descendantsOfType(['identifier', 'shorthand_property_identifier_pattern'])) {
    if (n.text !== newName || !declares(n)) continue;
    let scope: SyntaxNode | null = NAME_DECLARERS.has(n.parent?.type ?? '') ? n.parent?.parent ?? null : n.parent;
    while (scope && !FUNCTION_NODES.has(scope.type) && scope.parent) scope = scope.parent;
    const around = scope ?? tree.rootNode;
    if (sites.some((s) => holds(around, s.line - 1, s.column - 1))) lines.add(n.startPosition.row + 1);
  }
  return [...lines].sort((a, b) => a - b);
}

/** D6 and D1: one text pass over the scanned files of the handler's language (see TextMentions). */
function textMentions(ctx: QueryContext, handler: LanguageHandler, old: string, homes: string[]): TextMentions {
  const out: TextMentions = { mentions: [], reexports: [] };
  const word = new RegExp(`(?<![\\w$])${escapeRegex(old)}(?![\\w$])`, 'g');
  const named = new RegExp(`(?<![\\w$])${escapeRegex(old)}(?![\\w$])`);
  const stemOf = (p: string): string => path.posix.basename(p).replace(/\.[^.]+$/, '');
  const stems = new Set(homes.map(stemOf));
  const handlers = getHandlers(ctx.config.languages);
  for (const f of ctx.snapshot.files) {
    if (handlerFor(f.file, handlers) !== handler) continue;
    let text: string;
    try {
      text = fs.readFileSync(path.join(ctx.repoRoot, f.file), 'utf8');
    } catch {
      continue;
    }
    const lineOf = (index: number): number => text.slice(0, index).split('\n').length;
    const reexport = (m: RegExpMatchArray, spec: string, star: ReexportText['star']): void => {
      if (stems.has(stemOf(spec))) out.reexports.push({ file: f.file, line: lineOf(m.index ?? 0), endLine: lineOf((m.index ?? 0) + m[0].length), spec, star });
    };
    splitLines(text, { keepEol: false }).forEach((l, i) => {
      for (const m of l.matchAll(word)) out.mentions.push({ file: f.file, line: i + 1, column: (m.index ?? 0) + 1 });
    });
    for (const m of text.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) if (named.test(m[1])) reexport(m, m[2], false);
    for (const m of text.matchAll(/export\s+\*(\s+as\s+[\w$]+)?\s+from\s*['"]([^'"]+)['"]/g)) reexport(m, m[2], m[1] ? 'as' : 'all');
  }
  return out;
}

/**
 * b1383: the re-exports of a function's name that its traced sites do not cover, as `file:line`. Covered: `export { f }
 * from` that holds a proven export site, and `export * from` in a file that offers the name on (`offeredBy`). Never
 * covered: `export * as ns from` (`ns.f` behind it is not traced) and a module the scan did not find in the repo
 * (unresolved, or read as a package: a path alias it does not know). A repo file that is none of the offering files is
 * another module of the same file name: left out.
 */
function unprovenReexports(ctx: QueryContext, rel: string, reexports: ReexportText[], result: RenameSitesResult): string[] {
  const offering = new Set([rel, ...result.offeredBy]);
  const records = new Map((ctx.snapshot.imports ?? []).map((i) => [i.file, i.imports]));
  return reexports.filter((r) => {
    const rec = records.get(r.file)?.find((i) => i.spec === r.spec && i.kind === 'export-from');
    if (rec?.status === 'internal' && rec.target !== undefined && !offering.has(rec.target)) return false;
    if (r.star === 'as') return true;
    if (r.star === 'all') return !offering.has(r.file);
    return !result.proven.some((s) => s.file === r.file && s.kind === 'export' && s.line >= r.line && s.line <= r.endLine);
  }).map((r) => `${r.file}:${r.line}`);
}

/** D6: one note: how many word matches the rename neither edits nor lists (`skip` holds `file:line:column`), and the first 10 `file:line`. */
function mentionNotes(mentions: TextMentions['mentions'], skip: Set<string>, old: string): string[] {
  const left = mentions.filter((m) => !skip.has(`${m.file}:${m.line}:${m.column}`));
  if (left.length === 0) return [];
  const where = [...new Set(left.map((m) => `${m.file}:${m.line}`))].slice(0, 10);
  return [`${left.length} other mention${left.length === 1 ? '' : 's'} of '${old}' not renamed (comments, strings, property reads, calls the graph cannot see); first ${where.length}: ${where.join(', ')}`];
}

/**
 * The edits of the traced sites (b997 2, b671 3): one per site whose text still reads `old` (an aliased call `al()`
 * keeps its alias: its text is not the old name), a shorthand `{ old }` becomes `old: newName` (the key stays, except in
 * a CommonJS export, exportKeyOf: importers read it). `definedIn`: the file of a function; null for a value, class or
 * type (b1300). Returns the sites kept, as the query listed them.
 */
function siteEdits(readOf: (file: string) => TouchedFile, result: Pick<RenameSitesResult, 'proven' | 'unproven' | 'sites'>, old: string, newName: string, definedIn: string | null): RenameSite[] {
  const listed = [...result.proven, ...result.unproven];
  const kept: RenameSite[] = [];
  for (const s of result.sites) {
    const tf = readOf(s.file);
    // a name site always holds the old name: another text there is refused by applyRenames, not left out
    if (definedIn !== null && (tf.lines[s.line - 1] ?? '').slice(s.column - 1, s.column - 1 + old.length) !== old) continue;
    const node = tf.read.tree.rootNode.descendantForPosition({ row: s.line - 1, column: s.column - 1 });
    const shorthand = definedIn === null ? s.text === 'shorthand' : node?.type === 'shorthand_property_identifier' && node.text === old;
    // the importers of a function are known for its own file only: the key another file exports it under stays
    const key = node && (definedIn === null || definedIn === s.file) ? exportKeyOf(node, old) : null;
    tf.edits.push({ line: s.line, column: s.column, old, text: shorthand && key !== 'shorthand' ? `${old}: ${newName}` : newName });
    if (key !== null && key !== 'shorthand') tf.edits.push({ line: key.startPosition.row + 1, column: key.startPosition.column + 1, old, text: newName });
    const site = listed.find((l) => l.file === s.file && l.line === s.line && l.column === s.column);
    if (site) kept.push(site);
  }
  return kept;
}

/**
 * b1381: C declares a function apart from its definition. Rename the prototypes in the files that see this definition: the
 * include closure of its file and of every file with a proven call. Another function of the name, declared by its own
 * header, is outside it. No effect for a language without declarator names. Returns the sites.
 */
/**
 * b1381: C declares a function apart from its definition. Rename the prototypes in the files that see this definition: the
 * include closure of its file and of every file with a proven call. Another function of the name, declared by its own
 * header, is outside it. No effect for a language without declarator names. Returns the sites; a site already edited is
 * skipped, so a second call with more callers adds only the new ones (b1385).
 */
function prototypeEdits(
  ctx: QueryContext, readOf: (file: string) => TouchedFile, touched: Map<string, TouchedFile>, defName: SyntaxNode,
  defRel: string, callers: string[], mentions: TextMentions['mentions'], newName: string,
): RenameSite[] {
  const linked = new Set([defRel, ...callers]);
  for (const file of linked) for (const e of ctx.snapshot.fileEdges) if (e.from === file) linked.add(e.to);   // a Set also visits what is added
  linked.delete(defRel);   // definitionNameNodes has its own
  const mentioned = new Set(mentions.map((m) => m.file));
  const sites: RenameSite[] = [];
  for (const file of [...linked].filter((f) => mentioned.has(f)).sort()) {
    const known = touched.has(file);
    const tf = readOf(file);
    for (const n of prototypeNameNodes(tf.read.tree, defName)) {
      const at = { line: n.startPosition.row + 1, column: n.startPosition.column + 1 };
      if (tf.edits.some((e) => e.line === at.line && e.column === at.column)) continue;
      tf.edits.push({ ...at, old: n.text, text: newName });
      sites.push({ file, ...at, kind: 'definition' });
    }
    if (!known && tf.edits.length === 0) touched.delete(file);
  }
  return sites;
}

/** b1385: the files that see one of `homes`: the homes and every file that includes (imports) one of them, transitively. */
function seeingFiles(ctx: QueryContext, homes: string[]): Set<string> {
  const seen = new Set(homes);
  for (const file of seen) for (const e of ctx.snapshot.fileEdges) if (e.to === file) seen.add(e.from);   // a Set also visits what is added
  return seen;
}

/** b1385: the same node (tree-sitter hands out a new object per lookup). */
const sameNode = (a: SyntaxNode | null, b: SyntaxNode): boolean => a !== null && a.startIndex === b.startIndex && a.endIndex === b.endIndex && a.type === b.type;

/** b1385: names that are never the function's value: a field, a property, a label, a type. */
const NOT_A_VALUE = /^(field|property|statement|type)_identifier$/;

/** b1385: the languages whose scopes mentionRole reads (C: parameters, locals, file scope, macros); the others refuse. */
const VALUE_SCOPES = new Set(['c']);

/**
 * b1385: what one mention of `old` (1-based line and column) is in a C tree. `use`: an identifier in an expression (the
 * function as a value, `run(on)`, `&on`), with its function (or the file root). `declares`: a parameter, local, file-scope
 * declaration or enumerator of the name, with the scope it shadows in: its function, or the root. `ignored`: a comment,
 * a string, a field, a label, a type, a parameter of a prototype. `other`: a macro (`#define on`, `#ifdef on`, a macro
 * body) or anything else this reader cannot place.
 */
function mentionRole(tree: Tree, line: number, column: number, old: string): { role: 'use' | 'declares'; scope: SyntaxNode } | { role: 'ignored' | 'other' } {
  const n = tree.rootNode.descendantForPosition({ row: line - 1, column: column - 1 });
  if (!n) return { role: 'other' };
  if (PROSE.test(n.type) || NOT_A_VALUE.test(n.type)) return { role: 'ignored' };
  const p = n.parent;
  if (n.type !== 'identifier' || n.text !== old || !p || p.type.startsWith('preproc_')) return { role: 'other' };
  for (let a: SyntaxNode | null = p; a; a = a.parent) {
    if ((a.type === 'preproc_if' || a.type === 'preproc_elif') && a.childForFieldName('condition')?.startIndex === n.startIndex) return { role: 'other' };
  }
  const declares = p.type === 'parenthesized_declarator' || sameNode(p.childForFieldName('declarator'), n)
    || (p.type === 'enumerator' && sameNode(p.childForFieldName('name'), n));
  let inParams = false;
  for (let a: SyntaxNode | null = p; a; a = a.parent) {
    if (a.type === 'function_definition') return { role: declares ? 'declares' : 'use', scope: a };
    if (a.type === 'parameter_list') inParams = true;
    else if (declares && inParams && /^(declaration|field_declaration|type_definition|type_descriptor)$/.test(a.type)) return { role: 'ignored' };
  }
  return { role: declares ? 'declares' : 'use', scope: tree.rootNode };
}

/**
 * b1385: a function used as a value (`run(on)`, `callbacks[i] = on`, `&on`) has no call site, so the call graph misses it.
 * In a language without name references (FileCalls.nameRefs), a mention of the name in code in a file that sees the
 * definition (seeingFiles of its file and its renamed prototypes) is such a use. Rule `prove` (C): rename each use that
 * no parameter, local or file-scope declaration of the name shadows in its function; the prototypes the newly found files
 * see follow (prototypeEdits). Rule `refuse` (a language whose scopes are not read here), a shadowed use, or a macro:
 * refuse with the list of sites, nothing written, since renaming the rest leaves code that no longer compiles. Returns the
 * prototype and use sites.
 */
function valueUseEdits(
  ctx: QueryContext, readOf: (file: string) => TouchedFile, touched: Map<string, TouchedFile>, defName: SyntaxNode,
  defRel: string, callers: string[], mentions: TextMentions['mentions'], unproven: RenameSite[], old: string, newName: string,
  rule: 'prove' | 'refuse', language: string,
): RenameSite[] {
  const key = (s: { file: string; line: number; column: number }): string => `${s.file}:${s.line}:${s.column}`;
  const done = (): Set<string> => new Set([...touched].flatMap(([file, tf]) => tf.edits.map((e) => key({ file, ...e }))).concat(unproven.map(key)));
  const sites: RenameSite[] = [];
  const from = new Set(callers);
  let seen: Set<string>;
  let left: TextMentions['mentions'];
  for (;;) {   // more files that see it: the prototypes they include follow; ends, since `from` only grows
    sites.push(...prototypeEdits(ctx, readOf, touched, defName, defRel, [...from], mentions, newName));
    seen = seeingFiles(ctx, [defRel, ...sites.map((s) => s.file)]);
    for (const f of callers) seen.add(f);
    const skip = done();
    left = mentions.filter((m) => seen.has(m.file) && !skip.has(key(m)));
    const more = left.filter((m) => !from.has(m.file));
    if (more.length === 0) break;
    for (const m of more) from.add(m.file);
  }
  const blocked: string[] = [];
  const uses: { file: string; line: number; column: number }[] = [];
  for (const file of [...new Set(left.map((m) => m.file))].sort()) {
    const known = touched.has(file);
    const tf = readOf(file);
    const roles = left.filter((m) => m.file === file).map((m) => ({ m, r: mentionRole(tf.read.tree, m.line, m.column, old) }));
    const shadows = roles.flatMap(({ r }) => (r.role === 'declares' ? [r.scope] : []));
    for (const { m, r } of roles) {
      if (r.role === 'ignored' || r.role === 'declares') continue;
      const ok = rule === 'prove' && r.role === 'use' && !shadows.some((s) => s.parent === null || sameNode(s, r.scope));
      if (ok) uses.push(m);
      else blocked.push(key(m));
    }
    if (!known && tf.edits.length === 0 && !uses.some((u) => u.file === file)) touched.delete(file);
  }
  if (blocked.length > 0) {
    const list = `${blocked.slice(0, 20).join(', ')}${blocked.length > 20 ? ` and ${blocked.length - 20} more` : ''}`;
    throw invalid(rule === 'prove'
      ? `${old} is used without a call at ${list}, where a parameter, local or macro of the name may hide it; nothing written, rename it by hand first`
      : `${old} is used without a call at ${list}, and rename does not follow a function passed as a value in ${language} yet; nothing written, rename it by hand first`);
  }
  for (const u of uses) {
    readOf(u.file).edits.push({ line: u.line, column: u.column, old, text: newName });
    sites.push({ ...u, kind: 'use' });
  }
  return sites;
}

/** ED-4 6a, the dry run (b998 4.1 order). Nothing is written. Refusals throw EditError; a refused plan part is a report with `ok: false`. */
export function planCodeRename(repoRoot: string, cli: Partial<C4pmConfig>, req: RenameRequest): RenamePlan {
  const t = readTarget(repoRoot, cli, req.target);
  const { element, name, old, sep, viaTitle, nodes } = resolveRenameTarget(t, req.newName);
  const rel = t.rel;
  const newFull = name.slice(0, name.length - old.length) + req.newName;
  const traced = element.kind !== 'test';
  const topLevel = !name.includes('.');
  const ctx = traced ? loadQueryContext(repoRoot, { cli }) : null;

  const touched = new Map<string, TouchedFile>();
  const readOf = (file: string): TouchedFile => {
    const known = touched.get(file);
    if (known) return known;
    const read = file === rel ? t : readFileOutline(repoRoot, cli, file);
    const hash = ctx?.snapshot.files.find((f) => f.file === file)?.hash;
    if (hash !== undefined && contentHash(read.code) !== hash) throw new EditError('changed', `${file} changed since it was read, nothing written`);
    const tf: TouchedFile = { read, lines: splitLines(read.code, { keepEol: false }), edits: [] };
    touched.set(file, tf);
    return tf;
  };
  const home = readOf(rel);
  for (const n of nodes) {
    home.edits.push({ line: n.startPosition.row + 1, column: n.startPosition.column + 1, old: n.text, text: viaTitle ? titleLiteral(n, req.newName) : req.newName });
  }
  const renamed: RenameSite[] = nodes.map((n) => ({ file: rel, line: n.startPosition.row + 1, column: n.startPosition.column + 1, kind: (viaTitle ? 'title' : 'definition') as RenameKind }));
  let unproven: RenameSite[] = [];
  const notes: string[] = [];
  let mentions: TextMentions | null = null;
  const named = ctx !== null && NAMED.has(element.kind);
  let offeredBy: string[] = [];
  if (named) {
    if (!ctx.snapshot.calls?.find((c) => c.file === rel)?.nameRefs) throw invalid(`rename of a ${element.kind} is not supported for ${t.handler.id} yet (TypeScript/JavaScript and Python only)`);
    const found = nameRenameEdits(ctx, nameTargets(ctx, `${rel}#${name}`)[0], req.newName, req.allMatches === true);
    renamed.push(...siteEdits(readOf, found, old, req.newName, null));
    ({ unproven, offeredBy } = found);
    mentions = textMentions(ctx, t.handler, old, [rel]);
    if (found.kept.length > 0) notes.push(`${found.kept.length} place${found.kept.length === 1 ? ' keeps its' : 's keep their'} own text (an alias or a default import of ${old}): ${found.kept.slice(0, 10).join(', ')}`);
  } else if (ctx) {
    let target;
    try {
      target = resolveCallTarget(ctx, `${rel}#${name}`);
    } catch (e) {
      if (e instanceof QueryError) throw editErrorOf(e);
      throw e;
    }
    // b1300: `typeof fn` in a type; b1383: re-exports and the importers behind them, from the name references
    const result = renameSitesOf(ctx, target, { allMatches: req.allMatches === true });
    mentions = textMentions(ctx, t.handler, old, [rel, ...result.offeredBy]);
    const open = topLevel ? unprovenReexports(ctx, rel, mentions.reexports, result) : [];
    if (open.length > 0) {
      throw invalid(`${old} is re-exported (${open.join(', ')}) where the rename cannot follow every use (export * as, a module the scan did not resolve); nothing written, rename it by hand first`);
    }
    renamed.push(...siteEdits(readOf, result, old, req.newName, rel));
    // b1385: a language without name references cannot prove a function passed as a value: valueUseEdits proves or refuses
    const callerFiles = result.proven.map((s) => s.file);
    const calls = ctx.snapshot.calls?.find((c) => c.file === rel);
    renamed.push(...(topLevel && calls && !calls.nameRefs
      ? valueUseEdits(ctx, readOf, touched, nodes[nodes.length - 1], rel, callerFiles, mentions.mentions, result.unproven, old, req.newName, VALUE_SCOPES.has(t.handler.id) ? 'prove' : 'refuse', t.handler.id)
      : prototypeEdits(ctx, readOf, touched, nodes[nodes.length - 1], rel, callerFiles, mentions.mentions, req.newName)));
    unproven = result.unproven;
  }

  // step 7: the new name is taken
  const clash = t.outline.elements.find((e) => e.name === newFull);
  if (clash) throw invalid(`${req.newName} is already ${clash.kind === 'test' ? 'a test case' : `a ${clash.kind}`} (${rel}:${clash.startLine})`);
  if (traced && topLevel && !named) {   // a value, class or type: `rebindings` below
    for (const [file, tf] of touched) {
      const bare = tf.edits.filter((e) => tf.lines[e.line - 1]?.[e.column - 2] !== '.');
      const lines = shadowCollisions(tf.read.tree, req.newName, bare);
      if (lines.length > 0) throw invalid(`${req.newName} is already declared (${lines.map((l) => `${file}:${l}`).join(', ')})`);
    }
  }

  // new texts, D6 parse check
  const changes: FileChange[] = [];
  const diffs: { file: string; diff: string }[] = [];
  const parsed = new Map<string, { handler: LanguageHandler; rel: string; errors: number }>();
  for (const [file, tf] of [...touched].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const after = applyRenames(tf.read.code, tf.edits);
    const errors = parseErrorCount(tf.read.tree);
    const afterTree = tf.read.handler.parse(after, file);
    const added = parseErrorCount(afterTree) - errors;
    const problems = named && added <= 0
      ? rebindings(tf.read.handler, tf.read, { code: after, tree: afterTree, outline: tf.read.handler.outline(afterTree, file, after) }, renamed.filter((s) => s.file === file), tf.edits, old, req.newName)
      : [];
    releaseTree(afterTree);
    if (problems.length > 0) throw invalid(`${problems.join('; ')}; nothing written`);
    if (added > 0) throw new EditError('parse-worse', `the rename adds ${added} parse error${added === 1 ? '' : 's'} to ${file}, nothing written`);
    changes.push({ path: tf.read.absFile, before: tf.read.code, after });
    diffs.push({ file, diff: unifiedDiff(file, tf.read.code, after) });
    parsed.set(tf.read.absFile, { handler: tf.read.handler, rel: file, errors });
  }
  // b800: the last use of the read trees (the target's is among them); a refusal above leaves them to the GC.
  for (const tf of touched.values()) releaseTree(tf.read.tree);
  const verify = (file: string, text: string): string | null => {
    const p = parsed.get(file);
    if (!p) return null;
    const tree = p.handler.parse(text, p.rel);
    const worse = parseErrorCount(tree) > p.errors;
    releaseTree(tree);
    return worse ? `parse-worse: the rename adds parse errors to ${p.rel}` : null;
  };

  // notes: uncommitted files, D5 other definitions, D6 other mentions
  notes.push(...uncommittedNotes(repoRoot, [...touched.keys()]));
  if (ctx && mentions) {
    const handlers = getHandlers(ctx.config.languages);
    const others = ctx.snapshot.files
      .filter((f) => handlerFor(f.file, handlers) === t.handler)
      .flatMap((f) => f.elements.filter((e) => RENAMABLE.has(e.kind) && e.kind !== 'test' && localId(e.name) === old && !(f.file === rel && e.name === name)).map((e) => `${f.file}:${e.startLine} (${e.name})`));
    if (others.length > 0) notes.push(`${others.length} other definition${others.length === 1 ? '' : 's'} named '${old}' (overrides or same-named functions) not renamed: ${others.slice(0, 10).join(', ')}`);
    const edited = [...touched].flatMap(([file, tf]) => tf.edits.map((e) => ({ file, line: e.line, column: e.column })));
    const skip = new Set([...renamed, ...unproven, ...edited].map((s) => `${s.file}:${s.line}:${s.column}`));
    notes.push(...mentionNotes(mentions.mentions, skip, old));
    if (named) {
      notes.push(...codeMentionNotes(ctx, mentions.mentions.filter((m) => !skip.has(`${m.file}:${m.line}:${m.column}`)), old));
      const open = publicNameNote(repoRoot, offeredBy, req.newName);
      if (open) notes.push(open);
    }
  }

  let report: WriteReport = {
    ok: true, command: COMMAND, dryRun: true, written: false, target: null, files: diffs,
    findings: { new: [], fixed: [] }, notes, error: null, headline: `${COMMAND} ${req.target} -> ${req.newName}`,
    renamed, unproven,
  };

  // the plan: links, test cases, the c-item (Q5, D2, D3); null edit = code only
  const state = loadPlanState(repoRoot, cli);
  let planCommit: RenamePlan['planCommit'] = null;
  if (state) {
    const planReq: CodeRenameReq = { rel, from: name, to: newFull, kind: traced ? 'code' : 'test', cItems: true, ...(element.kind === 'class' && { members: true as const }) };
    const built = codeRenamePlanEdit(state, planReq);
    if (!built.ok) throw invalid(built.error.message);
    if (built.edit) {
      const matched = cItemsOfRename(state, planReq);
      if (matched.length > 1) {
        notes.push(`${matched.length} c-items link ${rel}#${name} and carry its name (${matched.map((m) => m.id).join(', ')}); only ${built.cItem?.from ?? 'none'} gets a new id, all get the new title and links`);
      }
      const dry = runWrite(writeSpecOf(COMMAND, { yes: false }, state, built.edit));
      const followed = `the plan follows: ${built.links} link${built.links === 1 ? '' : 's'}, ${built.cases} test case${built.cases === 1 ? '' : 's'}${built.cItem ? `, c-item ${built.cItem.from} -> ${built.cItem.to}` : ''}`;
      report = withPlanReport(report, dry, followed);
      planCommit = { state, edit: built.edit };
    }
  }
  return { changes, verify, planCommit, report };
}

/** ED-4 6b: the all-or-nothing write of a planned rename: code files and plan through commitCodeAndPlan (put back on a plan failure: rolled-back). */
export function commitCodeRename(plan: RenamePlan, writePlan: PlanWriter = runWrite): WriteReport {
  const planPart: PlanCommit | null = plan.planCommit ? { write: writePlan, ...plan.planCommit } : null;
  return commitCodeAndPlan(plan.changes, plan.verify, planPart, plan.report);
}

/** Plan the rename; with `yes` write it. An EditError becomes the error report (`edit rename`). */
export function runCodeRename(repoRoot: string, cli: Partial<C4pmConfig>, req: RenameRequest, opts: { yes?: boolean }): WriteReport {
  let plan: RenamePlan;
  try {
    plan = planCodeRename(repoRoot, cli, req);
  } catch (e) {
    if (e instanceof EditError) return editErrorReport(COMMAND, opts, e);
    throw e;
  }
  return opts.yes === true ? commitCodeRename(plan) : plan.report;
}
