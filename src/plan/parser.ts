import * as fs from 'fs';
import * as path from 'path';
import { tokenize, Token } from './lexer';
import { parseLink } from './links';
import { canonicalKind } from './renames';
import type { PlanElement, PlanRelation, PlanExtend, ParseIssue, Plan } from '../types';
import { log } from '../log';

const TAG = 'c4parser';

interface P {
  tokens: Token[];
  pos: number;
  file: string;
  issues: ParseIssue[];
  depth: number;   // open model, extend and element-body blocks (b720: capped at MAX_DEPTH)
  extends: PlanExtend[];   // b727: every extend block read, in text order
}

function init(tokens: Token[], file: string): P {
  return { tokens, pos: 0, file, issues: [], depth: 0, extends: [] };
}

function cur(p: P): Token {
  return p.pos < p.tokens.length ? p.tokens[p.pos] : p.tokens[p.tokens.length - 1];
}

function next(p: P): Token {
  const t = cur(p);
  if (t.type !== 'eof') p.pos++;
  return t;
}

function expect(p: P, type: string): boolean {
  if (cur(p).type !== type) return false;
  next(p);
  return true;
}

function issue(p: P, line: number, msg: string): void {
  p.issues.push({ file: p.file, line, message: msg });
}

/**
 * Skip the rest of the current line. b1213: when the line opens more `{` than it closes (`style {`, `junk x = y 'Y' {`),
 * the block goes too, to its balanced `}`; before, only the line went and the block's `}` closed the enclosing element,
 * so later lines landed in the wrong parent. The edit walker in editMeta.ts (walk, skipLine) skips the same tokens.
 * Returns the line of the block's `}` (the last line skipped) when a block was skipped, else null.
 */
function skipLine(p: P): number | null {
  const ln = cur(p).line;
  let d = 0;
  while (cur(p).type !== 'eof' && cur(p).line === ln) {
    const t = next(p);
    if (t.type === 'lbrace') d++;
    else if (t.type === 'rbrace' && d > 0) d--;
  }
  if (d === 0) return null;
  skipBalanced(p, d);
  return p.tokens[p.pos - 1].line;
}

function skipBalanced(p: P, depth = 1): void {
  const open = p.tokens[p.pos - 1].line;   // every caller has just read the { (skipLine: the last token of its line)
  let d = depth;
  while (cur(p).type !== 'eof' && d > 0) {
    if (cur(p).type === 'lbrace') d++;
    else if (cur(p).type === 'rbrace') d--;
    if (d > 0) next(p);
  }
  if (d === 0) next(p);
  else issue(p, cur(p).line, `unclosed { (opened at line ${open})`);   // b716: the end of the file came first
}

/** b718: read the `}` of a block opened at line `open`; without it, the issue `expected } (opened at line N)`. */
function closeBrace(p: P, open: number): boolean {
  if (expect(p, 'rbrace')) return true;
  issue(p, cur(p).line, `expected } (opened at line ${open})`);
  return false;
}

/** Deepest nesting of blocks (model, extend, element bodies) a file may have (b720). */
const MAX_DEPTH = 500;

/**
 * b720: a block one level past MAX_DEPTH (its { just read, opened at `line`) is reported and skipped whole, so a very
 * deep file reads on instead of overflowing the stack. True when the block was skipped.
 */
function tooDeep(p: P, line: number): boolean {
  if (p.depth < MAX_DEPTH) return false;
  issue(p, line, `nesting deeper than ${MAX_DEPTH} levels (line ${line})`);
  skipBalanced(p);
  return true;
}

function addRel(p: P, from: string, to: string, ln: number, label: string | null, rels: PlanRelation[]): void {
  rels.push({ from, to, label, source: { file: p.file, line: ln } });
  log(TAG, `relation`, { from, to });
}

/**
 * b1106: append every item of `from` to `to`. Not `to.push(...from)`: a spread passes each item as an argument, and
 * more than about 120,000 (one big plan) overflow the engine's call stack.
 */
function pushAll<T>(to: T[], from: readonly T[]): void {
  for (const x of from) to.push(x);
}

/** b727: keep the target of an `extend` (its word at line `ln`), so check can report one that is no plan element. */
function addExtend(p: P, fqn: string, ln: number): void {
  p.extends.push({ fqn, source: { file: p.file, line: ln } });
  log(TAG, `extend`, { fqn, line: ln });
}

function addElem(p: P, id: string, idLn: number, parent: string | null, els: PlanElement[], rels: PlanRelation[]): void {
  const kind = canonicalKind(cur(p).value);   // b456: an old kind word (layer) reads as the current one (subregion)
  next(p);
  if (cur(p).type !== 'string') {
    issue(p, cur(p).line, `expected title`);
    skipLine(p);
    return;
  }
  const title = cur(p).value;
  next(p);
  let desc: string | null = null;
  if (cur(p).type === 'string') {
    desc = cur(p).value;
    next(p);
  }

  const fqn = parent ? `${parent}.${id}` : id;
  const elem: PlanElement = {
    id: fqn,
    kind,
    title,
    description: desc,
    technology: null,
    links: [],
    metadata: {},
    parent,
    source: { file: p.file, line: idLn },
  };

  els.push(elem);
  log(TAG, `element`, { id: fqn, kind });

  if (cur(p).type === 'lbrace') {
    const open = cur(p).line;
    next(p);
    if (!tooDeep(p, open)) {
      p.depth++;
      parseBody(p, fqn, elem, els, rels);
      p.depth--;
      const end = cur(p).line;
      if (closeBrace(p, open)) elem.source.endLine = Math.max(idLn, end);   // closing-brace line
    }
  }
  // No body, unterminated or skipped body: fall back to the last token consumed (never before the identifier line).
  if (elem.source.endLine === undefined) {
    elem.source.endLine = Math.max(idLn, p.pos > 0 ? p.tokens[p.pos - 1].line : idLn);
  }
  log(TAG, `element end`, { id: fqn, line: idLn, endLine: elem.source.endLine });
}

/**
 * b1104: skip a `specification { ... }` block (its { just read) as skipBalanced does, but a `model { }` or `extend x { }`
 * block inside it (a brace moved by an edit) gives an issue: its elements are not read, and without the issue the whole
 * model was lost with 0 issues. A kind named `model` (`element model { }`) is no such block: there a word comes first.
 */
function skipSpecification(p: P): void {
  const open = p.tokens[p.pos - 1].line;
  const start = p.pos;
  const before = p.issues.length;
  skipBalanced(p);
  if (p.issues.length > before) return;   // unclosed: b716 already reports it (the model after it is in the block)
  for (let i = start; i < p.pos; i++) {
    const t = p.tokens[i];
    if (t.type !== 'ident' || (t.value !== 'model' && t.value !== 'extend')) continue;
    const prev = p.tokens[i - 1];
    if (prev.type === 'ident' && prev.line === t.line) continue;   // `element model {`: a kind name
    const brace = t.value === 'model' ? p.tokens[i + 1] : p.tokens[i + 2];
    if (brace?.type !== 'lbrace') continue;
    issue(p, t.line, `${t.value} block inside specification (opened at line ${open}): its elements are not read; close the specification block first`);
  }
}

export function parseC4(text: string, file: string): {
  elements: PlanElement[];
  relations: PlanRelation[];
  issues: ParseIssue[];
  extends: PlanExtend[];
} {
  // b719 (PS-3.1): one leading byte order mark is not part of the plan; the file reads as if it had none.
  const { tokens, errors } = tokenize(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  const p = init(tokens, file);
  errors.forEach(e => issue(p, e.line, e.message));

  const elements: PlanElement[] = [];
  const relations: PlanRelation[] = [];

  log(TAG, `parsing ${file}`, { tokens: tokens.length });

  while (cur(p).type !== 'eof') {
    if (cur(p).type !== 'ident') {
      issue(p, cur(p).line, `unexpected ${cur(p).type}`);
      skipLine(p);
      continue;
    }

    const kw = cur(p).value;

    if (kw === 'specification' || kw === 'views') {
      next(p);
      if (expect(p, 'lbrace')) (kw === 'specification' ? skipSpecification : skipBalanced)(p);   // b1104
      continue;
    }

    if (kw === 'model') {
      next(p);
      if (expect(p, 'lbrace')) {
        const { els, rels } = parseTop(p, null);
        pushAll(elements, els);
        pushAll(relations, rels);
      }
      continue;
    }

    if (kw === 'extend') {
      const ln = cur(p).line;
      next(p);
      const fqnTok = cur(p);
      if (fqnTok.type !== 'ident') {
        issue(p, ln, `expected fqn`);
        skipLine(p);
        continue;
      }
      const fqn = fqnTok.value;
      next(p);
      addExtend(p, fqn, ln);
      if (expect(p, 'lbrace')) {
        const { els, rels } = parseTop(p, fqn);
        pushAll(elements, els);
        pushAll(relations, rels);
      }
      continue;
    }

    issue(p, cur(p).line, `unexpected keyword`);
    skipLine(p);
  }

  log(TAG, `parsed ${file}`, { elements: elements.length, relations: relations.length, issues: p.issues.length });
  return { elements, relations, issues: p.issues, extends: p.extends };
}

/**
 * b1103: a word (`id`, line `idLn`) followed on its line by more tokens, none of them `=` or `->` right after it. The
 * line is skipped as before (tolerant reading, b178; the edit walker in editMeta.ts skips it the same way), but a
 * skipped line that still looks like a declaration gives an issue instead of losing the element without a word: a stray
 * word before it (`junk web = container 'Web'`: an `=` or `->` later on the line) or a missing `=` (`db container 'Db'`:
 * a word, then a title).
 */
function skipOddLine(p: P, id: string, idLn: number): void {
  const rest: Token[] = [];
  for (let i = p.pos; i < p.tokens.length && p.tokens[i].type !== 'eof' && p.tokens[i].line === idLn; i++) rest.push(p.tokens[i]);
  if (id === 'model' && rest.length === 1 && rest[0].type === 'lbrace') {
    // b1213: `model {` inside a block is a missing } above it (two generated files run together); its elements are read
    // into the enclosing block as before (only that line is skipped), now with an issue.
    issue(p, idLn, `model block inside another block (a } is missing above it): its elements are read into the enclosing block`);
    next(p);
    return;
  }
  let reported = true;
  if (rest.some(t => t.type === 'equals' || t.type === 'arrow')) issue(p, idLn, `stray word '${id}': expected = or -> after it`);
  else if (rest[0]?.type === 'ident' && rest[1]?.type === 'string') issue(p, idLn, `expected = after '${id}' (before '${rest[0].value}')`);
  else { reported = false; log(TAG, `skip`, { id }); }
  const before = p.issues.length;
  const end = skipLine(p);
  // b1213: a block the line opens went with it; one issue names its lines, unless the line has its issue already, the
  // block is unclosed (skipBalanced reported that) or it is a LikeC4 `style { }` block, which c4mp does not read.
  if (end !== null && !reported && p.issues.length === before && id !== 'style') {
    issue(p, idLn, `unknown block '${id}' (lines ${idLn}-${end}): skipped`);
  }
}

function parseTop(p: P, parent: string | null): { els: PlanElement[]; rels: PlanRelation[] } {
  const els: PlanElement[] = [];
  const rels: PlanRelation[] = [];
  const open = p.tokens[p.pos - 1].line;   // every caller has just read the { of this model or extend block
  if (tooDeep(p, open)) return { els, rels };
  p.depth++;

  while (cur(p).type !== 'rbrace' && cur(p).type !== 'eof') {
    if (cur(p).type !== 'ident') {
      if (cur(p).type === 'rbrace') break;
      issue(p, cur(p).line, `unexpected ${cur(p).type}`);
      skipLine(p);
      continue;
    }

    const kw = cur(p).value;

    if (kw === 'specification' || kw === 'views') {
      next(p);
      if (expect(p, 'lbrace')) (kw === 'specification' ? skipSpecification : skipBalanced)(p);   // b1104
      continue;
    }

    if (kw === 'extend') {
      const ln = cur(p).line;
      next(p);
      if (cur(p).type !== 'ident') {
        issue(p, ln, `expected fqn`);
        skipLine(p);
        continue;
      }
      const fqn = cur(p).value;
      next(p);
      addExtend(p, fqn, ln);
      if (expect(p, 'lbrace')) {
        const { els: subEls, rels: subRels } = parseTop(p, fqn);
        pushAll(els, subEls);
        pushAll(rels, subRels);
      }
      continue;
    }

    const id = kw;
    const idLn = cur(p).line;
    next(p);

    if (cur(p).type === 'equals') {
      next(p);
      if (cur(p).type !== 'ident') {
        issue(p, cur(p).line, `expected kind`);
        skipLine(p);
        continue;
      }
      addElem(p, id, idLn, parent, els, rels);
    } else if (cur(p).type === 'arrow') {
      next(p);
      if (cur(p).type !== 'ident') {
        issue(p, cur(p).line, `expected target`);
        skipLine(p);
        continue;
      }
      const to = cur(p).value;
      next(p);
      let label: string | null = null;
      if (cur(p).type === 'string') {
        label = cur(p).value;
        next(p);
      }
      if (expect(p, 'lbrace')) skipBalanced(p);
      addRel(p, id, to, idLn, label, rels);
    } else if (cur(p).line !== idLn) {
      // b178 (PS-3.18): a lone word on its line; report it and go on with the next line (skipLine here would drop that line).
      issue(p, idLn, `stray word '${id}': expected = or -> after it`);
    } else {
      skipOddLine(p, id, idLn);   // b1103
    }
  }

  p.depth--;
  closeBrace(p, open);   // b718: a model or extend block that the end of the file cuts off is reported
  return { els, rels };
}

function parseBody(p: P, fqn: string, elem: PlanElement, els: PlanElement[], rels: PlanRelation[]): void {
  while (cur(p).type !== 'rbrace' && cur(p).type !== 'eof') {
    if (cur(p).type !== 'ident') {
      if (cur(p).type === 'arrow') {
        const ln = cur(p).line;
        next(p);
        if (cur(p).type !== 'ident') {
          issue(p, cur(p).line, `expected target`);
          skipLine(p);
          continue;
        }
        const to = cur(p).value;
        next(p);
        let label: string | null = null;
        if (cur(p).type === 'string') {
          label = cur(p).value;
          next(p);
        }
        if (expect(p, 'lbrace')) skipBalanced(p);
        addRel(p, fqn, to, ln, label, rels);
        continue;
      }
      if (cur(p).type === 'rbrace') break;
      issue(p, cur(p).line, `unexpected ${cur(p).type}`);
      skipLine(p);
      continue;
    }

    const kw = cur(p).value;

    if (kw === 'technology' || kw === 'description' || kw === 'title') {
      next(p);
      if (cur(p).type === 'string') {
        if (kw === 'technology') elem.technology = cur(p).value;
        else if (kw === 'description') elem.description = cur(p).value;
        else elem.title = cur(p).value;
        next(p);
      } else {
        issue(p, cur(p).line, `expected value`);
        skipLine(p);
      }
      continue;
    }

    if (kw === 'link') {
      next(p);
      if (cur(p).type === 'word' || cur(p).type === 'ident' || cur(p).type === 'string') {
        const linkRaw = cur(p).value;
        next(p);
        let linkTitle: string | null = null;
        if (cur(p).type === 'string') {
          linkTitle = cur(p).value;
          next(p);
        }
        const link = parseLink(linkRaw, p.file, linkTitle);
        elem.links.push(link);
        log(TAG, `link`, { element: fqn, raw: linkRaw });
      } else {
        issue(p, cur(p).line, `expected value`);
        skipLine(p);
      }
      continue;
    }

    if (kw === 'metadata') {
      next(p);
      if (expect(p, 'lbrace')) {
        const open = p.tokens[p.pos - 1].line;
        while (cur(p).type !== 'rbrace' && cur(p).type !== 'eof') {
          if (cur(p).type !== 'ident') {
            skipLine(p);
            continue;
          }
          const key = cur(p).value;
          next(p);
          if (cur(p).type === 'string') {
            elem.metadata[key] = cur(p).value;
            next(p);
          } else {
            issue(p, cur(p).line, 'metadata value must be quoted (key ' + key + ')');
            skipLine(p);
          }
        }
        closeBrace(p, open);
      }
      continue;
    }

    if (kw === 'specification' || kw === 'views') {
      next(p);
      if (expect(p, 'lbrace')) (kw === 'specification' ? skipSpecification : skipBalanced)(p);   // b1104
      continue;
    }

    if (kw === 'extend') {
      const ln = cur(p).line;
      next(p);
      if (cur(p).type !== 'ident') {
        issue(p, ln, `expected fqn`);
        skipLine(p);
        continue;
      }
      const extFqn = cur(p).value;
      next(p);
      addExtend(p, extFqn, ln);
      if (expect(p, 'lbrace')) {
        const { els: subEls, rels: subRels } = parseTop(p, extFqn);
        pushAll(els, subEls);
        pushAll(rels, subRels);
      }
      continue;
    }

    // Phase 26 (T26-13, D16): `test 'name' { [case '<id>'] }`; only when a string follows, so `test = component 'T'` stays an element.
    if (kw === 'test' && p.tokens[p.pos + 1]?.type === 'string') {
      parseTest(p, elem);
      continue;
    }

    // Nested element or relation
    const id = kw;
    const idLn = cur(p).line;
    next(p);

    if (cur(p).type === 'equals') {
      next(p);
      if (cur(p).type !== 'ident') {
        issue(p, cur(p).line, `expected kind`);
        skipLine(p);
        continue;
      }
      addElem(p, id, idLn, fqn, els, rels);
    } else if (cur(p).type === 'arrow') {
      next(p);
      if (cur(p).type !== 'ident') {
        issue(p, cur(p).line, `expected target`);
        skipLine(p);
        continue;
      }
      const to = cur(p).value;
      next(p);
      let label: string | null = null;
      if (cur(p).type === 'string') {
        label = cur(p).value;
        next(p);
      }
      if (expect(p, 'lbrace')) skipBalanced(p);
      addRel(p, id, to, idLn, label, rels);
    } else if (cur(p).line !== idLn) {
      // b178 (PS-3.18): same rule as parseTop.
      issue(p, idLn, `stray word '${id}': expected = or -> after it`);
    } else {
      skipOddLine(p, id, idLn);   // b1103
    }
  }
}

/**
 * A `test` block (D16) on `elem`: `test 'name'`, optional `{`, optional `case '<id>'`, `}`. The block may span lines (a
 * 1.5 reader accepts both; writers emit one line, A6). Issues: a second case, any other token inside (skipped to the `}`).
 */
function parseTest(p: P, elem: PlanElement): void {
  const line = next(p).line;   // 'test'
  const name = next(p).value;  // the string (checked by the caller)
  let caseId: string | null = null;
  let endLine = line;
  if (cur(p).type === 'lbrace') {
    const open = next(p).line;
    while (cur(p).type !== 'rbrace' && cur(p).type !== 'eof') {
      const t = cur(p);
      if (t.type === 'ident' && t.value === 'case' && p.tokens[p.pos + 1]?.type === 'string') {
        next(p);
        const value = next(p).value;
        if (caseId !== null) issue(p, t.line, `test block takes one case`);
        else caseId = value;
        continue;
      }
      issue(p, t.line, `unexpected ${t.type === 'ident' || t.type === 'word' ? `'${t.value}'` : t.type} in test block`);
      if (t.type === 'lbrace') { next(p); skipBalanced(p); continue; }
      next(p);
    }
    const end = cur(p).line;
    if (closeBrace(p, open)) endLine = end;
  }
  (elem.tests ??= []).push({ name, case: caseId, source: { file: p.file, line, endLine } });
  log(TAG, `test`, { element: elem.id, name, case: caseId });
}

export function parsePlan(repoRoot: string, files: string[]): Plan {
  const issues: ParseIssue[] = [];
  const fileList = [...files].sort();
  const texts = new Map<string, string>();

  for (const file of fileList) {
    const fp = path.join(repoRoot, file);
    try {
      texts.set(file, fs.readFileSync(fp, 'utf-8'));
    } catch (e) {
      issues.push({ file, line: 0, message: `read failed: ${(e as Error).message}` });
    }
  }

  const plan = parsePlanTexts(repoRoot, texts);
  // Keep the per-file order of issues (a read failure sits where that file would have been).
  const order = new Map(fileList.map((f, i) => [f, i]));
  const merged = [...issues, ...plan.issues].sort((a, b) => (order.get(a.file) ?? 0) - (order.get(b.file) ?? 0));
  return { files: fileList, elements: plan.elements, relations: plan.relations, issues: merged, ...(plan.extends ? { extends: plan.extends } : {}) };
}

/**
 * Parse a plan from in-memory file texts (key = repo-relative file). Same result as parsePlan on the same
 * content: files are processed in sorted order, `../` link paths are folded back to repo-relative.
 */
export function parsePlanTexts(repoRoot: string, texts: Map<string, string>): Plan {
  const els: PlanElement[] = [];
  const rels: PlanRelation[] = [];
  const exts: PlanExtend[] = [];
  const issues: ParseIssue[] = [];
  const fileList = [...texts.keys()].sort();

  for (const file of fileList) {
    const text = texts.get(file) as string;

    const res = parseC4(text, file);
    // A plan folder outside repoRoot (e.g. <anchor>/.c4pm/... above the scan target) yields link paths
    // like '../Project/src/x/' after parseLink's purely textual join. Claims, ownership and checks match
    // links as repo-relative strings, so fold such paths back to repo-relative when they land inside repoRoot.
    for (const el of res.elements) {
      for (const link of el.links) {
        if (!link.path.startsWith('../')) continue;
        const rel = path.relative(repoRoot, path.resolve(repoRoot, link.path)).split(path.sep).join('/');
        if (rel === '' || rel.startsWith('..')) continue;
        link.path = link.path.endsWith('/') && !rel.endsWith('/') ? rel + '/' : rel;
      }
    }
    pushAll(els, res.elements);
    pushAll(rels, res.relations);
    pushAll(exts, res.extends);
    pushAll(issues, res.issues);
  }

  els.sort((a, b) => a.id.localeCompare(b.id));

  log(TAG, `parsePlan`, { files: fileList.length, elements: els.length, relations: rels.length, extends: exts.length, issues: issues.length });

  // b727: `extends` only when the plan has one, so a plan without extend blocks is the same object as before.
  return { files: fileList, elements: els, relations: rels, issues, ...(exts.length ? { extends: exts } : {}) };
}
