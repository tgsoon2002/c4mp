import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { clearMe, resolveMe, saveMe } from '../src/util/me';
import { runCli } from './helpers/runCli';

describe('config get|set|unset me', () => {
  let dir: string;
  let userDir: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-me-'));
    userDir = path.join(dir, 'user');
    env = { ...process.env, C4MP_USER_DIR: userDir };
    delete env.C4MP_ME;
    delete env.C4PM_ME;
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const cli = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    runCli(['config', ...args, ...(args[0] === 'get' ? ['--repo', dir] : [])], {
      cwd: dir,
      env: {
        ...env,
        ...extra,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      },
    });

  it('get with nothing set -> none, exit 0, hint text', () => {
    expect(resolveMe({ env, home: dir, gitName: () => null })).toEqual({
      me: null,
      source: 'none',
    });
    const res = cli(['get', 'me']);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('me is not set; run: c4mp config set me <name>');
    expect(JSON.parse(cli(['get', 'me', '--json']).stdout)).toEqual({
      me: null,
      source: 'none',
    });
  });

  it('set then get -> file source, file mode 0600; a second set overwrites', () => {
    expect(cli(['set', 'me', 'K']).status).toBe(0);
    expect(JSON.parse(cli(['get', 'me', '--json']).stdout)).toEqual({
      me: 'K',
      source: 'file',
    });
    expect(fs.statSync(path.join(userDir, 'me.json')).mode & 0o777).toBe(0o600);
    cli(['set', 'me', 'Kien Nguyen']);
    expect(cli(['get', 'me']).stdout.trim()).toBe('Kien Nguyen');
  });

  it('env C4MP_ME beats the file; unset removes the file', () => {
    cli(['set', 'me', 'K']);
    expect(JSON.parse(cli(['get', 'me', '--json'], { C4MP_ME: 'Jay' }).stdout)).toEqual({ me: 'Jay', source: 'env' });
    expect(cli(['unset', 'me']).status).toBe(0);
    expect(fs.existsSync(path.join(userDir, 'me.json'))).toBe(false);
    expect(JSON.parse(cli(['get', 'me', '--json']).stdout).source).toBe('none');
  });

  it('falls back to git config user.name in the repo folder', () => {
    spawnSync('git', ['init', '-q', dir]);
    spawnSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    expect(JSON.parse(cli(['get', 'me', '--json']).stdout)).toEqual({
      me: 'Test User',
      source: 'git',
    });
  });

  it('refuses bad names, unknown keys and a turned-off personal folder', () => {
    const bad = cli(['set', 'me', 'a\nb']);
    expect(bad.status).toBe(1);
    expect(bad.stderr + bad.stdout).toContain('me must be 1 to 64 characters, no control characters');
    expect(() => saveMe('x'.repeat(65), env, dir)).toThrow(/1 to 64/);
    const unknown = cli(['get', 'colour']);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr + unknown.stdout).toContain("unknown setting 'colour'; settings you can get and set: me");
    const off = cli(['set', 'me', 'K'], { C4MP_USER_DIR: 'off' });
    expect(off.status).toBe(1);
    expect(off.stderr + off.stdout).toContain('personal files are turned off (C4MP_USER_DIR=off); me cannot be saved');
    expect(() => clearMe({ ...env, C4MP_USER_DIR: 'off' }, dir)).toThrow(/turned off/);
  });
});
