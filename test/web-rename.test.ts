import * as fs from 'fs';
import * as path from 'path';
import { runWebRename } from '../src/services/webRename';
import { runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';
import { makeTree, tmpDir } from './helpers/tmp';

// b1311: a parse error is simulated: a tree whose text holds BROKEN counts as 5 errors more (the real count otherwise).
jest.mock('../src/edit/parseCheck', () => {
  const real = jest.requireActual('../src/edit/parseCheck');
  return {
    ...real,
    parseErrorCount: (tree: { rootNode: { text: string } }): number => real.parseErrorCount(tree) + (tree.rootNode.text.includes('BROKEN') ? 5 : 0),
  };
});

type Files = Record<string, string>;

const TREE: Files = {
  'style.css': '.ad-box { color: red; }\n.ad-box:hover { color: blue; }\n/* the ad-box is the frame */\n',
  'page.html': '<div class="ad-box big"></div>\n',
  'app.tsx': 'export const A = () => <div className="ad-box" />;\n',
  'ui.js': [
    "document.body.classList.add('ad-box');",
    "const el = document.querySelector('.ad-box');",
    "const built = 'ad-' + size;",
    '',
  ].join('\n'),
  'hero.html': '<a href="#hero">top</a>\n<section id="hero"></section>\n',
  'hero.js': "const h = document.getElementById('hero');\n",
  'ads.html': '<li data-ad-id="1"></li>\n',
  'ads.css': '[data-ad-id] { color: red; }\n',
  'ads.js': "const id = el.dataset.adId;\nconst sel = document.querySelector('[data-ad-id]');\n",
  'taken.css': '.ad-card { }\n',
};

function repoOf(files: Files = TREE): string {
  return makeTree(tmpDir('c4mp-web-rename-'), files);
}

function read(root: string, rel: string): string {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function snapshot(root: string): Files {
  return Object.fromEntries(Object.keys(TREE).map((f) => [f, read(root, f)]));
}

const rename = (root: string, target: string, newName: string, yes = true) => runWebRename(root, {}, { target, newName }, { yes });

describe('edit rename: CSS names', () => {
  it('a class: css + html + tsx + classList + querySelector; comment and built name are listed, not edited', () => {
    const repo = repoOf({ ...TREE, 'taken.css': '' });
    const r = rename(repo, '.ad-box', 'ad-frame');
    expect(r.ok).toBe(true);
    expect(r.written).toBe(true);
    expect(read(repo, 'style.css')).toBe('.ad-frame { color: red; }\n.ad-frame:hover { color: blue; }\n/* the ad-box is the frame */\n');
    expect(read(repo, 'page.html')).toBe('<div class="ad-frame big"></div>\n');
    expect(read(repo, 'app.tsx')).toBe('export const A = () => <div className="ad-frame" />;\n');
    expect(read(repo, 'ui.js')).toContain("classList.add('ad-frame')");
    expect(read(repo, 'ui.js')).toContain("querySelector('.ad-frame')");
    expect(read(repo, 'ui.js')).toContain("'ad-' + size");
    const note = r.notes.find((n) => n.startsWith('check by hand'));
    expect(note).toContain('style.css:3');
    expect(note).toContain('ui.js:3');
  });

  it('an id: href="#x", id="x", getElementById', () => {
    const repo = repoOf();
    expect(rename(repo, '#hero', 'top').ok).toBe(true);
    expect(read(repo, 'hero.html')).toBe('<a href="#top">top</a>\n<section id="top"></section>\n');
    expect(read(repo, 'hero.js')).toBe("const h = document.getElementById('top');\n");
  });

  it('a data- name: attribute, selector and dataset spelling', () => {
    const repo = repoOf();
    expect(rename(repo, '[data-ad-id]', '[data-ad-key]').ok).toBe(true);
    expect(read(repo, 'ads.html')).toBe('<li data-ad-key="1"></li>\n');
    expect(read(repo, 'ads.css')).toBe('[data-ad-key] { color: red; }\n');
    expect(read(repo, 'ads.js')).toBe("const id = el.dataset.adKey;\nconst sel = document.querySelector('[data-ad-key]');\n");
  });

  it('the new name may leave out its sign', () => {
    const repo = repoOf();
    expect(rename(repo, '[data-ad-id]', 'data-ad-key').ok).toBe(true);
    expect(read(repo, 'ads.css')).toBe('[data-ad-key] { color: red; }\n');
    const repo2 = repoOf({ ...TREE, 'taken.css': '' });
    expect(rename(repo2, '.ad-box', '.ad-frame').ok).toBe(true);
    expect(read(repo2, 'page.html')).toBe('<div class="ad-frame big"></div>\n');
  });

  it('refuses when the new name is already used, and writes nothing', () => {
    const repo = repoOf();
    const before = snapshot(repo);
    const r = rename(repo, '.ad-box', 'ad-card');
    expect(r.ok).toBe(false);
    expect(r.error?.message).toBe('.ad-card is already used (taken.css:1); renaming .ad-box to it would merge two styles');
    expect(snapshot(repo)).toEqual(before);
  });

  it('refuses a name that is no valid name, the wrong kind of name, and a name with no proven place', () => {
    const repo = repoOf();
    expect(rename(repo, '.ad-box', 'a/b').ok).toBe(false);
    expect(rename(repo, '.ad-box', 'md:flex').ok).toBe(false);
    expect(rename(repo, '.ad-box', '#x').error?.message).toContain('not the same kind');
    expect(rename(repo, '[data-ad-id]', 'plain').error?.message).toContain('data-name');
    expect(rename(repo, '.ad-box', 'ad-box').error?.message).toContain('nothing to rename');
    expect(rename(repo, '.nothing-here', 'x').error?.code).toBe('not-found');
  });

  it('dry run writes nothing and shows the diff', () => {
    const repo = repoOf();
    const before = snapshot(repo);
    const r = rename(repo, '.ad-box', 'ad-frame', false);
    expect(r.ok).toBe(true);
    expect(r.dryRun).toBe(true);
    expect(r.written).toBe(false);
    expect(r.files.length).toBe(4);
    expect(r.files.find((f) => f.file === 'style.css')?.diff).toContain('+.ad-frame { color: red; }');
    expect(r.replaced?.reduce((n, f) => n + f.count, 0)).toBeGreaterThan(5);
    expect(snapshot(repo)).toEqual(before);
  });

  it('refuses an edit that adds a parse error, and writes nothing', () => {
    const repo = repoOf({ ...TREE, 'taken.css': '' });
    const before = snapshot(repo);
    const r = rename(repo, '.ad-box', 'BROKEN');
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('parse-worse');
    expect(snapshot(repo)).toEqual(before);
  });

  it('keeps CRLF and a lone CR as they are', () => {
    const repo = repoOf({ 'a.css': '.x { }\r\n.x { }\r.y { }\r\n', 'b.html': '<i class="x">\r</i>\r\n' });
    expect(runWebRename(repo, {}, { target: '.x', newName: 'z' }, { yes: true }).ok).toBe(true);
    expect(fs.readFileSync(path.join(repo, 'a.css'), 'utf8')).toBe('.z { }\r\n.z { }\r.y { }\r\n');
    expect(fs.readFileSync(path.join(repo, 'b.html'), 'utf8')).toBe('<i class="z">\r</i>\r\n');
  });

  it('CLI: --json is the report the service gives; no --yes writes nothing; a code target still goes to the code rename', () => {
    const repo = repoOf({ ...TREE, 'taken.css': '' });
    const before = snapshot(repo);
    const cli = runCli(['edit', 'rename', '.ad-box', 'ad-frame', '--repo', repo, '--json']);
    expect(cli.status).toBe(0);
    const json = JSON.parse(cli.stdout);
    const direct = rename(repo, '.ad-box', 'ad-frame', false);
    expect(json).toEqual(JSON.parse(JSON.stringify(direct)));
    expect(snapshot(repo)).toEqual(before);
    const yes = runCli(['edit', 'rename', '#hero', 'top', '--repo', repo, '--yes']);
    expect(yes.status).toBe(0);
    expect(read(repo, 'hero.html')).toContain('id="top"');
    const bad = runCli(['edit', 'rename', '.nothing-here', 'x', '--repo', repo]);
    expect(bad.status).toBe(1);
    const code = runCli(['edit', 'rename', 'nofile.ts#f', 'g', '--repo', repo]);
    expect(code.status).toBe(1);
    expect(code.stdout + code.stderr).not.toContain('CSS class');
  }, SPAWN_TIMEOUT_MS);
});
