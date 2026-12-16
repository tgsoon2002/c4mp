import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { EditError } from '../src/edit/errors';
import { parseErrorCount } from '../src/edit/parseCheck';
import { commitCodeAndPlan, commitCodeEdit, planCodeEdit, readFileOutline, runCodeEdit, uncommittedNotes } from '../src/services/codeEdit';
import type { CodeEditRequest, PlanCommit, PlanWriter } from '../src/services/codeEdit';
import { contentHash, extractParsed } from '../src/parseCache';
import type { FileChange } from '../src/util/fsCommit';
import type { PlanEdit } from '../src/services/planOps';
import { cmdError, failedReport } from '../src/services/planState';
import type { PlanState, WriteReport } from '../src/services/planState';
import { makeRepo as makePlanRepo, writeSource } from './helpers/planEditHarness';
import { tmpDir } from './helpers/tmp';
import { gitInit } from './helpers/gitRepo';

// Phase 32 (ED-2, ED-3): the code edit service, in process, on a temp repo.

const A_TS = [
  "import { x } from './x';",
  '',
  '/** Adds. */',
  'export function add(a: number, b: number): number {',
  '  return a + b;',
  '}',
  '',
  'export class Box {',
  '  open(): void {}',
  '}',
  '',
  'export function sub(a: number, b: number): number {',
  '  return a - b;',
  '}',
  '',
].join('\n');

/** A_TS with lines `from`..`to` (1-based, inclusive) replaced by `lines`. */
function withLines(from: number, to: number, lines: string[]): string {
  const all = A_TS.split('\n');
  all.splice(from - 1, to - from + 1, ...lines);
  return all.join('\n');
}

const gitEnv = (date: string) => ({ ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });

function git(repo: string, args: string[], date = '2026-01-01T10:00:00Z'): void {
  execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore', env: gitEnv(date) });
}

const makeRepo = (prefix: string): string => gitInit(tmpDir(prefix));

/** The EditError code `fn` throws (undefined when it does not throw one). */
function editErrorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof EditError) return e.code;
    throw e;
  }
  return undefined;
}

describe('code edit service (ED-2)', () => {
  let dir: string;
  const file = () => path.join(dir, 'a.ts');
  const read = () => fs.readFileSync(file(), 'utf8');

  beforeEach(() => {
    dir = tmpDir('c4pm-ce-');
    fs.writeFileSync(file(), A_TS);
  });

  const NEW_ADD = 'export function add(a: number, b: number): number {\n  return b + a;\n}\n';
  it.each<[string, CodeEditRequest, string]>([
    ['replace keeps the doc comment', { op: 'replace', target: 'a.ts#add', text: NEW_ADD },
      withLines(4, 6, ['export function add(a: number, b: number): number {', '  return b + a;', '}'])],
    ['insert --after', { op: 'insert', target: 'a.ts#add', where: 'after', text: '\nexport const z = 1;\n' },
      withLines(7, 6, ['', 'export const z = 1;'])],
    ['insert --before goes above the doc comment', { op: 'insert', target: 'a.ts#add', where: 'before', text: 'export const z = 1;\n\n' },
      withLines(3, 2, ['export const z = 1;', ''])],
    ['insert --into a class', { op: 'insert', target: 'a.ts#Box', where: 'into', text: '  close(): void {}\n' },
      withLines(10, 9, ['  close(): void {}'])],
    ['replace a method', { op: 'replace', target: 'a.ts#Box.open', text: '  open(): boolean { return true; }' },
      withLines(9, 9, ['  open(): boolean { return true; }'])],
    ['remove takes the doc comment and one of the two blank lines', { op: 'remove', target: 'a.ts#add' },
      withLines(3, 7, [])],
    ['remove the last function (the blank line above goes: one final newline)', { op: 'remove', target: 'a.ts#sub' },
      withLines(11, 14, [])],
    ['remove the only method of a class', { op: 'remove', target: 'a.ts#Box.open' },
      withLines(9, 9, [])],
  ])('%s: dry run writes nothing, yes writes', (_label, req, expected) => {
    const dry = runCodeEdit(dir, {}, req, {});
    expect(dry).toMatchObject({ ok: true, dryRun: true, written: false, error: null, command: `edit ${req.op}` });
    expect(dry.files).toHaveLength(1);
    expect(dry.files[0].file).toBe('a.ts');
    expect(dry.files[0].diff).toContain('--- a/a.ts');
    expect(read()).toBe(A_TS);

    const done = runCodeEdit(dir, {}, req, { yes: true });
    expect(done).toMatchObject({ ok: true, dryRun: false, written: true, error: null });
    expect(read()).toBe(expected);
  });

  it('a replacement that adds parse errors is refused (parse-worse) and writes nothing', () => {
    const r = runCodeEdit(dir, {}, { op: 'replace', target: 'a.ts#add', text: 'export function add( {\n' }, { yes: true });
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('parse-worse');
    expect(r.written).toBe(false);
    expect(read()).toBe(A_TS);
  });

  it('a file changed between plan and commit is refused (changed) and keeps the other text', () => {
    const plan = planCodeEdit(dir, {}, { op: 'remove', target: 'a.ts#sub' });
    const other = A_TS + '// someone else\n';
    fs.writeFileSync(file(), other);
    const r = commitCodeEdit(plan);
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('changed');
    expect(read()).toBe(other);
  });

  it.each<[string, string, string]>([
    ['outside the repo', '../x.ts#f', 'invalid'],
    ['no #name', 'a.ts', 'invalid'],
    ['a line range', 'a.ts#L4-L6', 'invalid'],
    ['an unknown name', 'a.ts#nope', 'not-found'],
    ['a missing file', 'b.ts#f', 'not-found'],
    ['a file of a language not scanned', 'a.py#f', 'invalid'],
  ])('target %s (%s)', (_label, target, code) => {
    expect(editErrorCode(() => planCodeEdit(dir, {}, { op: 'remove', target }))).toBe(code);
    expect(runCodeEdit(dir, {}, { op: 'remove', target }, { yes: true }).error?.code).toBe(code);
    expect(read()).toBe(A_TS);
  });

  it('insert --into a function is refused; insert with no placement is refused', () => {
    expect(editErrorCode(() => planCodeEdit(dir, {}, { op: 'insert', target: 'a.ts#add', where: 'into', text: 'x();' }))).toBe('invalid');
    expect(editErrorCode(() => planCodeEdit(dir, {}, { op: 'insert', target: 'a.ts#add', text: 'x();' }))).toBe('invalid');
  });

  it('b782: a nested function is a target; bare name not-found; --into refused', () => {
    const nTs = 'export function outer(): number {\n  function inner(b: number): number {\n    return b * 2;\n  }\n  return inner(1);\n}\n';
    fs.writeFileSync(path.join(dir, 'n.ts'), nTs);
    const inner = '  function inner(b: number): number { return b; }';
    expect(runCodeEdit(dir, {}, { op: 'replace', target: 'n.ts#outer.inner', text: inner }, { yes: true })).toMatchObject({ ok: true, written: true });
    expect(fs.readFileSync(path.join(dir, 'n.ts'), 'utf8')).toBe(`export function outer(): number {\n${inner}\n  return inner(1);\n}\n`);
    expect(editErrorCode(() => planCodeEdit(dir, {}, { op: 'replace', target: 'n.ts#inner', text: 'x' }))).toBe('not-found');
    expect(editErrorCode(() => planCodeEdit(dir, {}, { op: 'insert', target: 'n.ts#outer.inner', where: 'into', text: 'x();' }))).toBe('invalid');
  });

  it('b681: replace and remove of a value by name write the file and report a diff; insert --into a value is refused (invalid)', () => {
    const vTs = 'export const LIMIT = 5;\n\nexport const H = defineLanguage({\n  a: 1,\n});\n';
    const vFile = path.join(dir, 'v.ts');
    fs.writeFileSync(vFile, vTs);
    const dry = runCodeEdit(dir, {}, { op: 'replace', target: 'v.ts#H', text: 'export const H = 2;' }, {});
    expect(dry).toMatchObject({ ok: true, dryRun: true, written: false });
    expect(dry.files[0].diff).toContain('--- a/v.ts');
    expect(runCodeEdit(dir, {}, { op: 'replace', target: 'v.ts#H', text: 'export const H = 2;' }, { yes: true })).toMatchObject({ ok: true, written: true });
    expect(fs.readFileSync(vFile, 'utf8')).toBe('export const LIMIT = 5;\n\nexport const H = 2;\n');
    expect(runCodeEdit(dir, {}, { op: 'remove', target: 'v.ts#H' }, { yes: true })).toMatchObject({ ok: true, written: true });
    expect(fs.readFileSync(vFile, 'utf8')).toBe('export const LIMIT = 5;\n');
    expect(runCodeEdit(dir, {}, { op: 'insert', target: 'v.ts#LIMIT', where: 'after', text: 'export const Z = 1;\n' }, { yes: true })).toMatchObject({ ok: true, written: true });
    expect(fs.readFileSync(vFile, 'utf8')).toBe('export const LIMIT = 5;\n\nexport const Z = 1;\n');
    expect(editErrorCode(() => planCodeEdit(dir, {}, { op: 'insert', target: 'v.ts#LIMIT', where: 'into', text: 'x();' }))).toBe('invalid');
  });

  it('b681: an edit that breaks the value\'s syntax is refused parse-worse (D6)', () => {
    fs.writeFileSync(path.join(dir, 'v.ts'), 'export const LIMIT = 5;\n');
    const r = runCodeEdit(dir, {}, { op: 'replace', target: 'v.ts#LIMIT', text: 'export const LIMIT = ;;( {' }, { yes: true });
    expect(r.error?.code).toBe('parse-worse');
    expect(r.written).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'v.ts'), 'utf8')).toBe('export const LIMIT = 5;\n');
  });

  it('remove the last function of a file with no final newline: still none, no blank line left', () => {
    fs.writeFileSync(file(), A_TS.replace(/\n$/, ''));
    runCodeEdit(dir, {}, { op: 'remove', target: 'a.ts#sub' }, { yes: true });
    expect(read()).toBe(withLines(11, 14, []).replace(/\n$/, ''));
  });

  it('CRLF file: the edit keeps \\r\\n', () => {
    fs.writeFileSync(file(), A_TS.replace(/\n/g, '\r\n'));
    runCodeEdit(dir, {}, { op: 'replace', target: 'a.ts#Box.open', text: '  open(): boolean { return true; }\n' }, { yes: true });
    expect(read()).toBe(withLines(9, 9, ['  open(): boolean { return true; }']).replace(/\n/g, '\r\n'));
  });

  const Z = 'export const z = 1;\n';
  it.each<[string, CodeEditRequest, string]>([
    ['b907: insert --after puts exactly one blank line above the new function', { op: 'insert', target: 'a.ts#add', where: 'after', text: Z },
      withLines(7, 6, ['', 'export const z = 1;'])],
    ['b907: a leading/trailing blank line in the text does not double up', { op: 'insert', target: 'a.ts#add', where: 'after', text: `\n${Z}\n` },
      withLines(7, 6, ['', 'export const z = 1;'])],
    ['b907: insert --after the last method of a class keeps the closing brace tight', { op: 'insert', target: 'a.ts#Box.open', where: 'after', text: '  close(): void {}\n' },
      withLines(10, 9, ['', '  close(): void {}'])],
    ['b907: insert --before leaves one blank line below the new text', { op: 'insert', target: 'a.ts#sub', where: 'before', text: Z },
      withLines(12, 11, ['export const z = 1;', ''])],
    ['b907: insert --before the first method of a class keeps the opening line tight', { op: 'insert', target: 'a.ts#Box.open', where: 'before', text: '  close(): void {}\n' },
      withLines(9, 8, ['  close(): void {}', ''])],
  ])('%s', (_label, req, expected) => {
    expect(runCodeEdit(dir, {}, req, { yes: true })).toMatchObject({ ok: true, written: true });
    expect(read()).toBe(expected);
  });

  it('b907: insert --after in a CRLF file keeps \\r\\n, one blank line', () => {
    fs.writeFileSync(file(), A_TS.replace(/\n/g, '\r\n'));
    runCodeEdit(dir, {}, { op: 'insert', target: 'a.ts#add', where: 'after', text: Z }, { yes: true });
    expect(read()).toBe(withLines(7, 6, ['', 'export const z = 1;']).replace(/\n/g, '\r\n'));
  });

  it('D4: a file with uncommitted changes gets a note; a clean one does not', () => {
    const repo = makeRepo('c4pm-ce-git-');
    fs.writeFileSync(path.join(repo, 'a.ts'), A_TS);
    git(repo, ['add', '.']);
    git(repo, ['commit', '-m', 'one']);
    expect(planCodeEdit(repo, {}, { op: 'remove', target: 'a.ts#sub' }).report.notes).toEqual([]);
    fs.appendFileSync(path.join(repo, 'a.ts'), '// more\n');
    expect(planCodeEdit(repo, {}, { op: 'remove', target: 'a.ts#sub' }).report.notes).toEqual(['a.ts has uncommitted changes']);
  });
});

describe('test edit service (ED-3): test-case targets and the plan in step (D7)', () => {
  const A_TEST = [
    "describe('suite', () => {",
    "  it('one', () => {",
    '    expect(1).toBe(1);',
    '  });',
    '',
    "  it('two', () => expect(2).toBe(2));",
    '',
    "  it('three', () => expect(3).toBe(3));",
    '',
    "  it.each(['a', 'b'])('takes %s', (x) => {",
    '    expect(x).toBeTruthy();',
    '  });',
    '});',
    '',
  ].join('\n');
  const CASE = (name: string) => `test/a.test.ts#suite › ${name}`;
  const PLAN = [
    'model {',
    "  app = system 'App' {",
    "    api = container 'Api' {",
    "      core = component 'Core' {",
    `        test 'first' { case '${CASE('one')}' }`,
    `        test 'each' { case '${CASE('takes %s')}' }`,
    `        test 'two here' { case '${CASE('two')}' }`,
    '      }',
    "      other = component 'Other' {",
    `        test 'two there' { case '${CASE('two')}' }`,
    '      }',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n');
  let repo: ReturnType<typeof makePlanRepo>;
  const code = () => fs.readFileSync(path.join(repo.root, 'test/a.test.ts'), 'utf8');
  const planText = () => fs.readFileSync(repo.files['a.c4'], 'utf8');
  /** A_TEST with lines `from`..`to` (1-based, inclusive) replaced by `lines`. */
  const testWith = (from: number, to: number, lines: string[]): string => {
    const all = A_TEST.split('\n');
    all.splice(from - 1, to - from + 1, ...lines);
    return all.join('\n');
  };
  const planWithout = (block: string): string => PLAN.split('\n').filter(l => !l.includes(`test '${block}'`)).join('\n');

  beforeEach(() => {
    repo = makePlanRepo('c4pm-ce3-', { 'a.c4': PLAN });
    writeSource(repo.root, repo.planDir, 'test/a.test.ts', A_TEST);
  });

  it.each<[string, string, string, number, number, string]>([
    ['a case of several lines (and the blank line after it: first in its block)', 'one', 'first', 2, 5, ''],
    ['an it.each case named by its %s template (and the blank line above it: last in its block)', 'takes %s', 'each', 9, 12, ''],
    ['a case named in the ASCII form describe > it', 'one', 'first', 2, 5, 'suite > one'],
  ])('remove %s: the whole it(...) statement and the plan test block naming it go', (_label, name, block, from, to, ascii) => {
    const target = ascii ? `test/a.test.ts#${ascii}` : CASE(name);
    const dry = runCodeEdit(repo.root, {}, { op: 'remove', target }, {});
    expect(dry).toMatchObject({ ok: true, dryRun: true, written: false, error: null });
    expect(dry.files.map(f => f.file)).toEqual(['test/a.test.ts', expect.stringMatching(/a\.c4$/)]);
    expect(dry.files[1].diff).toContain(`-        test '${block}'`);
    expect(dry.notes).toContain(`the plan test block '${block}' of app.api.core names this case: it is removed too`);
    expect([code(), planText()]).toEqual([A_TEST, PLAN]);   // a dry run writes nothing

    const done = runCodeEdit(repo.root, {}, { op: 'remove', target }, { yes: true });
    expect(done).toMatchObject({ ok: true, dryRun: false, written: true, error: null });
    expect(code()).toBe(testWith(from, to, []));
    expect(planText()).toBe(planWithout(block));
  });

  it('remove a case that no plan block names: code only', () => {
    const done = runCodeEdit(repo.root, {}, { op: 'remove', target: CASE('three') }, { yes: true });
    expect(done).toMatchObject({ ok: true, written: true });
    expect(done.files).toHaveLength(1);
    expect(code()).toBe(testWith(8, 9, []));
    expect(planText()).toBe(PLAN);
  });

  it('replace a case: the whole statement is replaced, the plan is unchanged', () => {
    const text = "  it('one', () => expect(true).toBe(true));\n";
    const done = runCodeEdit(repo.root, {}, { op: 'replace', target: CASE('one'), text }, { yes: true });
    expect(done).toMatchObject({ ok: true, written: true });
    expect(done.files).toHaveLength(1);
    expect(code()).toBe(testWith(2, 4, ["  it('one', () => expect(true).toBe(true));"]));
    expect(planText()).toBe(PLAN);
  });

  it.each<[string, CodeEditRequest, string]>([
    ['--into a describe: above its closing line', { op: 'insert', target: 'test/a.test.ts#suite', where: 'into', text: "\n  it('four', () => {});\n" },
      testWith(13, 12, ['', "  it('four', () => {});"])],
    ['--after a case: below its whole statement', { op: 'insert', target: CASE('one'), where: 'after', text: "  it('1b', () => {});\n" },
      testWith(5, 4, ["  it('1b', () => {});"])],
    ['--before a case: above its whole statement', { op: 'insert', target: CASE('takes %s'), where: 'before', text: "  it('0', () => {});\n" },
      testWith(10, 9, ["  it('0', () => {});"])],
  ])('insert %s; the plan is unchanged', (_label, req, expected) => {
    expect(runCodeEdit(repo.root, {}, req, { yes: true })).toMatchObject({ ok: true, written: true });
    expect(code()).toBe(expected);
    expect(planText()).toBe(PLAN);
  });

  it('insert --into an unknown describe is not-found', () => {
    expect(editErrorCode(() => planCodeEdit(repo.root, {}, { op: 'insert', target: 'test/a.test.ts#nope', where: 'into', text: 'x();' }))).toBe('not-found');
  });

  it('two plan blocks naming the case: ambiguous, neither code nor plan written', () => {
    const r = runCodeEdit(repo.root, {}, { op: 'remove', target: CASE('two') }, { yes: true });
    expect(r).toMatchObject({ ok: false, written: false });
    expect(r.error?.code).toBe('ambiguous');
    expect(r.notes).toEqual(["candidates: app.api.core 'two here', app.api.other 'two there'"]);
    expect([code(), planText()]).toEqual([A_TEST, PLAN]);
  });

  it('a plan write that fails after the code write puts the code back (rolled-back)', () => {
    const plan = planCodeEdit(repo.root, {}, { op: 'remove', target: CASE('one') });
    expect(plan.planSync?.holder).toEqual({ el: 'app.api.core', test: 'first' });
    const r = commitCodeEdit(plan, spec => failedReport(spec.command, spec.opts, cmdError('invalid', 'disk full')));
    expect(r).toMatchObject({ ok: false, written: false });
    expect(r.error?.code).toBe('rolled-back');
    expect(r.error?.message).toContain('invalid: disk full');
    expect([code(), planText()]).toEqual([A_TEST, PLAN]);
  });
});

describe('readFileOutline (T4a, b698): one repo file read and parsed once', () => {
  let dir: string;
  beforeEach(() => {
    dir = tmpDir('c4pm-rfo-');
    fs.writeFileSync(path.join(dir, 'a.ts'), A_TS);
  });

  it('a code file: its text, real path and outline (functions, class, method)', () => {
    const f = readFileOutline(dir, {}, 'a.ts');
    expect(f).toMatchObject({ rel: 'a.ts', absFile: path.join(dir, 'a.ts'), code: A_TS });
    expect(f.handler.id).toBe('typescript');
    expect(f.outline.parseError).toBe(false);
    expect(f.outline.elements.map((e) => e.name)).toEqual(['add', 'Box', 'Box.open', 'sub']);
  });

  it.each<[string, string, string]>([
    ['a missing file', 'b.ts', 'not-found'],
    ['a path outside the repo', '../x.ts', 'invalid'],
    ['a language not scanned', 'a.py', 'invalid'],
  ])('%s is refused (%s)', (_label, rel, code) => {
    expect(editErrorCode(() => readFileOutline(dir, {}, rel))).toBe(code);
  });

  it('a file with a parse error still parses: the error is flagged and the readable functions are listed', () => {
    fs.writeFileSync(path.join(dir, 'a.ts'), A_TS + 'export function broken( {\n');
    const f = readFileOutline(dir, {}, 'a.ts');
    expect(f.outline.parseError).toBe(true);
    expect(parseErrorCount(f.tree)).toBeGreaterThan(0);
    expect(f.outline.elements.map((e) => e.name)).toEqual(expect.arrayContaining(['add', 'Box']));
  });
});

describe('commitCodeAndPlan (b1002): several code files and the plan in one write', () => {
  let dir: string;
  const A = path.join('a.ts');
  const B = path.join('b.ts');
  const text = (rel: string): string => fs.readFileSync(path.join(dir, rel), 'utf8');
  const changes = (): FileChange[] => [
    { path: path.join(dir, A), before: 'a1\n', after: 'a2\n' },
    { path: path.join(dir, B), before: 'b1\n', after: 'b2\n' },
  ];
  const report = (): WriteReport => ({
    ok: true, command: 'edit replace', dryRun: true, written: false, target: null,
    files: [{ file: A, diff: '' }, { file: B, diff: '' }], findings: { new: [], fixed: [] }, notes: [], error: null, headline: 'h',
  });
  const planPart = (write: PlanWriter): PlanCommit => ({ write, state: {} as PlanState, edit: {} as PlanEdit });
  beforeEach(() => {
    dir = tmpDir('c4pm-ccp-');
    fs.writeFileSync(path.join(dir, A), 'a1\n');
    fs.writeFileSync(path.join(dir, B), 'b1\n');
  });

  it('two files: both are written', () => {
    const r = commitCodeAndPlan(changes(), () => null, null, report());
    expect(r).toMatchObject({ ok: true, dryRun: false, written: true });
    expect([text(A), text(B)]).toEqual(['a2\n', 'b2\n']);
  });

  it('the second file changed since it was read: neither is written (changed)', () => {
    fs.writeFileSync(path.join(dir, B), 'b-other\n');
    const r = commitCodeAndPlan(changes(), () => null, null, report());
    expect(r).toMatchObject({ ok: false, written: false });
    expect(r.error).toEqual({ code: 'changed', message: 'b.ts changed on disk since it was read, nothing written' });
    expect([text(A), text(B)]).toEqual(['a1\n', 'b-other\n']);
  });

  it('verify refuses one written text: both are restored (rolled-back)', () => {
    const r = commitCodeAndPlan(changes(), (_file, t) => (t === 'b2\n' ? 'bad text' : null), null, report());
    expect(r).toMatchObject({ ok: false, written: false });
    expect(r.error?.code).toBe('rolled-back');
    expect(r.error?.message).toContain('bad text');
    expect([text(A), text(B)]).toEqual(['a1\n', 'b1\n']);
  });

  it('a plan write that fails puts every code file back (rolled-back)', () => {
    const r = commitCodeAndPlan(changes(), () => null, planPart((s) => failedReport(s.command, s.opts, cmdError('invalid', 'disk full'))), report());
    expect(r).toMatchObject({ ok: false, written: false });
    expect(r.error?.code).toBe('rolled-back');
    expect(r.error?.message).toBe('the plan write failed (invalid: disk full); a.ts, b.ts were put back, nothing written');
    expect([text(A), text(B)]).toEqual(['a1\n', 'b1\n']);
  });
});

describe('uncommittedNotes (b1002)', () => {
  let repo: string;

  it('two files, one dirty: one note, for that file only; none dirty: no notes', () => {
    repo = makeRepo('c4pm-un-git-');
    fs.writeFileSync(path.join(repo, 'a.ts'), A_TS);
    fs.writeFileSync(path.join(repo, 'b.ts'), A_TS);
    git(repo, ['add', '.']);
    git(repo, ['commit', '-m', 'one']);
    expect(uncommittedNotes(repo, ['a.ts', 'b.ts'])).toEqual([]);
    fs.appendFileSync(path.join(repo, 'b.ts'), '// more\n');
    expect(uncommittedNotes(repo, ['a.ts', 'b.ts'])).toEqual(['b.ts has uncommitted changes']);
    expect(uncommittedNotes(repo, [])).toEqual([]);
  });

  it('not a git repo: no notes', () => {
    repo = tmpDir('c4pm-un-plain-');
    fs.writeFileSync(path.join(repo, 'a.ts'), A_TS);
    expect(uncommittedNotes(repo, ['a.ts'])).toEqual([]);
  });
});

describe('contentHash (b1002)', () => {
  it('CRLF and LF text of the same lines hash alike; other text differs; it is the FileOutline.hash of a parsed file', () => {
    expect(contentHash(A_TS.replace(/\n/g, '\r\n'))).toBe(contentHash(A_TS));
    expect(contentHash(A_TS + ' ')).not.toBe(contentHash(A_TS));
    expect(contentHash(A_TS)).toMatch(/^[0-9a-f]{16}$/);
    const dir = tmpDir('c4pm-ch-');
    fs.writeFileSync(path.join(dir, 'a.ts'), A_TS);
    const { handler } = readFileOutline(dir, {}, 'a.ts');
    expect(extractParsed(handler, 'a.ts', A_TS, false).outline.hash).toBe(contentHash(A_TS));
  });
});
