import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { initProject } from '../src/init';
import { findPlanFiles } from '../src/plan/files';
import { boardFileFor } from '../src/board/load';
import { tryResolveProject } from '../src/outputs';
import { runCli } from './helpers/runCli';

let tmp: string;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-export-')));
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'demo-app' }));
  fs.writeFileSync(path.join(tmp, 'src', 'index.ts'), 'export function a() { return 1; }\n');
  initProject(tmp);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const exp = (...args: string[]) => runCli(['export', ...args, '--repo', tmp]);
const unzipList = (zip: string): string[] => {
  const res = spawnSync('unzip', ['-Z1', zip], { encoding: 'utf8' });
  return res.error ? [] : res.stdout.split('\n').filter(Boolean);
};

describe('c4mp export', () => {
  it('map: writes the page; an existing file needs --yes', () => {
    const out = path.join(tmp, 'out', 'map.html');
    const res = exp('map', '--out', out);
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe(out);
    expect(fs.readFileSync(out, 'utf8')).toMatch(/^<!DOCTYPE html/i);

    const again = exp('map', '--out', out);
    expect(again.status).toBe(1);
    expect(again.stderr + again.stdout).toContain('exists; add --yes to overwrite');
    expect(exp('map', '--out', out, '--yes').status).toBe(0);
  });

  it('plan: a real zip with every .c4 file and the io/*.html wireframes', () => {
    const planDir = (tryResolveProject(tmp) as NonNullable<ReturnType<typeof tryResolveProject>>).planDir;
    fs.mkdirSync(path.join(planDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(planDir, 'a.c4'), 'model {\n}\n');
    fs.writeFileSync(path.join(planDir, 'sub', 'b.c4'), 'model {\n}\n');
    const { dir, files } = findPlanFiles(tmp, {});
    expect(dir).toBe(planDir);
    expect(files.length).toBeGreaterThan(0);
    fs.mkdirSync(path.join(dir as string, 'io'), { recursive: true });
    fs.writeFileSync(path.join(dir as string, 'io', 'screen.html'), '<p>wire</p>');
    const out = path.join(tmp, 'plan.zip');
    const res = exp('plan', '--out', out);
    expect(res.status).toBe(0);
    const bytes = fs.readFileSync(out);
    expect(bytes.subarray(0, 4).toString('hex')).toBe('504b0304');
    const names = unzipList(out);
    if (names.length > 0) {
      for (const f of files)
        expect(names).toContain(
          path
            .relative(dir as string, path.resolve(tmp, f))
            .split(path.sep)
            .join('/'),
        );
      expect(names).toContain('io/screen.html');
      expect(spawnSync('unzip', ['-p', out, 'io/screen.html'], { encoding: 'utf8' }).stdout).toBe('<p>wire</p>');
    }
    expect(exp('plan', '--out', out).status).toBe(1);
  });

  it('board: the JSON equals the board file; no board -> refusal', () => {
    const out = path.join(tmp, 'board.json');
    const none = exp('board', '--out', out);
    expect(none.status).toBe(1);
    expect(none.stderr + none.stdout).toContain('this project has no board yet');
    expect(fs.existsSync(out)).toBe(false);

    const project = tryResolveProject(tmp);
    const file = boardFileFor(project as NonNullable<typeof project>);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"cards":[]}\n');
    expect(exp('board', '--out', out).status).toBe(0);
    expect(fs.readFileSync(out, 'utf8')).toBe(fs.readFileSync(file, 'utf8'));
  });

  it('plan: no .c4 files -> refusal', () => {
    const res = exp('plan', '--out', path.join(tmp, 'none.zip'));
    expect(res.status).toBe(1);
    expect(res.stderr + res.stdout).toContain('no .c4 files to export');
  });

  it('refuses an unknown kind and a missing --out', () => {
    const bad = exp('nope', '--out', path.join(tmp, 'x'));
    expect(bad.status).toBe(1);
    expect(bad.stderr + bad.stdout).toContain("unknown export 'nope'; choose one of: map, plan, board");
    expect(runCli(['export', 'map', '--repo', tmp]).status).not.toBe(0);
  });
});
