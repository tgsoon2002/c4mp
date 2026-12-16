/**
 * b331 (SUG-1, F7 b222): the pure link scorer. For each unlinked plan element it ranks link targets in the scanned
 * code (a folder `dir/`, a file, or `file#symbol`) with a score and short reasons. No I/O: the caller hands in the
 * plan and the scan core (files, outlines, file edges). SUG-2 (`plan link --suggest`) prints `suggestionOps` as a
 * `plan apply` ops file. `evaluateSuggestions` is the harness: it hides links that exist and measures top-1 / top-3.
 *
 * Signals, structure kinds (container, component): name match (element id and title words vs folder and file names),
 * paths named in the description, the links of the element's own children, the parent's link scope, code already
 * linked by other elements, the folders of sibling links, and import closeness to the code of related elements.
 * Signals, code kinds (function, class, method, type): a symbol of that name in the outlines, of a matching kind,
 * inside the parent's links or next to the siblings' links.
 */
import { PLANNED_CODE_KINDS } from '../plan/plannedElements';
import { localId } from '../names';
import type { CodeElement, FileEdge, FileOutline, Plan, PlanElement, PlanLink } from '../types';

/** The scan core fields the scorer reads (ScanCore has them all). */
export interface SuggestCode {
  files: string[];          // repo-relative scanned files
  outlines: FileOutline[];  // top-level code elements per file
  fileEdges: FileEdge[];    // resolved internal imports, file -> file
}

export interface SuggestOptions {
  /** Element kinds to suggest for; default container, component and the planned code kinds. */
  kinds?: string[];
  /** Only these element ids (fqn); default every unlinked element of `kinds`. */
  targets?: string[];
  /** Candidates per element, best first; default 3. */
  limit?: number;
  /** Override some structure weights (tuning; scripts/suggest-eval.ts --weights). */
  weights?: Partial<SuggestWeights>;
}

/** Weights of the structure signals: added (name .. folder) or multiplied (testCode, outsideScope, 1 - taken * share). */
export interface SuggestWeights {
  name: number; described: number; children: number; imports: number; parentFolder: number; sibling: number; folder: number;
  testCode: number; outsideScope: number; taken: number;
}
export const DEFAULT_WEIGHTS: SuggestWeights = {
  name: 0.5, described: 0.4, children: 0.7, imports: 0.15, parentFolder: 0.1, sibling: 0.05, folder: 0.02,
  testCode: 0.3, outsideScope: 0.3, taken: 0.8,
};

export interface LinkCandidate {
  /** Repo-relative link target as `plan link` / `plan apply` take it: `dir/`, `file` or `file#symbol`. */
  path: string;
  /** 0..1, higher is better; comparable within one element. */
  score: number;
  /** Short reasons, strongest first ('name match: board', 'holds 12/13 files its children link', ...). */
  reasons: string[];
}

export interface LinkSuggestion {
  id: string;      // element fqn (a `plan apply` target)
  kind: string;
  title: string;
  candidates: LinkCandidate[];   // best first; empty when nothing scored
}

export const STRUCTURE_KINDS = ['container', 'component'];
export const DEFAULT_SUGGEST_KINDS = [...STRUCTURE_KINDS, ...PLANNED_CODE_KINDS];

// --- words ---------------------------------------------------------------------------------------------------

const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'and', 'or', 'for', 'to', 'in', 'on', 'by', 'with', 'file', 'files', 'code', 'src', 'lib', 'index', 'main', 'js', 'ts', 'json']);

/** Lower-case words of a name: camelCase, snake_case, kebab-case, dots, spaces and punctuation split. */
export function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
}

/** A rough stem: plural and common suffixes off, so board ~ boards, check ~ checks ~ checking. */
function stem(w: string): string {
  for (const suf of ['ings', 'ing', 'ies', 'es', 's', 'ed', 'er']) {
    if (w.length - suf.length < 3 || !w.endsWith(suf)) continue;
    if (suf === 'ies') return `${w.slice(0, -3)}y`;
    if (suf === 'es' && !/(s|x|z|ch|sh)es$/.test(w)) continue;   // features -> feature (by 's'), boxes -> box
    if (suf === 's' && w.endsWith('ss')) return w;
    return w.slice(0, -suf.length);
  }
  return w;
}

/** How well two words match: 1 same word, 0.9 same stem, 0.6 one a prefix (>= 3 letters) of the other (sim ~ simulation); 0 none. */
function wordMatch(a: string, b: string): number {
  if (a === b) return 1;
  const sa = stem(a);
  const sb = stem(b);
  if (sa === sb) return 0.9;
  const [short, long] = sa.length <= sb.length ? [sa, sb] : [sb, sa];
  return short.length >= 3 && long.startsWith(short) ? 0.6 : 0;
}

/** How well the candidate's words are explained by the element's words: 0..1, with the matched words. */
function nameMatch(elWords: string[], candWords: string[]): { score: number; matched: string[] } {
  if (elWords.length === 0 || candWords.length === 0) return { score: 0, matched: [] };
  const best = (w: string, among: string[]): number => Math.max(0, ...among.map((o) => wordMatch(w, o)));
  const candHits = candWords.map((c) => best(c, elWords));
  const matched = candWords.filter((_, i) => candHits[i] > 0);
  if (matched.length === 0) return { score: 0, matched };
  const candFrac = candHits.reduce((a, b) => a + b, 0) / candWords.length;
  const elFrac = elWords.map((e) => best(e, candWords)).reduce((a, b) => a + b, 0) / elWords.length;
  return { score: 0.6 * candFrac + 0.4 * elFrac, matched };
}

/** Test code and fixtures: a folder named test, tests, __tests__, spec, fixtures or testdata on the path, or a `x.test.ts` / `x.spec.js` file. */
const TEST_DIR = /(^|\/)(test|tests|__tests__|spec|specs|fixtures|testdata)\//;
const TEST_FILE = /\.(test|spec)\.[A-Za-z0-9]+$/;
export const isTestPath = (p: string): boolean => TEST_DIR.test(p) || TEST_FILE.test(p);

// --- code index ----------------------------------------------------------------------------------------------

const dirOf = (file: string): string => (file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '');
const baseName = (p: string): string => {
  const trimmed = p.endsWith('/') ? p.slice(0, -1) : p;
  return trimmed.slice(trimmed.lastIndexOf('/') + 1);
};
const stemOfFile = (file: string): string => baseName(file).replace(/\.[^.]*$/, '');
const fileOfLink = (p: string): string => (p.includes('#') ? p.slice(0, p.indexOf('#')) : p);

interface CodeIndex {
  files: string[];
  fileSet: Set<string>;
  dirs: string[];                          // every folder holding a scanned file, with '/'
  filesUnder: Map<string, string[]>;       // folder -> files under it (any depth)
  symbols: Map<string, { file: string; el: CodeElement }[]>;   // code name -> definitions
  out: Map<string, Set<string>>;           // file -> files it imports
  inn: Map<string, Set<string>>;           // file -> files importing it
}

function indexCode(code: SuggestCode): CodeIndex {
  const files = [...code.files].sort();
  const filesUnder = new Map<string, string[]>();
  for (const f of files) {
    let d = dirOf(f);
    while (d !== '') {
      const list = filesUnder.get(d);
      if (list) list.push(f); else filesUnder.set(d, [f]);
      d = dirOf(d.slice(0, -1));
    }
  }
  const symbols = new Map<string, { file: string; el: CodeElement }[]>();
  for (const o of code.outlines) {
    for (const el of [...o.elements, ...(o.nested ?? []), ...(o.values ?? [])]) {
      if (el.kind === 'test') continue;
      const list = symbols.get(el.name);
      if (list) list.push({ file: o.file, el }); else symbols.set(el.name, [{ file: o.file, el }]);
    }
  }
  const out = new Map<string, Set<string>>();
  const inn = new Map<string, Set<string>>();
  for (const e of code.fileEdges) {
    if (e.from === e.to) continue;
    (out.get(e.from) ?? out.set(e.from, new Set()).get(e.from)!).add(e.to);
    (inn.get(e.to) ?? inn.set(e.to, new Set()).get(e.to)!).add(e.from);
  }
  return { files, fileSet: new Set(files), dirs: [...filesUnder.keys()].sort(), filesUnder, symbols, out, inn };
}

/** The scanned files a link target covers: a folder's files, a file, or the file of `file#symbol`. */
function filesOf(idx: CodeIndex, target: string): string[] {
  if (target.endsWith('/')) return idx.filesUnder.get(target) ?? [];
  const f = fileOfLink(target);
  return idx.fileSet.has(f) ? [f] : [];
}

const linkTarget = (l: PlanLink): string => (l.name ? `${l.path}#${l.name}` : l.path);

// --- plan index ----------------------------------------------------------------------------------------------

interface PlanIndex {
  byId: Map<string, PlanElement>;
  children: Map<string, PlanElement[]>;
}

function indexPlan(plan: Plan): PlanIndex {
  const byId = new Map(plan.elements.map((e) => [e.id, e]));
  const children = new Map<string, PlanElement[]>();
  for (const e of plan.elements) {
    if (!e.parent) continue;
    const list = children.get(e.parent);
    if (list) list.push(e); else children.set(e.parent, [e]);
  }
  return { byId, children };
}

function descendants(pi: PlanIndex, id: string): PlanElement[] {
  const out: PlanElement[] = [];
  const stack = [...(pi.children.get(id) ?? [])];
  while (stack.length > 0) {
    const e = stack.pop()!;
    out.push(e);
    stack.push(...(pi.children.get(e.id) ?? []));
  }
  return out;
}

const isWithin = (id: string, anc: string): boolean => id === anc || id.startsWith(`${anc}.`);

/** Files linked by an element and its descendants. */
function linkedFiles(idx: CodeIndex, pi: PlanIndex, el: PlanElement): Set<string> {
  const out = new Set<string>();
  for (const e of [el, ...descendants(pi, el.id)]) for (const l of e.links) for (const f of filesOf(idx, linkTarget(l))) out.add(f);
  return out;
}

/** The nearest ancestor with links: its link targets are the scope a child's code should sit in. */
function parentScope(pi: PlanIndex, el: PlanElement): { id: string; targets: string[] } | null {
  let p = el.parent ? pi.byId.get(el.parent) : undefined;
  while (p) {
    if (p.links.length > 0) return { id: p.id, targets: p.links.map(linkTarget) };
    p = p.parent ? pi.byId.get(p.parent) : undefined;
  }
  return null;
}

const inScope = (target: string, scope: string[]): boolean =>
  scope.some((s) => (s.endsWith('/') ? fileOfLink(target).startsWith(s) : fileOfLink(target) === fileOfLink(s)));

// --- structure kinds -----------------------------------------------------------------------------------------

/** Paths a description names: `Project/editors/vscode/src/`, `src/serve/identity.ts`. */
function describedPaths(text: string | null): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const m of text.matchAll(/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\/(?:[A-Za-z0-9_-]+\.[A-Za-z0-9]+)?/g)) {
    const p = m[0].replace(/^\.\//, '');
    if (p.length >= 4 && !p.startsWith('http')) out.push(p);
  }
  return out;
}

/** Does `cand` equal the described path, matched from the end (the description may leave the leading folders out)? */
const pathNamed = (cand: string, named: string): boolean => cand === named || cand.endsWith(`/${named}`);

interface Score { path: string; score: number; reasons: { w: number; text: string }[] }

function scoreStructure(el: PlanElement, idx: CodeIndex, pi: PlanIndex, plan: Plan, taken: Map<string, string>, W: SuggestWeights): Score[] {
  const id = localId(el.id);
  const idWords = nameWords(id);
  const elWords = [...new Set([...idWords, ...nameWords(el.title)])];
  const ctxWords: string[] = [];
  for (let p = el.parent ? pi.byId.get(el.parent) : undefined; p; p = p.parent ? pi.byId.get(p.parent) : undefined) {
    ctxWords.push(...nameWords(localId(p.id)), ...nameWords(p.title));
  }
  ctxWords.push(...elWords);
  const aboutTests = elWords.some((w) => stem(w) === 'test');
  const named = describedPaths(el.description);
  const childFiles = linkedFiles(idx, pi, el);
  const scope = parentScope(pi, el);
  const siblingDirs = new Set<string>();
  for (const s of el.parent ? pi.children.get(el.parent) ?? [] : []) {
    if (s.id === el.id) continue;
    for (const l of s.links) siblingDirs.add(l.path.endsWith('/') ? dirOf(l.path.slice(0, -1)) : dirOf(l.path));
  }
  // related code: the files of the elements at the other end of the relations of this element and its children
  const related = new Set<string>();
  for (const r of plan.relations) {
    const fromIn = isWithin(r.from, el.id);
    const toIn = isWithin(r.to, el.id);
    if (fromIn === toIn) continue;
    const other = pi.byId.get(fromIn ? r.to : r.from);
    if (!other || isWithin(el.id, other.id)) continue;
    for (const f of linkedFiles(idx, pi, other)) related.add(f);
  }

  const scores: Score[] = [];
  for (const cand of [...idx.dirs, ...idx.files]) {
    const files = filesOf(idx, cand);
    if (files.length === 0) continue;
    const reasons: { w: number; text: string }[] = [];
    let s = 0;

    const candWords = nameWords(cand.endsWith('/') ? baseName(cand) : stemOfFile(cand));
    // the id is the element's code-like name: a match of the id alone counts in full
    const byId = nameMatch(idWords, candWords);
    const byAll = nameMatch(elWords, candWords);
    const nm = byId.score >= byAll.score ? byId : byAll;
    if (nm.score > 0) {
      s += W.name * nm.score;
      reasons.push({ w: W.name * nm.score, text: `name match: ${nm.matched.join(', ')}` });
    }
    const said = named.find((n) => pathNamed(cand, n) || (cand.endsWith('/') && pathNamed(cand, `${n}/`)));
    if (said) {
      s += W.described;
      reasons.push({ w: W.described, text: `named in the description: ${said}` });
    }
    if (childFiles.size > 0) {
      const hit = files.filter((f) => childFiles.has(f)).length;
      if (hit > 0) {
        const cover = hit / childFiles.size;
        const purity = hit / files.length;
        const w = W.children * cover * cover * (0.6 + 0.4 * purity);
        s += w;
        reasons.push({ w, text: `holds ${hit}/${childFiles.size} files its children link` });
      }
    }
    if (related.size > 0) {
      let near = 0;
      let all = 0;
      for (const f of files) {
        for (const t of idx.out.get(f) ?? []) { all++; if (related.has(t)) near++; }
        for (const t of idx.inn.get(f) ?? []) { all++; if (related.has(t)) near++; }
      }
      if (near > 0) {
        const w = W.imports * (near / all);
        s += w;
        reasons.push({ w, text: `imports to or from related elements: ${near}/${all}` });
      }
    }
    if (s === 0) continue;
    if (cand.endsWith('/')) s += W.folder;   // a structure element is most often a folder
    // the folders above the candidate named like the element's parents (packs/csharp/ for 'C# pack' under 'packs')
    const upWords = nameWords(dirOf(cand.endsWith('/') ? cand.slice(0, -1) : cand));
    const up = upWords.filter((w) => ctxWords.some((c) => wordMatch(c, w) >= 0.9));
    if (up.length > 0) {
      s += W.parentFolder;
      reasons.push({ w: W.parentFolder, text: `under a folder named like its parents: ${up.join(', ')}` });
    }
    if (!aboutTests && isTestPath(cand)) {
      s *= W.testCode;
      reasons.push({ w: -1, text: 'test code or fixtures' });
    }
    if (siblingDirs.size > 0) {
      const home = cand.endsWith('/') ? dirOf(cand.slice(0, -1)) : dirOf(cand);
      if (siblingDirs.has(home)) {
        s += W.sibling;
        reasons.push({ w: W.sibling, text: 'next to sibling links' });
      }
    }
    if (scope) {
      if (inScope(cand, scope.targets)) reasons.push({ w: 0, text: `inside the links of ${scope.id}` });
      else { s *= W.outsideScope; reasons.push({ w: -1, text: `outside the links of ${scope.id}` }); }
    }
    // code another element of a structure kind already links (or whose children link it) belongs there
    const owners = new Set(files.map((f) => taken.get(f)).filter((o): o is string => o !== undefined && !isWithin(o, el.id) && !isWithin(el.id, o)));
    if (owners.size > 0) {
      const ownedShare = files.filter((f) => { const o = taken.get(f); return o !== undefined && !isWithin(o, el.id) && !isWithin(el.id, o); }).length / files.length;
      s *= 1 - W.taken * ownedShare;
      reasons.push({ w: -1, text: `already linked by ${[...owners].slice(0, 2).join(', ')}${owners.size > 2 ? ' ...' : ''}` });
    }
    scores.push({ path: cand, score: s, reasons });
  }
  return scores;
}

/** File -> the structure element that links it (itself or through its children), for the 'already linked' signal. */
function takenFiles(idx: CodeIndex, pi: PlanIndex, plan: Plan): Map<string, string> {
  const taken = new Map<string, string>();
  for (const e of plan.elements) {
    if (!STRUCTURE_KINDS.includes(e.kind) || e.kind === 'container') continue;
    for (const f of linkedFiles(idx, pi, e)) if (!taken.has(f)) taken.set(f, e.id);
  }
  return taken;
}

// --- code kinds ----------------------------------------------------------------------------------------------

const CODE_KIND_OK: Record<string, string[]> = {
  function: ['function', 'method'],
  method: ['method', 'function'],
  class: ['class'],
  type: ['type', 'class'],
};

function scoreCode(el: PlanElement, idx: CodeIndex, pi: PlanIndex): Score[] {
  const local = localId(el.id);
  // a nested function's id joins the names with '_' (extractOutline_addValueDeclarators = extractOutline.addValueDeclarators)
  const names = [...new Set([el.title, local, local.replace(/_/g, '.')])];
  const scope = parentScope(pi, el);
  const siblingFiles = new Set<string>();
  for (const s of el.parent ? pi.children.get(el.parent) ?? [] : []) if (s.id !== el.id) for (const l of s.links) siblingFiles.add(l.path);
  const found = new Map<string, Score>();
  const add = (file: string, sym: CodeElement, base: number, why: string): void => {
    const path = `${file}#${sym.name}`;
    const reasons = [{ w: base, text: why }];
    let s = base;
    if (!(CODE_KIND_OK[el.kind] ?? [el.kind]).includes(sym.kind)) { s *= 0.7; reasons.push({ w: -1, text: `code kind is ${sym.kind}` }); }
    if (scope) {
      if (inScope(file, scope.targets)) { s += 0.3; reasons.push({ w: 0.3, text: `inside the links of ${scope.id}` }); }
      else { s *= 0.5; reasons.push({ w: -1, text: `outside the links of ${scope.id}` }); }
    }
    if (siblingFiles.has(file)) { s += 0.1; reasons.push({ w: 0.1, text: 'in a file its siblings link' }); }
    const prev = found.get(path);
    if (!prev || prev.score < s) found.set(path, { path, score: s, reasons });
  };
  for (const n of names) {
    for (const d of idx.symbols.get(n) ?? []) add(d.file, d.el, 0.6, `defines ${n}`);
  }
  if (found.size === 0) {
    // the last part of a dotted name (Class.method) or the same name in another case
    const lower = names.map((n) => n.toLowerCase());
    for (const [name, defs] of idx.symbols) {
      const last = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
      if (lower.includes(name.toLowerCase()) || lower.includes(last)) for (const d of defs) add(d.file, d.el, 0.45, `defines ${name}`);
    }
  }
  // a name defined many times says little: spread the base over the definitions
  const n = found.size;
  if (n > 1) for (const sc of found.values()) sc.score -= Math.min(0.2, 0.03 * (n - 1));
  return [...found.values()];
}

// --- entry ---------------------------------------------------------------------------------------------------

const round = (x: number): number => Math.round(x * 1000) / 1000;

/**
 * Ranked link candidates for each unlinked element of the asked kinds (or the given targets, linked or not).
 * Pure: reads only its arguments. Elements in plan order; candidates best first, ties by path.
 */
export function suggestLinks(plan: Plan, code: SuggestCode, opts: SuggestOptions = {}): LinkSuggestion[] {
  const kinds = opts.kinds ?? DEFAULT_SUGGEST_KINDS;
  const limit = opts.limit ?? 3;
  const idx = indexCode(code);
  const pi = indexPlan(plan);
  const wanted = opts.targets ? new Set(opts.targets) : null;
  const els = plan.elements.filter((e) => (wanted ? wanted.has(e.id) : e.links.length === 0 && kinds.includes(e.kind)));
  const needsTaken = els.some((e) => STRUCTURE_KINDS.includes(e.kind));
  const taken = needsTaken ? takenFiles(idx, pi, plan) : new Map<string, string>();
  return els.map((el) => {
    const scores = STRUCTURE_KINDS.includes(el.kind) ? scoreStructure(el, idx, pi, plan, taken, { ...DEFAULT_WEIGHTS, ...opts.weights })
      : PLANNED_CODE_KINDS.includes(el.kind) ? scoreCode(el, idx, pi) : [];
    scores.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
    return {
      id: el.id,
      kind: el.kind,
      title: el.title,
      candidates: scores.slice(0, limit).map((s) => ({
        path: s.path,
        score: round(Math.max(0, Math.min(1, s.score))),
        reasons: [...s.reasons].sort((a, b) => b.w - a.w).map((r) => r.text),
      })),
    };
  });
}

/** One `plan apply` op (services/planOps.ts parseApplyOps, op link: target, path, optional title). */
export interface LinkOp { op: 'link'; target: string; path: string }
export interface LinkOpsFile { schemaVersion: 1; ops: LinkOp[] }

/** The best candidate of each suggestion at or above `minScore` as a `plan apply` ops file (SUG-2 prints it). */
export function suggestionOps(suggestions: LinkSuggestion[], opts: { minScore?: number } = {}): LinkOpsFile {
  const min = opts.minScore ?? 0;
  const ops: LinkOp[] = [];
  for (const s of suggestions) {
    const best = s.candidates[0];
    if (best && best.score >= min) ops.push({ op: 'link', target: s.id, path: best.path });
  }
  return { schemaVersion: 1, ops };
}

// --- evaluation harness --------------------------------------------------------------------------------------

/**
 * How links are hidden: 'kind' = every link of the kind at once (a fresh plan of that kind); 'one' = one element at a
 * time (the rest stay linked); 'deep' = like 'kind' and the links of their descendants too (no child evidence).
 */
export type EvalMode = 'kind' | 'one' | 'deep';

export interface EvalRow { kind: string; elements: number; top1: number; top3: number; exact1: number }
export interface EvalReport {
  mode: EvalMode;
  rows: EvalRow[];        // per kind
  total: EvalRow;         // kind '*'
  misses: { id: string; kind: string; hidden: string[]; got: string[] }[];   // top-1 misses, for tuning
}

/**
 * Is `cand` a right link for an element whose real links are `hidden`? Right = it is one of them, or it gives the
 * element the same code: every file it covers is either one the real links cover, or one a more specific link of
 * another structure element takes (a file link, or a deeper folder: ownership's specificity), and test files go with
 * their folder. So a folder is right when the plan links its files one by one, or links it and gives a few of its
 * files to a neighbour. A symbol candidate must name the linked symbol unless the real link is a whole file or folder.
 * `elsewhere` = file -> the link targets of other structure elements that cover it.
 */
export function rightLink(
  idx: { filesOf: (t: string) => string[] }, cand: string, hidden: string[], elsewhere: Map<string, string[]> = new Map(),
): { right: boolean; exact: boolean } {
  if (hidden.includes(cand)) return { right: true, exact: true };
  const candFiles = idx.filesOf(cand);
  if (candFiles.length === 0) return { right: false, exact: false };
  if (cand.includes('#')) {
    const f = fileOfLink(cand);
    const ok = hidden.some((h) => !h.includes('#') && (h.endsWith('/') ? f.startsWith(h) : f === h));
    return { right: ok, exact: false };
  }
  const covered = new Set(hidden.flatMap((h) => (h.includes('#') ? [] : idx.filesOf(h))));
  const code = candFiles.filter((f) => !isTestPath(f));
  const files = code.length > 0 ? code : candFiles;
  const moreSpecific = (t: string): boolean => !t.endsWith('/') || (cand.endsWith('/') && t.length > cand.length && t.startsWith(cand));
  const takenElsewhere = (f: string): boolean => (elsewhere.get(f) ?? []).some(moreSpecific);
  return { right: files.some((f) => covered.has(f)) && files.every((f) => covered.has(f) || takenElsewhere(f)), exact: false };
}

/** Hide links of `kinds` per `mode`, run suggestLinks and score its top-1 / top-3 against the hidden links. Pure. */
export function evaluateSuggestions(plan: Plan, code: SuggestCode, opts: { kinds?: string[]; mode?: EvalMode; weights?: Partial<SuggestWeights> } = {}): EvalReport {
  const kinds = opts.kinds ?? DEFAULT_SUGGEST_KINDS;
  const mode = opts.mode ?? 'kind';
  const idx = indexCode(code);
  const pi = indexPlan(plan);
  const check = { filesOf: (t: string) => filesOf(idx, t) };
  const rows = new Map<string, EvalRow>();
  const misses: EvalReport['misses'] = [];
  const strip = (keep: (e: PlanElement) => boolean): Plan => ({ ...plan, elements: plan.elements.map((e) => (keep(e) ? e : { ...e, links: [] })) });

  // file -> link targets covering it, per structure element (from the real plan)
  const linksOver = new Map<string, { id: string; target: string }[]>();
  for (const e of plan.elements) {
    if (!STRUCTURE_KINDS.includes(e.kind)) continue;
    for (const l of e.links) {
      const t = linkTarget(l);
      for (const f of filesOf(idx, t)) (linksOver.get(f) ?? linksOver.set(f, []).get(f)!).push({ id: e.id, target: t });
    }
  }
  const elsewhereOf = (id: string): Map<string, string[]> => {
    const m = new Map<string, string[]>();
    for (const [f, list] of linksOver) {
      const ts = list.filter((x) => !isWithin(x.id, id) && !isWithin(id, x.id)).map((x) => x.target);
      if (ts.length > 0) m.set(f, ts);
    }
    return m;
  };

  const score = (el: PlanElement, s: LinkSuggestion | undefined): void => {
    const hidden = el.links.map(linkTarget);
    const elsewhere = STRUCTURE_KINDS.includes(el.kind) ? elsewhereOf(el.id) : new Map<string, string[]>();
    const row = rows.get(el.kind) ?? { kind: el.kind, elements: 0, top1: 0, top3: 0, exact1: 0 };
    rows.set(el.kind, row);
    row.elements++;
    const got = (s?.candidates ?? []).map((c) => c.path);
    const marks = got.slice(0, 3).map((g) => rightLink(check, g, hidden, elsewhere));
    if (marks[0]?.right) row.top1++; else misses.push({ id: el.id, kind: el.kind, hidden, got });
    if (marks[0]?.exact) row.exact1++;
    if (marks.some((m) => m.right)) row.top3++;
  };

  // only elements whose links point at scanned code can be found again
  const testable = (e: PlanElement): boolean => kinds.includes(e.kind) && e.links.some((l) => filesOf(idx, linkTarget(l)).length > 0);
  for (const kind of kinds) {
    const els = plan.elements.filter((e) => e.kind === kind && testable(e));
    if (els.length === 0) continue;
    if (mode === 'one') {
      for (const el of els) {
        const [s] = suggestLinks(strip((e) => e.id !== el.id), code, { targets: [el.id], weights: opts.weights });
        score(el, s);
      }
      continue;
    }
    const hiddenIds = new Set(els.map((e) => e.id));
    const hide = mode === 'deep'
      ? (e: PlanElement): boolean => [...hiddenIds].some((h) => isWithin(e.id, h))
      : (e: PlanElement): boolean => hiddenIds.has(e.id);
    const got = new Map(suggestLinks(strip((e) => !hide(e)), code, { targets: [...hiddenIds], weights: opts.weights }).map((s) => [s.id, s]));
    for (const el of els) score(el, got.get(el.id));
  }
  const list = [...rows.values()];
  const total = list.reduce((t, r) => ({ ...t, elements: t.elements + r.elements, top1: t.top1 + r.top1, top3: t.top3 + r.top3, exact1: t.exact1 + r.exact1 }), { kind: '*', elements: 0, top1: 0, top3: 0, exact1: 0 });
  return { mode, rows: list, total, misses };
}
