import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { initProject } from '../src/init';
import { listSourceFiles } from '../src/importer/walk';
import { openProject, refuseUnsafeRepo } from '../src/scan/project';
import { inputDropReason, inputFilter, inputRootFiles } from '../src/watch';
import type { InputRoot } from '../src/watch';
import { runCli, CLI_JS, SPAWN_TIMEOUT_MS } from './helpers/runCli';

// b1351 S4 (P3 run guard, P6 init): lsp, serve, scans and init refuse the home folder, `/` and system folders;
// --allow-home overrides; a walk and a watch always skip <home>/Library. Every "home" here is a temp folder:
// children get it as HOME (os.homedir reads HOME on POSIX), in-process tests set HOME and put it back.

// os.homedir of the in-process tests: jest's process.env is a copy (HOME would not reach it) and the os namespace cannot be spied on.
let mockHome: string | null = null;
jest.mock('os', () => {
  const real = jest.requireActual('os');
  return { ...real, homedir: () => mockHome ?? real.homedir() };
});

const tmps: string[] = [];
const children: ChildProcess[] = [];
const realAllow = process.env.C4MP_ALLOW_HOME;
afterEach(() => {
  for (const c of children.splice(0)) { c.kill('SIGKILL'); c.stdout?.destroy(); c.stderr?.destroy(); }
  mockHome = null;
  if (realAllow === undefined) delete process.env.C4MP_ALLOW_HOME; else process.env.C4MP_ALLOW_HOME = realAllow;
});
afterAll(() => { for (const t of tmps) fs.rmSync(t, { recursive: true, force: true }); });

function tmp(name: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `c4mp-guard-${name}-`)));
  tmps.push(dir);
  return dir;
}

/** A fake home with a Library folder and a project (`.git` + one source file) inside it. */
function makeHome(): { home: string; project: string; env: NodeJS.ProcessEnv } {
  const home = tmp('home');
  fs.mkdirSync(path.join(home, 'Library', 'Caches'), { recursive: true });
  fs.writeFileSync(path.join(home, 'Library', 'Caches', 'lib.ts'), 'export const lib = 1;\n');
  fs.writeFileSync(path.join(home, 'top.ts'), 'export const top = 1;\n');
  const project = path.join(home, 'proj');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  fs.writeFileSync(path.join(project, 'a.ts'), 'export function a() { return 1; }\n');
  const userDir = tmp('user');
  return { home, project, env: { ...process.env, HOME: home, C4MP_USER_DIR: userDir, C4PM_USER_DIR: userDir, C4MP_NO_NOTES: '1' } };
}

describe('lsp and serve refuse an unsafe repo root', () => {
  it('lsp --repo <home>: exit 1, one line naming the folder and the way out, nothing on stdout', () => {
    const { home, env } = makeHome();
    const r = runCli(['lsp', '--repo', home], { env, cwd: home, input: '', timeout: SPAWN_TIMEOUT_MS });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(`refusing to scan ${home}: it is the home folder`);
    expect(r.stderr).toContain('Open the project folder or pass --repo <path>; --allow-home to scan it anyway');
  }, SPAWN_TIMEOUT_MS);

  it('lsp --repo <home>/Library: refused as a system folder', () => {
    const { home, env } = makeHome();
    const r = runCli(['lsp', '--repo', path.join(home, 'Library')], { env, cwd: home, input: '', timeout: SPAWN_TIMEOUT_MS });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('it is a system folder (Library)');
  }, SPAWN_TIMEOUT_MS);

  it('lsp --repo <home> --allow-home: starts (no refusal), ends when stdin ends', () => {
    const { home, env } = makeHome();
    const r = runCli(['lsp', '--repo', home, '--allow-home', '--no-watch'], { env, cwd: home, input: '', timeout: SPAWN_TIMEOUT_MS });
    expect(r.stderr).not.toContain('refusing');
    expect(r.stderr).toContain(`c4mp lsp `);
  }, SPAWN_TIMEOUT_MS);

  it('lsp --repo <a project under home>: no flag needed', () => {
    const { project, env, home } = makeHome();
    const r = runCli(['lsp', '--repo', project, '--no-watch'], { env, cwd: home, input: '', timeout: SPAWN_TIMEOUT_MS });
    expect(r.stderr).not.toContain('refusing');
    expect(r.stderr).toContain('c4mp lsp ');
  }, SPAWN_TIMEOUT_MS);

  it('serve --repo <home>: exit 1 before anything is built or bound', () => {
    const { home, env } = makeHome();
    const r = runCli(['serve', '--repo', home, '--port', '0', '--no-open'], { env, cwd: home, timeout: SPAWN_TIMEOUT_MS });
    expect(r.status).toBe(1);
    expect(r.stdout).not.toContain('building');
    expect(r.stderr).toContain(`error: invalid: refusing to scan ${home}: it is the home folder`);
    expect(r.stderr).toContain('--allow-home to scan it anyway');
  }, SPAWN_TIMEOUT_MS);

  it('serve --repo <home> --allow-home --port 0: serves (the link line appears), then the test stops it', async () => {
    const { home, env } = makeHome();
    const child = spawn(process.execPath, [CLI_JS, 'serve', '--repo', home, '--allow-home', '--port', '0', '--no-open'], { env, cwd: home });
    children.push(child);
    let out = '';
    let err = '';
    child.stderr?.on('data', d => (err += d));
    const linked = await new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), SPAWN_TIMEOUT_MS - 5000);
      child.stdout?.on('data', d => {
        out += d;
        if (/^c4mp serve: http:\/\/127\.0\.0\.1:\d+\//m.test(out)) { clearTimeout(timer); resolve(true); }
      });
      child.once('exit', () => { clearTimeout(timer); resolve(false); });
    });
    expect(err).not.toContain('refusing');
    expect(linked).toBe(true);
  }, SPAWN_TIMEOUT_MS);
});

describe('openProject and init', () => {
  it('openProject refuses a home, `/` and a system folder; allowHome and the env pass', () => {
    const { home } = makeHome();
    mockHome = home;
    expect(() => openProject(home)).toThrow(`refusing to scan ${home}: it is the home folder`);
    expect(() => openProject('/')).toThrow('it is the file system root');
    expect(() => openProject(path.join(home, 'Library'))).toThrow('a system folder (Library)');
    expect(() => openProject(home, {}, { allowHome: true })).not.toThrow();
    process.env.C4MP_ALLOW_HOME = '1';
    expect(() => refuseUnsafeRepo(home)).not.toThrow();
  });

  it('openProject works on a project under home', () => {
    const { home, project } = makeHome();
    mockHome = home;
    expect(() => openProject(project)).not.toThrow();
  });

  it('initProject refuses the home folder with the spec message and writes nothing', () => {
    const { home } = makeHome();
    expect(() => initProject(home, { home })).toThrow(`refusing to init ${home}: it is your home folder`);
    expect(fs.existsSync(path.join(home, '.c4mp'))).toBe(false);
    expect(fs.existsSync(path.join(home, '.c4pm'))).toBe(false);
  });

  it('initProject refuses a user settings folder (<home>/.c4pm)', () => {
    const { home } = makeHome();
    const settings = path.join(home, '.c4pm');
    fs.mkdirSync(settings);
    mockHome = home;   // the anchor search (nearestAnchor) reads the home itself
    expect(() => initProject(settings, { home })).toThrow(`refusing to init ${settings}: it is your user settings folder`);
  });

  it('initProject --allow-home inits home; a project under home needs no flag', () => {
    const { home, project } = makeHome();
    expect(initProject(project, { home }).anchor).toBe(project);
    expect(initProject(home, { home, allowHome: true }).anchor).toBe(home);
  });

  it('c4mp init --repo <home>: exit 1, nothing created; with --allow-home it inits', () => {
    const { home, env } = makeHome();
    const refused = runCli(['init', '--repo', home], { env, cwd: home, timeout: SPAWN_TIMEOUT_MS });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(`refusing to init ${home}: it is your home folder`);
    expect(fs.existsSync(path.join(home, '.c4mp'))).toBe(false);
    const allowed = runCli(['init', '--repo', home, '--allow-home'], { env, cwd: home, timeout: SPAWN_TIMEOUT_MS });
    expect(allowed.status).toBe(0);
    expect(fs.existsSync(path.join(home, '.c4mp'))).toBe(true);
  }, SPAWN_TIMEOUT_MS);
});

describe('walk and watch skip system folders', () => {
  it('listSourceFiles from home skips <home>/Library but lists the rest (also with --allow-home semantics)', () => {
    const { home } = makeHome();
    mockHome = home;
    const files = listSourceFiles(home, { extensions: ['.ts'] });
    expect(files).toEqual(['proj/a.ts', 'top.ts']);
  });

  it('a repo that itself lives inside a system folder is still walked', () => {
    const { home } = makeHome();
    mockHome = home;
    const inLib = path.join(home, 'Library', 'Caches');
    expect(listSourceFiles(inLib, { extensions: ['.ts'] })).toEqual(['lib.ts']);
  });

  it('the watch input walk and the event filter skip <home>/Library; a project under home still works', () => {
    const { home, project } = makeHome();
    mockHome = home;
    const root: InputRoot = { dir: home, extensions: ['.ts'], recursive: true };
    const filter = inputFilter(home, {});
    expect(inputRootFiles(root, filter).map(f => path.relative(home, f))).toEqual(['proj/a.ts', 'top.ts']);
    expect(inputDropReason(root, path.join(home, 'Library', 'Caches', 'lib.ts'), filter)).toBe('system-folder');
    expect(inputDropReason(root, path.join(project, 'a.ts'), filter)).toBeNull();
  });
});
