import { findProjectFolder, ProjectInput } from '../editors/vscode/src/projectFolder';

/** dirs = every existing folder (a fake fs); listDirs returns the direct children names. */
function fake(dirs: string[], over: Partial<ProjectInput> = {}): ProjectInput {
  const set = new Set(dirs);
  return {
    setting: '',
    workspaceFolders: [],
    activeFile: null,
    home: '/home/u',
    userDirs: ['/home/u/.c4mp', '/home/u/.c4pm'],
    exists: (p) => set.has(p),
    isDir: (p) => set.has(p),
    listDirs: (p) => dirs.filter((d) => d.startsWith(p + '/') && !d.slice(p.length + 1).includes('/')).map((d) => d.slice(p.length + 1)),
    ...over,
  };
}

describe('findProjectFolder', () => {
  it('the setting wins (folder or the .c4mp folder itself)', () => {
    const d = ['/a', '/a/.c4mp', '/w', '/w/.c4mp'];
    expect(findProjectFolder(fake(d, { setting: '/a', workspaceFolders: ['/w'] }))).toMatchObject({ repo: '/a', source: 'setting' });
    expect(findProjectFolder(fake(d, { setting: '/a/.c4mp' }))).toMatchObject({ repo: '/a', dataDir: '/a/.c4mp' });
  });
  it('bad setting message is exact', () => {
    const r = findProjectFolder(fake(['/w/.c4mp'], { setting: '/nope', workspaceFolders: ['/w'] }));
    expect(r).toMatchObject({ repo: null, reason: 'bad-setting', message: "The setting c4mp.projectFolder points to '/nope', which has no .c4mp folder." });
  });
  it('a workspace folder that holds .c4mp', () => {
    expect(findProjectFolder(fake(['/w', '/w/.c4mp'], { workspaceFolders: ['/w'] }))).toMatchObject({ repo: '/w', source: 'workspace', legacy: false });
  });
  it('workspace is a subfolder: the ancestor is found', () => {
    expect(findProjectFolder(fake(['/r', '/r/.c4mp', '/r/sub'], { workspaceFolders: ['/r/sub'] }))).toMatchObject({ repo: '/r', source: 'above' });
  });
  it('the active file folder finds an ancestor', () => {
    expect(findProjectFolder(fake(['/r', '/r/.c4mp'], { activeFile: '/r/src/a.ts' }))).toMatchObject({ repo: '/r', source: 'above' });
  });
  it('workspace is the parent with one child', () => {
    expect(findProjectFolder(fake(['/p', '/p/x', '/p/x/.c4mp', '/p/y'], { workspaceFolders: ['/p'] }))).toMatchObject({ repo: '/p/x', source: 'below' });
  });
  it('two children -> several with both', () => {
    const r = findProjectFolder(fake(['/p', '/p/x', '/p/x/.c4mp', '/p/y', '/p/y/.c4mp'], { workspaceFolders: ['/p'] }));
    expect(r).toMatchObject({ repo: null, reason: 'several' });
    expect((r as { candidates: string[] }).candidates).toEqual(['/p/x', '/p/y']);
  });
  it('none -> none', () => {
    expect(findProjectFolder(fake(['/p', '/p/x'], { workspaceFolders: ['/p'] }))).toMatchObject({ repo: null, reason: 'none' });
  });
  it('.c4pm only -> legacy; both -> .c4mp wins', () => {
    expect(findProjectFolder(fake(['/w', '/w/.c4pm'], { workspaceFolders: ['/w'] }))).toMatchObject({ legacy: true, dataDir: '/w/.c4pm' });
    expect(findProjectFolder(fake(['/w', '/w/.c4pm', '/w/.c4mp'], { workspaceFolders: ['/w'] }))).toMatchObject({ legacy: false, dataDir: '/w/.c4mp' });
  });
  it('node_modules and dot folders are skipped as children', () => {
    const d = ['/p', '/p/node_modules', '/p/node_modules/.c4mp', '/p/.hid', '/p/.hid/.c4mp', '/p/x', '/p/x/.c4mp'];
    expect(findProjectFolder(fake(d, { workspaceFolders: ['/p'] }))).toMatchObject({ repo: '/p/x' });
  });

  describe('b1351 S2: the user settings folder is never a project', () => {
    const home = '/home/u';
    const userFolder = [`${home}/.c4pm`, `${home}/.c4pm/me.json`, `${home}/.c4pm/serve-keys.json`, `${home}/.c4pm/config.json`, `${home}/.c4pm/.gitignore`, `${home}/.c4pm/projects`];
    it("K's case: a workspace with no plan finds its child, not HOME's .c4pm", () => {
      const d = [home, ...userFolder, `${home}/dev`, `${home}/dev/git`, `${home}/dev/git/#Work`, `${home}/dev/git/#Work/Website`, `${home}/dev/git/#Work/Website/.c4mp`];
      expect(findProjectFolder(fake(d, { workspaceFolders: [`${home}/dev/git/#Work`] }))).toMatchObject({
        repo: `${home}/dev/git/#Work/Website`,
        source: 'below',
      });
    });
    it('children come before ancestors', () => {
      const d = ['/r', '/r/.c4mp', '/r/sub', '/r/sub/kid', '/r/sub/kid/.c4mp'];
      expect(findProjectFolder(fake(d, { workspaceFolders: ['/r/sub'] }))).toMatchObject({ repo: '/r/sub/kid', source: 'below' });
    });
    it('a real ancestor project is still found from a subfolder workspace under home', () => {
      const d = [home, ...userFolder, `${home}/proj`, `${home}/proj/.c4mp`, `${home}/proj/sub`];
      expect(findProjectFolder(fake(d, { workspaceFolders: [`${home}/proj/sub`] }))).toMatchObject({ repo: `${home}/proj`, source: 'above' });
    });
    it("HOME's .c4pm is never returned, from a workspace under home or from an active file", () => {
      const d = [home, ...userFolder, `${home}/dev`, `${home}/dev/x`];
      expect(findProjectFolder(fake(d, { workspaceFolders: [`${home}/dev/x`] }))).toMatchObject({ repo: null, reason: 'none' });
      expect(findProjectFolder(fake(d, { activeFile: `${home}/dev/x/a.ts` }))).toMatchObject({ repo: null, reason: 'none' });
    });
    it('home itself is not returned without the setting, even with a real-looking data folder', () => {
      const d = [home, `${home}/.c4mp`, `${home}/dev`];
      expect(findProjectFolder(fake(d, { workspaceFolders: [home] }))).toMatchObject({ repo: null, reason: 'none' });
      expect(findProjectFolder(fake(d, { workspaceFolders: [`${home}/dev`] }))).toMatchObject({ repo: null, reason: 'none' });
    });
    it('the ancestor walk skips a rejected data folder and keeps climbing', () => {
      const d = ['/r', '/r/.c4mp', '/r/mid', '/r/mid/.c4mp', '/r/mid/.c4mp/me.json', '/r/mid/sub'];
      expect(findProjectFolder(fake(d, { workspaceFolders: ['/r/mid/sub'] }))).toMatchObject({ repo: '/r', source: 'above' });
    });
    it('a data folder named in userDirs is skipped (C4MP_USER_DIR)', () => {
      const d = ['/w', '/w/.c4mp'];
      expect(findProjectFolder(fake(d, { workspaceFolders: ['/w'], userDirs: ['/w/.c4mp'] }))).toMatchObject({ repo: null, reason: 'none' });
    });
    it('the setting still names home, but a user settings folder gets the bad-setting message with the reason', () => {
      const d = [home, ...userFolder];
      const r = findProjectFolder(fake(d, { setting: home }));
      expect(r).toMatchObject({ repo: null, reason: 'bad-setting' });
      expect((r as { message: string }).message).toContain("'/home/u'");
      expect((r as { message: string }).message).toContain('user settings folder');
      expect(findProjectFolder(fake([home, `${home}/.c4mp`], { setting: home, userDirs: [] }))).toMatchObject({ repo: home, source: 'setting' });
    });
    it('a cloned project with config.json and .gitignore but no projects/ stays a project when the folder is a git repo', () => {
      const d = ['/g', '/g/.git', '/g/.c4mp', '/g/.c4mp/config.json', '/g/.c4mp/.gitignore'];
      expect(findProjectFolder(fake(d, { workspaceFolders: ['/g'] }))).toMatchObject({ repo: '/g', source: 'workspace' });
      const stray = ['/s', '/s/.c4mp', '/s/.c4mp/config.json', '/s/.c4mp/.gitignore'];
      expect(findProjectFolder(fake(stray, { workspaceFolders: ['/s'] }))).toMatchObject({ repo: null, reason: 'none' });
    });
  });
});
