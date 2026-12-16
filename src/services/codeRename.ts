/**
 * Phase 32 (ED-4, b1004): the code rename service behind `c4mp edit rename`. `planCodeRename` is the dry run: every
 * refusal in the order of b998 4.1, the new text of every touched code file (definition, proven call sites, imports,
 * value uses; a test case: its title), the plan edit (links, test cases, the c-item: codeRenamePlanEdit) and the
 * report. `commitCodeRename` writes code and plan all or nothing through commitCodeAndPlan; `runCodeRename` does both.
 * The sites come from the call graph only (renameSitesOf): nothing the graph cannot prove is edited without
 * `--all-matches`; the rest is a note (D5 other definitions, D6 other mentions, D1 re-exports are refused).
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Tree, SyntaxNode } from '../syntax';
import { EditError } from '../edit/errors';
import { parseErrorCount } from '../edit/parseCheck';
import { releaseTree } from '../languages/treesitter';
import { applyRenames, definitionNameNodes, testTitleNode } from '../edit/rename';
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

/** D6 and D1: the word matches of the old name, the re-exports of it and the `export *` of its file, as `file:line` (matches also with column). */
interface TextMentions { mentions: { file: string; line: number; column: number }[]; reexports: string[]; starExports: string[] }

/** LP-3b: the rule of a language without `identifier` (TypeScript/JavaScript). */
const DEFAULT_IDENTIFIER: IdentifierRule = { rule: /^[A-Za-z_$][\w$]*$/, label: 'TypeScript/JavaScript' };
const invalid = (message: string): EditError => new EditError('invalid', message);
const RENAMABLE = new Set<ElementKind>(['function', 'method', 'test']);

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
  if (failure && !describe) throw failure;
  if (t.handler.calls === undefined) {
    throw invalid(`rename needs call sites; the ${t.handler.id} language reads none yet`);
  }
  const takes = (what: string): EditError => invalid(`rename takes a function, method or test case (${name} is ${what})`);
  if (!element) throw takes('a describe block');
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
function textMentions(ctx: QueryContext, handler: LanguageHandler, old: string, defRel: string): TextMentions {
  const out: TextMentions = { mentions: [], reexports: [], starExports: [] };
  const word = new RegExp(`(?<![\\w$])${escapeRegex(old)}(?![\\w$])`, 'g');
  const named = new RegExp(`(?<![\\w$])${escapeRegex(old)}(?![\\w$])`);
  const stem = path.posix.basename(defRel).replace(/\.[^.]+$/, '');
  const fromStem = (spec: string): boolean => path.posix.basename(spec).replace(/\.[^.]+$/, '') === stem;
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
    splitLines(text, { keepEol: false }).forEach((l, i) => {
      for (const m of l.matchAll(word)) out.mentions.push({ file: f.file, line: i + 1, column: (m.index ?? 0) + 1 });
    });
    for (const m of text.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
      if (named.test(m[1]) && fromStem(m[2])) out.reexports.push(`${f.file}:${lineOf(m.index ?? 0)}`);
    }
    for (const m of text.matchAll(/export\s+\*(?:\s+as\s+\w+)?\s+from\s*['"]([^'"]+)['"]/g)) {
      if (fromStem(m[1])) out.starExports.push(`${f.file}:${lineOf(m.index ?? 0)}`);
    }
  }
  return out;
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
 * keeps its alias: its text is not the old name), a shorthand `{ old }` becomes `old: newName` (the key stays).
 * Returns the sites kept, as the query listed them.
 */
function siteEdits(readOf: (file: string) => TouchedFile, result: RenameSitesResult, old: string, newName: string): RenameSite[] {
  const listed = [...result.proven, ...result.unproven];
  const kept: RenameSite[] = [];
  for (const s of result.sites) {
    const tf = readOf(s.file);
    if ((tf.lines[s.line - 1] ?? '').slice(s.column - 1, s.column - 1 + old.length) !== old) continue;
    const node = tf.read.tree.rootNode.descendantForPosition({ row: s.line - 1, column: s.column - 1 });
    const shorthand = node?.type === 'shorthand_property_identifier' && node.text === old;
    tf.edits.push({ line: s.line, column: s.column, old, text: shorthand ? `${old}: ${newName}` : newName });
    const site = listed.find((l) => l.file === s.file && l.line === s.line && l.column === s.column);
    if (site) kept.push(site);
  }
  return kept;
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
  if (ctx) {
    let target;
    try {
      target = resolveCallTarget(ctx, `${rel}#${name}`);
    } catch (e) {
      if (e instanceof QueryError) throw editErrorOf(e);
      throw e;
    }
    mentions = textMentions(ctx, t.handler, old, rel);
    if (topLevel && mentions.reexports.length > 0) {
      throw invalid(`${old} is re-exported (${mentions.reexports.join(', ')}); the call graph cannot follow a re-export, rename it by hand first`);
    }
    const result = renameSitesOf(ctx, target, { allMatches: req.allMatches === true });
    renamed.push(...siteEdits(readOf, result, old, req.newName));
    unproven = result.unproven;
  }

  // step 7: the new name is taken
  const clash = t.outline.elements.find((e) => e.name === newFull);
  if (clash) throw invalid(`${req.newName} is already ${clash.kind === 'test' ? 'a test case' : `a ${clash.kind}`} (${rel}:${clash.startLine})`);
  if (traced && topLevel) {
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
    releaseTree(afterTree);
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

  // notes: uncommitted files, D5 other definitions, D6 other mentions, D1 export *
  notes.push(...uncommittedNotes(repoRoot, [...touched.keys()]));
  if (ctx && mentions) {
    const handlers = getHandlers(ctx.config.languages);
    const others = ctx.snapshot.files
      .filter((f) => handlerFor(f.file, handlers) === t.handler)
      .flatMap((f) => f.elements.filter((e) => RENAMABLE.has(e.kind) && e.kind !== 'test' && localId(e.name) === old && !(f.file === rel && e.name === name)).map((e) => `${f.file}:${e.startLine} (${e.name})`));
    if (others.length > 0) notes.push(`${others.length} other definition${others.length === 1 ? '' : 's'} named '${old}' (overrides or same-named functions) not renamed: ${others.slice(0, 10).join(', ')}`);
    const skip = new Set([...renamed, ...unproven].map((s) => `${s.file}:${s.line}:${s.column}`));
    notes.push(...mentionNotes(mentions.mentions, skip, old));
    if (topLevel && mentions.starExports.length > 0) notes.push(`${mentions.starExports.join(', ')} re-export everything of ${rel} with export *: calls through it are not traced`);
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
    const planReq: CodeRenameReq = { rel, from: name, to: newFull, kind: traced ? 'code' : 'test', cItems: true };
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
