import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadQueryContext } from '../src/query/context';
import { showTarget } from '../src/query/show';
import { searchContent } from '../src/query/search';
import { readFileOutline } from '../src/services/codeEdit';
import { EditError } from '../src/edit/errors';
import type { CodeElement } from '../src/types';

// b742 (stress run 3, b535): a source file whose lines end with a lone \r (old Mac style) is read as if each \r
// were \n: the same elements and line ranges as the \n file, and `show` of one function prints only that function.
// CRLF files read as before. Inputs: the stress run's tracked folders (clean = \n, enc = lone \r).
const INPUTS = path.join(__dirname, '..', '..', 'Document', 'Test Runs', '2026-11-14-Stress3', 'failing', 'b535');

type Row = [string, string, number, number];
const rows = (els: CodeElement[]): Row[] => els.map((e): Row => [e.name, e.kind, e.startLine, e.endLine]);

describe.each([
  ['ts_lone_cr', 'ts', 'typescript'],
  ['py_lone_cr', 'py', 'python'],
])('b742: lone-CR line ends (%s)', (folder, ext, language) => {
  let repo: string;
  let ctx: ReturnType<typeof loadQueryContext>;
  const cli = { languages: [language] };

  beforeAll(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-lone-cr-')));
    const clean = fs.readFileSync(path.join(INPUTS, folder, `clean.${ext}`), 'utf8');
    const enc = fs.readFileSync(path.join(INPUTS, folder, `enc.${ext}`), 'utf8');
    expect(enc).toBe(clean.replace(/\n/g, '\r'));   // the input really is the clean file with lone \r ends
    fs.writeFileSync(path.join(repo, `clean.${ext}`), clean);
    fs.writeFileSync(path.join(repo, `enc.${ext}`), enc);
    fs.writeFileSync(path.join(repo, `crlf.${ext}`), clean.replace(/\n/g, '\r\n'));
    ctx = loadQueryContext(repo, { cli });
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  const fileOf = (name: string) => ctx.snapshot.files.find((f) => f.file === `${name}.${ext}`)!;

  it.each(['enc', 'crlf'])('%s gives the same elements, line ranges, line count and parse result as the \\n file', (name) => {
    const clean = fileOf('clean');
    const other = fileOf(name);
    expect(rows(clean.elements).map((r) => r[0])).toEqual(expect.arrayContaining(['alpha', 'Gamma', 'Gamma.run', 'omega']));
    expect(rows(other.elements)).toEqual(rows(clean.elements));
    expect(other.lineCount).toBe(clean.lineCount);
    expect(other.parseError).toBe(clean.parseError);
  });

  it('show of one function prints only that function, without line ends', () => {
    const clean = showTarget(ctx, `clean.${ext}#Gamma.run`);
    const enc = showTarget(ctx, `enc.${ext}#Gamma.run`);
    expect(enc.code).toEqual(clean.code);
    expect([enc.startLine, enc.endLine, enc.totalLines]).toEqual([clean.startLine, clean.endLine, clean.totalLines]);
    expect(clean.code.length).toBeLessThan(5);
  });

  it('CRLF show is unchanged: its lines without the \\r\\n', () => {
    expect(showTarget(ctx, `crlf.${ext}#Gamma.run`).code).toEqual(showTarget(ctx, `clean.${ext}#Gamma.run`).code);
  });

  it('search gives the same line numbers', async () => {
    const hits = (await searchContent(ctx, { query: 'return x * 2' })).results ?? [];
    const lineOf = (name: string) => hits.filter((h) => h.file === `${name}.${ext}`).map((h) => h.line);
    expect(lineOf('enc')).toEqual(lineOf('clean'));
    expect(lineOf('clean')).toHaveLength(1);
  });

  it('edit refuses a lone-CR file with a clear error and leaves it as it is', () => {
    const file = path.join(repo, `enc.${ext}`);
    const before = fs.readFileSync(file, 'utf8');
    let err: unknown;
    try { readFileOutline(repo, cli, `enc.${ext}`); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(EditError);
    expect((err as EditError).message).toMatch(/lone \\r/);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(() => readFileOutline(repo, cli, `crlf.${ext}`)).not.toThrow();
  });
});
