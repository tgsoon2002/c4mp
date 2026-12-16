import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCli } from './helpers/runCli';

// Phase 17 N1: `plan show <file>`, `<file>#name`, `<file>:LINE` show the owner of that code.

const PLAN = [
  'specification {',
  '  element system',
  '  element container',
  '  element component',
  '  element function',
  '}',
  'model {',
  "  app = system 'App' {",
  "    api = container 'Api' {",
  "      core = component 'Core' {",
  '        link ../src/a.ts#fn',
  '        link ../src/a.ts#other',
  '        link ../src/b.ts#A',
  '      }',
  '    }',
  '  }',
  '}',
  '',
].join('\n');
const A_TS = 'export function other(): number {\n  return 1;\n}\n\nexport function fn(): number {\n  const x = 2;\n  return x;\n}\n';
const B_TS = "import * as path from 'path';\n\nexport class A {\n  dup(): number {\n    return 1;\n  }\n}\n";

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-showfile-'));
  fs.mkdirSync(path.join(tmp, '.git'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"name":"x"}');
  fs.mkdirSync(path.join(tmp, 'c4'));
  fs.mkdirSync(path.join(tmp, 'src'));
  fs.writeFileSync(path.join(tmp, 'c4', 'arch.c4'), PLAN);
  fs.writeFileSync(path.join(tmp, 'src', 'a.ts'), A_TS);
  fs.writeFileSync(path.join(tmp, 'src', 'b.ts'), B_TS);
  fs.writeFileSync(path.join(tmp, '..y.ts'), 'export const y = 1;\n');
  fs.writeFileSync(path.join(tmp, 'src', 'lonely.ts'), 'export function solo(): number {\n  return 3;\n}\n');
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const show = (target: string, ...extra: string[]) => runCli(['plan', 'show', target, '--repo', tmp, ...extra]);

describe('plan show <file> (N1)', () => {
  it('a file: first line names it, then the owner component', () => {
    const r = show('src/a.ts');
    expect(r.status).toBe(0);
    expect(r.stdout.split('\n')[0]).toContain('src/a.ts');
    expect(r.stdout).toContain('app.api.core');
  });
  it('file#name --json: forFile.name and owner', () => {
    const r = show('src/a.ts#fn', '--json');
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.forFile.name).toBe('fn');
    expect(j.forFile.owner.id).toMatch(/core$/);
  });
  it('file:LINE inside fn gives fn', () => {
    const r = show('src/a.ts:6', '--json');
    expect(r.status).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.forFile.name).toBe('fn');
    expect(j.forFile.line).toBe(6);
  });
  it('a scanned file nobody owns', () => {
    const r = show('src/lonely.ts');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("no component owns 'src/lonely.ts'");
  });
  it('unknown path: unchanged message', () => {
    const r = show('nothing.ts');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("no element matches 'nothing.ts'");
  });
  it('a name: unchanged', () => {
    const r = show('Core');
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain('is owned by');
  });
  it('a path outside the repo is refused', () => {
    const r = show('../x/a.ts');
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain('is outside the repo');
  });
  it('file:LINE on an import line (outside any element) falls back to the file owner', () => {
    const r = show('src/b.ts:1');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('app.api.core');
  });
  it('file:LINE on a blank line falls back too; an unscanned file stays not-found', () => {
    const r = show('src/b.ts:2');
    expect(r.status).toBe(0);
    expect(show('nothing.ts:1').stdout).toContain("no element matches 'nothing.ts:1'");
  });
  it('an absolute path inside the repo whose relative path starts with .. (..y.ts) is not refused', () => {
    const r = show(path.join(tmp, '..y.ts'));
    expect(r.stdout + r.stderr).not.toContain('is outside the repo');
    expect(r.stdout).toContain("no component owns '..y.ts'");
  });
});
