import { findProjectFolder, ProjectInput } from '../editors/vscode/src/projectFolder';

/** dirs = every existing folder (a fake fs); listDirs returns the direct children names. */
function fake(dirs: string[], over: Partial<ProjectInput> = {}): ProjectInput {
  const set = new Set(dirs);
  return {
    setting: '',
    workspaceFolders: [],
    activeFile: null,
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
});
