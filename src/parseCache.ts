import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { Tree } from './syntax';
import { FileOutline, FileCalls, FileRole, ImportName, LanguageHandler, PackageScope, RawImport } from './types';
import { fileOnlyOutline } from './languages/files';
import { withFileLock } from './util/fileLock';
import { writeAtomic } from './util/fsAtomic';
import { TOOL_VERSION, isCurrentTool } from './constants';
import { log } from './log';
import { errorText, normalizeLoneCr } from './util/text';
import { countLines, releaseTree } from './languages/treesitter';
import { DEEP_TREE_LIMITS, blankBelowDepth, isStackOverflow, treeDepth } from './languages/deepTree';

/**
 * b217 fix A: per-PROCESS parse cache. `plan link` / `plan set` scan the repo several times in one
 * process while only the plan differs; the parse step (tree-sitter, 75-87 percent of a scan) is the same
 * every time. Values are cloned in and out, because the scan mutates them later (call bindings get their
 * import verdict, markTestFiles marks test cases).
 * QS-2 disk layer: loadParseCacheDisk / saveParseCacheDisk (scanCore's parseCacheDir). Each CLI command is a new
 * process, so without it every command parsed every file. SCAN-3 (K1): every plan-aware scan uses it by default
 * (scanWithPlan, planScanSession: check, view, status, stubs, plan link/set/apply, queries); runSnapshot alone
 * (snapshot, history) does not. The folder is the per-user cache (repoCacheDir), outside the repo.
 * Versions: the key holds the language pack (`<name>@<version>`) of a pack language, the file header holds the
 * c4mp version (built-in grammars ship with c4mp) and DISK_FORMAT; any change of these is a miss.
 *
 * b620: key = repo-relative path + content hash (sha1 of the code) + handler id ('files' for a file-only
 * listing) + role. The parse depends only on these (and on wantCalls: a hit without calls when calls are
 * wanted is a miss). No absolute path and no stat: `history` scans each commit in a new temp dir and the
 * page build scans the live tree, so unchanged files hit across them.
 * Sweep: each scan is one generation (beginParseGeneration before its file loop, endParseGeneration after
 * it). An entry not hit or stored in the current generation is dropped at its end, so the cache holds at
 * most one scan's files (old versions of changed files and deleted files go).
 */

/** What the parse step produces for one file. rawImports is undefined for a file-only file (listed, never parsed). */
export interface ParsedFile {
  outline: FileOutline;
  rawImports?: RawImport[];
  calls?: FileCalls;
  scope?: PackageScope;   // b1130: set when the language declares packageScope and the file has a scope
  resolverFacts?: unknown;   // b1207: set with calls when the language declares resolverFacts (its resolver reads it, no second parse)
  importNames?: ImportName[];   // b1306: set when the language declares submodules (Python)
}

/** b1324: an entry is held as JSON bytes, never as an object; a hit parses them into a new ParsedFile. */
interface Entry { gen: number; bytes: Buffer; }

const cache = new Map<string, Entry>();
const stats = { hits: 0, misses: 0 };
let generation = 0;

// 2: b567 outlines list functions assigned to a property; 3: b568 outlines carry content hashes;
// 4: b573 C++ files with export / namespace macros parse again with the macros blanked, b575 C++ nested classes
// 5: b682 call, binding and use positions, ownUses; 6: b592 Python files carry calls; 7: b782 outlines carry nested functions
// 9: LP-4a the key carries the language pack (`<pack name>@<version>`) of a pack language
// 10: b1130 files of a language with packageScope carry their scope
// 11: SCAN-3 header line with a sha1 of the body (a corrupt file is ignored as a whole)
// 12: b1172 C++ template headers: more macro forms blanked on retry, classes and members recovered from ERROR nodes
// 13: b579 Python outlines list nested and local classes, lambda attributes and `f = lambda` functions; b571 Rust
//     outlines list macro_rules! macros and the fns written in them
// 14: b1173 TypeScript files with newer syntax (export type *, in/out variance, keyword tuple labels, import("x").T[])
//     parse again with that syntax blanked
// 15: b1188 Rust fns of an inline mod are named `mod.f` (CodeElement.alias keeps the old name), their callees likewise
// 16: b1193 C++ functions returning a reference (`int& f()`, `const T& f() const`) are listed
// 17: b594 C++ and Swift files carry calls, Swift files their package scope (16 is b1193's)
// 18: b1207 files with calls carry their resolverFacts (C++: the names each file defines, for the call names resolver)
// 19: b1101 C# files with a NUL byte keep their outline (the parse input turns each NUL into a space)
// 20: b1297 TypeScript and Python files carry nameRefs (uses of values, classes, types and imported names)
// 21: b1306 Python files carry their import names (importNames), nameRefs the member after a name that may be a module
// 22: b1300 TypeScript nameRefs list `typeof fn` of the file's own functions
// 23: b1324 the body is one line per entry (JSON key, tab, JSON value), read entry by entry
const DISK_FORMAT = 23;
const DISK_FILE = 'parse-cache.json';
const LOCK_FILE = 'parse-cache.lock';
const loadedDirs = new Set<string>();   // a dir is read once per process
let dirty = false;                       // set by storeParse and by a sweep that drops an entry

/**
 * The disk file: line 1 the header `{ format, tool, sha1 }`, then the body, one line per entry
 * `<key as JSON string>\t<ParsedFile as JSON>` (JSON never writes a raw tab or newline), lines joined by `\n`;
 * sha1 = hex sha1 of the body bytes. Key = `<path>\0<sha1 of content>\0<language id>[ <pack>@<version>]\0<role>`.
 */
interface DiskHeader { format: number; tool: string; sha1: string; }

/** Outline of a parsed file; a role-test file also gets its test cases (Phase 26), before calls are taken from it. */
export function outlineFor(handler: LanguageHandler, tree: Tree, file: string, code: string, role?: FileRole): FileOutline {
  const outline = handler.outline(tree, file, code);
  return role === 'test' && handler.tests ? handler.tests(tree, outline) : outline;
}

/**
 * The ONE definition of the parse step for a file. handler null = file-only listing.
 * b1100: a file whose syntax tree is too deep for the handler's walks (they overflow the stack) is read again from a copy
 * with the subtrees below DEEP_TREE_LIMIT levels blanked (deepTree.ts); its outline carries `tooDeep` (the scan warns)
 * and keeps the parse error state of the real text. Still too deep at the last limit: listed with no elements.
 */
export function extractParsed(handler: LanguageHandler | null, file: string, code: string, wantCalls: boolean, role?: FileRole): ParsedFile {
  if (!handler) {
    const listed = fileOnlyOutline(file, code);
    addContentHashes(listed, code);
    return { outline: listed };
  }
  const tree = handler.parse(code, file);
  let shallow: { limit: number; text: string }[];
  let depth: number;
  let parseError: boolean;
  try {
    return readTree(handler, tree, file, code, wantCalls, role);
  } catch (err) {
    if (!isStackOverflow(err)) throw err;
    depth = treeDepth(tree);
    parseError = tree.rootNode.hasError;
    shallow = DEEP_TREE_LIMITS.map((limit) => ({ limit, text: blankBelowDepth(tree, code, limit) }));
  } finally {
    releaseTree(tree);   // b800: the last use of the tree; what it returns is plain data
  }
  for (const { limit, text } of shallow) {
    const again = handler.parse(text, file);
    try {
      const parsed = readTree(handler, again, file, code, wantCalls, role);
      parsed.outline.parseError = parseError;
      parsed.outline.tooDeep = { depth, limit };
      delete parsed.resolverFacts;   // b1207: facts of a blanked copy are not the file's; the resolver reads the file itself
      log('parse', 'too deep', { file, depth, limit });
      return parsed;
    } catch (err) {
      if (!isStackOverflow(err)) throw err;
    } finally {
      releaseTree(again);
    }
  }
  const listed: FileOutline = { file, lineCount: countLines(code), parseError, elements: [], tooDeep: { depth, limit: 0 } };
  addContentHashes(listed, code);
  log('parse', 'too deep', { file, depth, limit: 0 });
  return { outline: listed, rawImports: [] };
}

/** Outline, imports, calls and resolverFacts (when wanted) and package scope of one parsed file; the caller releases the tree. */
function readTree(handler: LanguageHandler, tree: Tree, file: string, code: string, wantCalls: boolean, role?: FileRole): ParsedFile {
  const outline = outlineFor(handler, tree, file, code, role);
  addContentHashes(outline, code);
  const parsed: ParsedFile = { outline, rawImports: handler.imports(tree) };
  if (wantCalls && handler.calls && handler.resolverFacts) parsed.resolverFacts = handler.resolverFacts(tree, outline);
  if (wantCalls && handler.calls) parsed.calls = handler.calls(tree, outline);
  if (handler.submodules) parsed.importNames = handler.submodules.names(tree);
  const scope = handler.packageScope ? handler.packageScope(tree, outline) : null;
  if (scope) parsed.scope = scope;
  return parsed;
}

function sha16(s: string): string {
  return crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
}

/** CRLF and lone CR as LF: the text every hash is taken of. */
function lfText(code: string): string {
  return normalizeLoneCr(code).replace(/\r\n/g, '\n');
}

/** Hash of a file's text as the scan stores it (FileOutline.hash): CRLF and lone CR count as LF, sha1, 16 hex. */
export function contentHash(code: string): string {
  return sha16(lfText(code));
}

/**
 * b568 + b582: content hashes for `diff`, which before compared line counts only (a body edit that keeps the count,
 * or `const f` -> `export const f`, was no change). Hash = the first 16 hex chars of sha1. The code is read with CRLF
 * as LF (a checkout's line ends are no edit); every other byte counts, whitespace included.
 * File: the whole code. Element: its whole lines startLine..endLine joined with '\n', so a keyword in front of the
 * declaration on its first line (`export`, `async`, `public`) is part of it. Depends on the text only (b563: stable
 * across runs, folders and machines).
 */
export function addContentHashes(outline: FileOutline, code: string): void {
  outline.hash = contentHash(code);
  const all = [...outline.elements, ...(outline.values ?? [])];
  if (all.length === 0) return;
  const lines = lfText(code).split('\n');
  // b1176: elements with the same line range share one hash (a minified line holds thousands; each hashed the whole line)
  const byRange = new Map<string, string>();
  for (const e of all) {
    const range = `${e.startLine}:${e.endLine}`;
    let h = byRange.get(range);
    if (h === undefined) byRange.set(range, (h = sha16(lines.slice(e.startLine - 1, e.endLine).join('\n'))));
    e.hash = h;
  }
}

function keyOf(file: string, code: string, handler: LanguageHandler | null, role?: FileRole): string {
  const hash = crypto.createHash('sha1').update(code).digest('hex');
  const language = handler ? (handler.pack ? `${handler.id} ${handler.pack}` : handler.id) : 'files';
  return `${file}\0${hash}\0${language}\0${role ?? ''}`;
}

/** b1324: a new ParsedFile parsed from the entry's JSON bytes (never shared); undefined = bad JSON or wrong shape (a miss). */
function entryValue(entry: Entry): ParsedFile | undefined {
  try {
    const value: unknown = JSON.parse(entry.bytes.toString('utf8'));
    return isParsedFile(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Cached value (a new object parsed from the entry bytes, the caller's own) for this file content; undefined = miss. A hit counts as used in this generation. */
export function getCachedParse(file: string, code: string, handler: LanguageHandler | null, wantCalls: boolean, role?: FileRole): ParsedFile | undefined {
  const key = keyOf(file, code, handler, role);
  const entry = cache.get(key);
  if (entry) {
    const value = entryValue(entry);
    if (!value) {
      cache.delete(key);   // a broken entry is dropped; the file is parsed again
      dirty = true;
    } else if (!(wantCalls && !!handler?.calls && !value.calls)) {
      entry.gen = generation;
      stats.hits++;
      return value;
    }
  }
  stats.misses++;
  return undefined;
}

/** Store the value of a file just parsed from `code` as JSON bytes (the caller's object is not kept); it counts as used in this generation. */
export function storeParse(file: string, code: string, handler: LanguageHandler | null, value: ParsedFile, role?: FileRole): void {
  cache.set(keyOf(file, code, handler, role), { gen: generation, bytes: Buffer.from(JSON.stringify(value)) });
  dirty = true;
}

/** Start of a scan's file loop: a new generation, stats reset. */
export function beginParseGeneration(): void {
  generation++;
  stats.hits = 0;
  stats.misses = 0;
}

/** End of a scan's file loop (normal completion only): drop every entry not hit or stored in this generation. */
export function endParseGeneration(): void {
  for (const [key, entry] of cache) {
    if (entry.gen !== generation) { cache.delete(key); dirty = true; }
  }
}

/**
 * b1324: the entries of a disk body, key -> a view of that entry's JSON bytes (no copy). A line without a tab, or whose
 * key is not a JSON string, is skipped; the last of a duplicate key wins. Never throws.
 */
function indexDiskBody(body: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let start = 0;
  while (start <= body.length) {
    let end = body.indexOf(10, start);
    if (end < 0) end = body.length;
    const tab = body.indexOf(9, start);
    if (tab >= 0 && tab < end) {
      try {
        const key: unknown = JSON.parse(body.toString('utf8', start, tab));
        if (typeof key === 'string') entries.set(key, body.subarray(tab + 1, end));
      } catch {
        // a broken key: the line is skipped
      }
    }
    start = end + 1;
  }
  return entries;
}

/** b1324: the disk body of these entries: one line `<JSON key>\t<value bytes>` each, joined by `\n`. */
function diskBody(entries: Iterable<[string, Buffer]>): Buffer {
  const parts: Buffer[] = [];
  const newline = Buffer.from('\n');
  for (const [key, bytes] of entries) {
    if (parts.length > 0) parts.push(newline);
    parts.push(Buffer.from(`${JSON.stringify(key)}\t`), bytes);
  }
  return Buffer.concat(parts);
}

/** Why a disk file (its parsed header line and its body bytes) can't be used, or null when it can. */
function diskProblem(header: unknown, body: Buffer): string | null {
  if (!header || typeof header !== 'object') return 'no header';
  const h = header as Partial<DiskHeader>;
  if (h.format !== DISK_FORMAT) return `format ${String(h.format)}`;
  if (typeof h.tool !== 'string' || !isCurrentTool(h.tool)) return `tool ${String(h.tool)}`;
  if (h.sha1 !== crypto.createHash('sha1').update(body).digest('hex')) return 'checksum';
  return null;
}

/**
 * Merge the disk cache of `dir` into memory, once per process per dir. Missing, unreadable, broken, other format,
 * other TOOL_VERSION or a body that fails its sha1: ignored as a whole; a single entry of the wrong shape is skipped (log 'parse-cache', 'disk ignored', {dir, reason}). Loaded entries get gen = generation - 1,
 * so the end-of-scan sweep drops the ones this scan does not hit. An entry already in memory is kept. Never throws.
 */
export function loadParseCacheDisk(dir: string): void {
  if (loadedDirs.has(dir)) return;
  loadedDirs.add(dir);
  try {
    const buf = fs.readFileSync(path.join(dir, DISK_FILE));
    const newline = buf.indexOf(10);
    const body = newline < 0 ? Buffer.alloc(0) : buf.subarray(newline + 1);
    const problem = newline < 0 ? 'no header' : diskProblem(JSON.parse(buf.toString('utf8', 0, newline)), body);
    if (problem) {
      log('parse-cache', 'disk ignored', { dir, reason: problem });
      return;
    }
    // b1324: entries stay JSON bytes (views of the one file buffer); the shape is checked when an entry is hit (entryValue)
    let loaded = 0;
    for (const [key, bytes] of indexDiskBody(body)) {
      if (cache.has(key)) continue;
      cache.set(key, { gen: generation - 1, bytes });
      loaded++;
    }
    log('parse-cache', 'disk loaded', { dir, entries: loaded });
  } catch (err) {
    // missing (ENOENT), unreadable or broken JSON: start empty, the save rewrites it
    log('parse-cache', 'disk ignored', { dir, reason: (err as NodeJS.ErrnoException).code ?? errorText(err) });
  }
}

/** The shape a scan reads from a loaded entry; anything else is skipped (parsed again). */
function isParsedFile(v: unknown): v is ParsedFile {
  if (!v || typeof v !== 'object') return false;
  const p = v as Partial<ParsedFile>;
  const o = p.outline as Partial<FileOutline> | undefined;
  return !!o && typeof o === 'object' && typeof o.file === 'string' && Array.isArray(o.elements)
    && (p.rawImports === undefined || Array.isArray(p.rawImports))
    && (p.calls === undefined || (!!p.calls && typeof p.calls === 'object'));
}

/**
 * Write this generation's entries to <dir>/parse-cache.json when dirty, under withFileLock(<dir>/parse-cache.lock,
 * ..., {waitMs: 2000}) and writeAtomic. Creates dir (recursive). LockBusyError or any write error: log and skip.
 * Never throws. Clears dirty after a successful write.
 */
export function saveParseCacheDisk(dir: string): void {
  if (!dirty) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const pieces: [string, Buffer][] = [];
    for (const [key, entry] of cache) {
      if (entry.gen === generation) pieces.push([key, entry.bytes]);
    }
    const body = diskBody(pieces);
    const header: DiskHeader = { format: DISK_FORMAT, tool: TOOL_VERSION, sha1: crypto.createHash('sha1').update(body).digest('hex') };
    const file = Buffer.concat([Buffer.from(`${JSON.stringify(header)}\n`), body]);
    withFileLock(path.join(dir, LOCK_FILE), () => writeAtomic(path.join(dir, DISK_FILE), file), { waitMs: 2000 });
    dirty = false;
  } catch (err) {
    log('parse-cache', 'disk save skipped', {
      dir,
      reason: errorText(err),
    });
  }
}

export function clearParseCache(): void {
  cache.clear();
  loadedDirs.clear();
  dirty = false;
  stats.hits = 0;
  stats.misses = 0;
}

/** Hits and misses since the last clear or beginParseGeneration (a scan begins one before its parse loop). */
export function parseCacheStats(): { hits: number; misses: number } {
  return { ...stats };
}

/** Number of cached entries (tests: after a scan the sweep leaves at most that scan's files). */
export function parseCacheSize(): number {
  return cache.size;
}
