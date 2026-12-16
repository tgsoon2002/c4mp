import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';
import { makeRepo, writeSource } from './helpers/planEditHarness';

// Phase 32 (ED-2): `c4pm edit replace / insert / remove`, spawned (dist/bin/cli.js).

const A_TS = 'export function f(): number {\n  return 1;\n}\n\nexport function g(): number {\n  return 2;\n}\n';
const NEW_F = 'export function f(): number {\n  return 10;\n}\n';

describe('c4pm edit (ED-2)', () => {
  let dir: string;
  const file = () => path.join(dir, 'a.ts');
  const read = () => fs.readFileSync(file(), 'utf8');

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-edit-cli-'));
    fs.writeFileSync(file(), A_TS);
    fs.writeFileSync(path.join(dir, 'new-f.txt'), NEW_F);
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('replace --from: the dry run prints the diff and writes nothing; --yes writes', () => {
    const dry = runCli(['edit', 'replace', 'a.ts#f', '--repo', dir, '--from', 'new-f.txt'], { cwd: dir });
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain('edit replace a.ts#f');
    expect(dry.stdout).toContain('-  return 1;');
    expect(dry.stdout).toContain('+  return 10;');
    expect(dry.stdout).toContain('dry run: nothing written');
    expect(read()).toBe(A_TS);

    const yes = runCli(['edit', 'replace', 'a.ts#f', '--repo', dir, '--from', 'new-f.txt', '--yes'], { cwd: dir });
    expect(yes.status).toBe(0);
    expect(yes.stdout).toContain('written: a.ts');
    expect(read()).toBe(A_TS.replace('return 1;', 'return 10;'));
  }, SPAWN_TIMEOUT_MS);

  it('b907: --from is resolved against the working folder, not --repo', () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-edit-work-'));
    try {
      fs.writeFileSync(path.join(work, 'only-here.txt'), NEW_F);
      const r = runCli(['edit', 'replace', 'a.ts#f', '--repo', dir, '--from', 'only-here.txt', '--yes'], { cwd: work });
      expect(r.status).toBe(0);
      expect(read()).toBe(A_TS.replace('return 1;', 'return 10;'));
      const missing = runCli(['edit', 'replace', 'a.ts#f', '--repo', dir, '--from', 'new-f.txt', '--yes'], { cwd: work });
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('cannot read --from new-f.txt');
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }, SPAWN_TIMEOUT_MS);

  it('b907: --from with an absolute path is unchanged', () => {
    const r = runCli(['edit', 'replace', 'a.ts#f', '--repo', dir, '--from', path.join(dir, 'new-f.txt'), '--yes']);
    expect(r.status).toBe(0);
    expect(read()).toBe(A_TS.replace('return 1;', 'return 10;'));
  }, SPAWN_TIMEOUT_MS);

  it('the new text can come from stdin', () => {
    const r = runCli(['edit', 'insert', 'a.ts#g', '--after', '--repo', dir, '--yes'], { input: '\nexport const h = 3;\n' });
    expect(r.status).toBe(0);
    expect(read()).toBe(A_TS + '\nexport const h = 3;\n');
  }, SPAWN_TIMEOUT_MS);

  it('--json prints one WriteReport object', () => {
    const r = runCli(['edit', 'remove', 'a.ts#g', '--repo', dir, '--json']);
    expect(r.status).toBe(0);
    const report = JSON.parse(r.stdout);
    expect(report).toMatchObject({ ok: true, command: 'edit remove', dryRun: true, written: false, target: null, error: null });
    expect(report.files).toEqual([{ file: 'a.ts', diff: expect.stringContaining('-export function g(): number {') }]);
    expect(report.findings).toEqual({ new: [], fixed: [] });
    expect(Array.isArray(report.notes)).toBe(true);
    expect(read()).toBe(A_TS);
  }, SPAWN_TIMEOUT_MS);

  it('insert without a placement flag exits 1 with invalid, and writes nothing', () => {
    const r = runCli(['edit', 'insert', 'a.ts#g', '--repo', dir, '--from', 'new-f.txt', '--yes'], { cwd: dir });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('error: invalid: edit insert needs exactly one of --after, --before, --into');
    expect(read()).toBe(A_TS);
  }, SPAWN_TIMEOUT_MS);

  it('an unknown name exits 1 with not-found', () => {
    const r = runCli(['edit', 'remove', 'a.ts#nope', '--repo', dir, '--yes']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('error: not-found:');
    expect(read()).toBe(A_TS);
  }, SPAWN_TIMEOUT_MS);
});

// b1005 (ED-4 slice 7): `c4mp edit rename`, spawned, on a temp repo with a plan link.
describe('c4pm edit rename (ED-4)', () => {
  const FILES: Record<string, string> = {
    'src/lib.ts': 'export function add(a: number): number {\n  return a + 1;\n}\n',
    'src/use.ts': "import { add } from './lib';\nexport const r = add(2);\n",
    'src/unres.ts': 'export function g(o: any) { return o.add(1); }\n',
  };
  let root: string;
  let planFile: string;
  const text = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

  beforeEach(() => {
    const made = makeRepo('c4mp-edit-rename-', {});
    root = made.root;
    const links: Record<string, string> = {};
    for (const [rel, src] of Object.entries(FILES)) links[rel] = writeSource(root, made.planDir, rel, src);
    planFile = path.join(made.planDir, 'app.c4');
    fs.writeFileSync(planFile, [
      'model {', "  app = system 'App' {", "    api = container 'Api' {", "      core = component 'Core' {",
      "        add = function 'add' {", `          link ${links['src/lib.ts']}#add`, '        }',
      '      }', '    }', '  }', '}', '',
    ].join('\n'));
  });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('the dry run prints both lists and writes nothing; --json carries renamed and unproven', () => {
    const dry = runCli(['edit', 'rename', 'src/lib.ts#add', 'sum', '--repo', root]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain('edit rename src/lib.ts#add -> sum');
    expect(dry.stdout).toMatch(/renamed \(\d+\):\n {2}src\/lib\.ts:1:17 definition/);
    expect(dry.stdout).toMatch(/same name, not proven \(1\):\n {2}src\/unres\.ts:1:\d+ \S+\n {2}add --all-matches to rename these too/);
    expect(dry.stdout).toContain('dry run: nothing written');
    expect(text('src/lib.ts')).toBe(FILES['src/lib.ts']);

    const json = JSON.parse(runCli(['edit', 'rename', 'src/lib.ts#add', 'sum', '--repo', root, '--json']).stdout);
    expect(json.renamed.length).toBeGreaterThan(2);
    expect(json.unproven.map((u: { file: string }) => u.file)).toEqual(['src/unres.ts']);
  }, SPAWN_TIMEOUT_MS);

  it('--yes writes the definition, the call and the plan link; --all-matches renames the unproven call', () => {
    const r = runCli(['edit', 'rename', 'src/lib.ts#add', 'sum', '--repo', root, '--all-matches', '--yes']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('written:');
    expect(text('src/lib.ts')).toContain('function sum');
    expect(text('src/use.ts')).toBe("import { sum } from './lib';\nexport const r = sum(2);\n");
    expect(text('src/unres.ts')).toBe('export function g(o: any) { return o.sum(1); }\n');
    expect(fs.readFileSync(planFile, 'utf8')).toMatch(/lib\.ts#sum/);
  }, SPAWN_TIMEOUT_MS);

  it('help: the rename line is within 80 columns; a name that is not a function exits 1', () => {
    const help = runCli(['edit', '--help']);
    const line = help.stdout.split('\n').find((l) => /^ {2}rename /.test(l));
    expect(line).toBeDefined();
    expect((line as string).length).toBeLessThanOrEqual(80);
    const bad = runCli(['edit', 'rename', 'src/lib.ts#nope', 'sum', '--repo', root]);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('error: not-found:');
  }, SPAWN_TIMEOUT_MS);
});
