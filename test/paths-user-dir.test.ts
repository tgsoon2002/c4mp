import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { nearestAnchor } from '../src/paths';

// b1351 S3: nearestAnchor skips a .c4mp/.c4pm that is the user settings folder or a stray one; .git is unchanged.
describe('nearestAnchor and the user settings folder', () => {
  let home: string;
  const env = {};
  const mk = (rel: string, files: Record<string, string> = {}): string => {
    const dir = path.join(home, rel);
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
    return dir;
  };

  beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-anchor-')));
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('skips a home .c4pm holding me.json and finds nothing above a plain folder', () => {
    mk('.c4pm', { 'me.json': '{}' });
    const start = mk('dev/x');
    expect(nearestAnchor(start, home, env)).toBeNull();
  });

  it('skips the user folder and goes on to a .git below it', () => {
    mk('.c4pm', { 'me.json': '{}' });
    mk('dev/.git');
    expect(nearestAnchor(mk('dev/x'), home, env)).toBe(path.join(home, 'dev'));
  });

  it('skips a folder named by C4MP_USER_DIR', () => {
    const udir = mk('elsewhere/.c4mp', { 'config.json': '{}', 'projects/p/x': '' });
    expect(nearestAnchor(mk('elsewhere/sub'), home, { C4MP_USER_DIR: udir })).toBeNull();
  });

  it('still finds a real project under home', () => {
    mk('.c4pm', { 'me.json': '{}' });
    mk('dev/app/.c4mp', { 'config.json': '{}', 'projects/app/plan/x': '' });
    expect(nearestAnchor(mk('dev/app/src'), home, env)).toBe(path.join(home, 'dev', 'app'));
  });

  it('accepts an empty hand-made .c4mp', () => {
    mk('dev/app/.c4mp');
    expect(nearestAnchor(mk('dev/app/src'), home, env)).toBe(path.join(home, 'dev', 'app'));
  });

  it('skips a stray folder (config.json, .gitignore, empty projects/) and goes on upward', () => {
    mk('.git');
    mk('dev/stray/.c4mp', { 'config.json': '{}', '.gitignore': 'x', 'projects/.keep': '' });
    fs.rmSync(path.join(home, 'dev/stray/.c4mp/projects/.keep'));
    expect(nearestAnchor(mk('dev/stray/src'), home, env)).toBe(home);
  });

  describe('the note for a skipped stray folder', () => {
    const saved = { c4mp: process.env.C4MP_NO_NOTES, c4pm: process.env.C4PM_NO_NOTES };
    let written: string[];
    let spy: jest.SpyInstance;
    beforeEach(() => {
      delete process.env.C4MP_NO_NOTES;
      delete process.env.C4PM_NO_NOTES;
      written = [];
      spy = jest.spyOn(process.stderr, 'write').mockImplementation((s: string | Uint8Array) => { written.push(String(s)); return true; });
    });
    afterEach(() => {
      spy.mockRestore();
      if (saved.c4mp === undefined) delete process.env.C4MP_NO_NOTES; else process.env.C4MP_NO_NOTES = saved.c4mp;
      if (saved.c4pm === undefined) delete process.env.C4PM_NO_NOTES; else process.env.C4PM_NO_NOTES = saved.c4pm;
    });

    it('prints one note per path, with the full text', () => {
      mk('.git');
      const stray = mk('dev/stray/.c4mp', { 'config.json': '{}' });
      const start = mk('dev/stray/src');
      nearestAnchor(start, home, env);
      nearestAnchor(start, home, env);
      expect(written).toEqual([`note: skipped ${stray}: looks like a leftover (config only, no project inside, not a git repo); run c4mp init there to make it a project\n`]);
    });

    it('stays silent for a user-files folder', () => {
      mk('.git');
      mk('dev/u/.c4mp', { 'me.json': '{}', 'config.json': '{}' });
      nearestAnchor(mk('dev/u/src'), home, env);
      expect(written).toEqual([]);
    });

    it('stays silent with C4MP_NO_NOTES=1', () => {
      process.env.C4MP_NO_NOTES = '1';
      mk('.git');
      mk('dev/quiet/.c4mp', { 'config.json': '{}' });
      nearestAnchor(mk('dev/quiet/src'), home, env);
      expect(written).toEqual([]);
    });
  });

  it('keeps a stray-shaped .c4mp inside a git repo (a clone before its first plan)', () => {
    mk('dev/repo/.git');
    mk('dev/repo/.c4mp', { 'config.json': '{}' });
    fs.mkdirSync(path.join(home, 'dev/repo/.c4mp/projects'));
    expect(nearestAnchor(mk('dev/repo/src'), home, env)).toBe(path.join(home, 'dev', 'repo'));
  });

  it('keeps a stray-shaped .c4mp as the anchor when only that folder is there and git sits beside it', () => {
    mk('dev/repo/.git');
    mk('dev/repo/.c4mp', { 'config.json': '{}', '.gitignore': 'x' });
    expect(nearestAnchor(mk('dev/repo'), home, env)).toBe(path.join(home, 'dev', 'repo'));
  });
});
