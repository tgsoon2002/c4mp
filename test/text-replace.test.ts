import * as fs from 'fs';
import * as path from 'path';
import { SEARCH_MAX_FILE_BYTES } from '../src/query/search';
import { runTextReplace } from '../src/services/textReplace';
import { runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';
import { tmpDir, makeTree } from './helpers/tmp';

type Files = Record<string, string>;

const TREE: Files = {
  'style.css': '.ad-box { color: red; }\n',
  'page.html': '<div class="ad-box"></div>\n',
  'ui.ts': "export const cls = 'ad-box';\n",
  'names.css': ['.ad-box { }', '.ad-box-large { }', '.my-ad-box { }', '.ad-top { }', '/* read-only */'].join('\n') + '\n',
  'src/a/in.css': '.ad-box { }\n',
  'src/ab/out.css': '.ad-box { }\n',
};

function repoOf(files: Files = TREE): string {
  return makeTree(tmpDir('c4pm-replace-text-'), files);
}

function read(root: string, rel: string): string {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function bytes(root: string, rel: string): Buffer {
  return fs.readFileSync(path.join(root, rel));
}

function listing(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, n.name);
      if (n.isDirectory()) walk(p);
      else out.push(`${path.relative(root, p)}:${fs.statSync(p).mtimeMs}`);
    }
  };
  walk(root);
  return out.sort();
}

describe('edit replace-text', () => {
  it('dry run writes nothing; --yes changes css + html + ts', () => {
    const repo = repoOf();
    const before = listing(repo);
    const dry = runCli(['edit', 'replace-text', 'ad-box', 'ad-card', '--repo', repo, '--ext', '.css,.html,.ts']);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain("edit replace-text 'ad-box' -> 'ad-card'");
    expect(dry.stdout).toContain('dry run: nothing written');
    expect(listing(repo)).toEqual(before);
    expect(read(repo, 'style.css')).toBe(TREE['style.css']);

    const yes = runCli(['edit', 'replace-text', 'ad-box', 'ad-card', '--repo', repo, '--ext', '.css,.html,.ts', '--yes']);
    expect(yes.status).toBe(0);
    expect(yes.stdout).toMatch(/replaced \(\d+ in \d+ files\):/);
    expect(read(repo, 'style.css')).toBe('.ad-card { color: red; }\n');
    expect(read(repo, 'page.html')).toBe('<div class="ad-card"></div>\n');
    expect(read(repo, 'ui.ts')).toBe("export const cls = 'ad-card';\n");
  }, SPAWN_TIMEOUT_MS);

  it('--word ad-box leaves ad-box-large and my-ad-box', () => {
    const repo = repoOf();
    const word = runCli(['edit', 'replace-text', 'ad-box', 'ad-card', '--word', '--repo', repo, '--path', 'names.css', '--yes']);
    expect(word.status).toBe(0);
    expect(read(repo, 'names.css')).toBe(['.ad-card { }', '.ad-box-large { }', '.my-ad-box { }', '.ad-top { }', '/* read-only */'].join('\n') + '\n');
  }, SPAWN_TIMEOUT_MS);

  it('--word ad- leaves read-only', () => {
    const repo = repoOf({ 'names.css': TREE['names.css'] });
    const hyphen = runCli(['edit', 'replace-text', 'ad-', 'adx-', '--word', '--repo', repo, '--path', 'names.css', '--yes']);
    expect(hyphen.status).toBe(0);
    expect(read(repo, 'names.css')).toContain('.adx-top');
    expect(read(repo, 'names.css')).toContain('read-only');
    expect(read(repo, 'names.css')).not.toContain('readx-only');
  }, SPAWN_TIMEOUT_MS);

  it('without --word, a note counts matches inside a longer word', () => {
    const repo = repoOf({ 'names.css': TREE['names.css'] });
    const r = runCli(['edit', 'replace-text', 'ad-box', 'ad-card', '--repo', repo, '--path', 'names.css']);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/\d+ of \d+ matches are inside a longer word; --word leaves them out/);
  }, SPAWN_TIMEOUT_MS);

  it('CRLF and BOM stay byte for byte', () => {
    const repo = tmpDir('c4pm-replace-bom-');
    const raw = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('.ad-box { }\r\n', 'utf8')]);
    fs.writeFileSync(path.join(repo, 'bom.css'), raw);
    const r = runCli(['edit', 'replace-text', 'ad-box', 'ad-card', '--repo', repo, '--path', 'bom.css', '--yes']);
    expect(r.status).toBe(0);
    const after = bytes(repo, 'bom.css');
    expect(after[0]).toBe(0xef);
    expect(after[1]).toBe(0xbb);
    expect(after[2]).toBe(0xbf);
    expect(after.includes(0x0d) && after.includes(0x0a)).toBe(true);
    expect(after.equals(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('.ad-card { }\r\n', 'utf8')]))).toBe(true);
  }, SPAWN_TIMEOUT_MS);

  it('a parse-breaking replace is refused and no file changes', () => {
    const files: Files = {
      'a.ts': 'export function f() { return 1; }\n',
      'b.css': '.keep { }\n',
    };
    const repo = repoOf(files);
    const r = runCli(['edit', 'replace-text', 'function f', 'function (', '--repo', repo, '--yes']);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('error: parse-worse:');
    expect(read(repo, 'a.ts')).toBe(files['a.ts']);
    expect(read(repo, 'b.css')).toBe(files['b.css']);
  }, SPAWN_TIMEOUT_MS);

  it('--path is path-segment aware; a path with no file is an error', () => {
    const repo = repoOf();
    const yes = runCli(['edit', 'replace-text', 'ad-box', 'ad-card', '--repo', repo, '--path', 'src/a', '--yes']);
    expect(yes.status).toBe(0);
    expect(read(repo, 'src/a/in.css')).toBe('.ad-card { }\n');
    expect(read(repo, 'src/ab/out.css')).toBe('.ad-box { }\n');

    const miss = runCli(['edit', 'replace-text', 'ad-box', 'ad-card', '--repo', repo, '--path', 'no/such']);
    expect(miss.status).toBe(1);
    expect(miss.stderr).toContain("error: invalid: 'no/such' matches no file");
  }, SPAWN_TIMEOUT_MS);

  it('nothing found names how many files were searched', () => {
    const repo = repoOf({ 'a.css': '.ok { }\n' });
    const r = runCli(['edit', 'replace-text', 'zzzz-none', 'x', '--repo', repo, '--ext', '.css']);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/error: invalid: nothing found in \d+ files searched/);
  }, SPAWN_TIMEOUT_MS);

  it('not UTF-8 is skipped; a valid file is still replaced', () => {
    const repo = repoOf({ 'ok.css': '.ad-box { }\n' });
    fs.writeFileSync(path.join(repo, 'bad.txt'), Buffer.from([0x61, 0xff, 0xfe, 0x62]));
    const r = runCli(['edit', 'replace-text', 'ad-box', 'ad-card', '--repo', repo, '--yes']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('not UTF-8');
    expect(r.stdout).toContain('bad.txt');
    expect(read(repo, 'ok.css')).toBe('.ad-card { }\n');
    expect(bytes(repo, 'bad.txt').equals(Buffer.from([0x61, 0xff, 0xfe, 0x62]))).toBe(true);
  }, SPAWN_TIMEOUT_MS);

  it('--json shape', () => {
    const repo = repoOf({ 'style.css': TREE['style.css'] });
    const r = runCli(['edit', 'replace-text', 'ad-box', 'ad-card', '--repo', repo, '--json']);
    expect(r.status).toBe(0);
    const json = JSON.parse(r.stdout);
    expect(json).toMatchObject({
      ok: true,
      command: 'edit replace-text',
      dryRun: true,
      written: false,
      target: null,
      error: null,
      headline: "edit replace-text 'ad-box' -> 'ad-card'",
    });
    expect(json.files).toEqual([{ file: 'style.css', diff: expect.stringContaining('ad-card') }]);
    expect(json.replaced).toEqual([{ file: 'style.css', count: 1 }]);
    expect(json.notes).toEqual(expect.arrayContaining(['file names, dot folders and .c4 plan files are not changed']));
    expect(json.findings).toEqual({ new: [], fixed: [] });
    expect(read(repo, 'style.css')).toBe(TREE['style.css']);
  }, SPAWN_TIMEOUT_MS);

  it('--ignore-case keeps the text before a match whose lower case is longer', () => {
    const repo = repoOf({ 'a.css': '/* \u0130\u0130\u0130 */ .Ad-Box{} .ad-box{}\n' });
    const r = runTextReplace(repo, {}, { old: 'ad-box', new: 'card', ignoreCase: true }, { yes: true });
    expect(r.error).toBeNull();
    expect(read(repo, 'a.css')).toBe('/* \u0130\u0130\u0130 */ .card{} .card{}\n');
  });

  it('refuses empty old, old equal to new, and a line break', () => {
    const repo = repoOf({ 'a.css': '.x { }\n' });
    expect(runTextReplace(repo, {}, { old: '', new: 'x' }, {}).error).toMatchObject({ code: 'invalid' });
    expect(runTextReplace(repo, {}, { old: 'x', new: 'x' }, {}).error).toMatchObject({ code: 'invalid' });
    expect(runTextReplace(repo, {}, { old: 'a\nb', new: 'c' }, {}).error).toMatchObject({ code: 'invalid' });
  });

  it('skips a too-big file without reading it as a match', () => {
    const repo = repoOf();
    fs.writeFileSync(path.join(repo, 'huge.txt'), Buffer.concat([Buffer.from('ad-box\n'), Buffer.alloc(SEARCH_MAX_FILE_BYTES, 0x78)]));
    const r = runTextReplace(repo, {}, { old: 'ad-box', new: 'ad-card', ext: ['.txt'] }, { yes: true });
    expect(r.ok).toBe(false);
    expect(r.error?.message).toMatch(/nothing found in 0 files searched/);
    expect(r.error?.code).toBe('invalid');
  });
});
