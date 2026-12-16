// b1176: minified bundles. Code snippets cut a long line to a window around the element (never the whole line once
// per element), minified files are flagged, and the scan's per-element work stays linear on one huge line.
import * as fs from 'fs';
import * as path from 'path';
import {
  createSnippetReader, isMinifiedText, sliceLines,
  LONG_LINE_CHARS, SNIPPET_WINDOW_CHARS, MINIFIED_LINE_CHARS,
} from '../src/view/source';
import { buildViewModel } from '../src/view/model';
import { runSnapshot } from '../src/pipeline';
import { addContentHashes } from '../src/parseCache';
import type { FileOutline, ViewNode } from '../src/types';
import { tmpDir } from './helpers/tmp';

const oneLine = (n: number): string => Array.from({ length: n }, (_, i) => `function f${i}(a){return a+${i}}`).join('');
const nodesById = (root: ViewNode): Map<string, ViewNode> => {
  const byId = new Map<string, ViewNode>();
  const walk = (n: ViewNode): void => { byId.set(n.id, n); n.children.forEach(walk); };
  walk(root);
  return byId;
};

describe('createSnippetReader (b1176)', () => {
  it('lines up to the cap come back exactly as sliceLines gives them', () => {
    const lines = ['function a() {', 'x'.repeat(LONG_LINE_CHARS), '}'];
    expect(createSnippetReader(lines, ['a'])(1, 3, 'a')).toEqual(sliceLines(lines, 1, 3));
  });

  it('a line over the cap is cut to a window around the declaration of the name, with an ellipsis where cut', () => {
    const line = oneLine(2000);
    const read = createSnippetReader([line], ['f0', 'f1', 'f10', 'f1500']);
    const [first] = read(1, 1, 'f0');
    expect(first.startsWith('function f0(a){')).toBe(true);
    expect(first.endsWith('…')).toBe(true);
    expect(first.length).toBe(SNIPPET_WINDOW_CHARS + 1);
    const [mid] = read(1, 1, 'f1500');
    expect(mid.startsWith('…')).toBe(true);
    expect(mid.endsWith('…')).toBe(true);
    expect(mid).toContain('function f1500(a){return a+1500}');
    expect(mid.length).toBe(SNIPPET_WINDOW_CHARS + 2);
    // whole-word: f1 is not found inside f10
    expect(read(1, 1, 'f1')[0]).toContain('function f1(a)');
  });

  it('prefers the declaration over an earlier use, and nth picks among same-named elements on the line', () => {
    const pad = `${'x'.repeat(600)};`;
    const line = `go(run);${pad}function run(){}${pad}class K{static run(){}}${pad}`;
    const read = createSnippetReader([line], ['run']);
    expect(read(1, 1, 'run', 0)[0]).toContain('function run(){}');
    expect(read(1, 1, 'run', 1)[0]).toContain('class K{static run(){}}');
  });

  it('a name not on the line windows from column 0; other cut lines of the element also start at column 0', () => {
    const long = 'y'.repeat(1000);
    const read = createSnippetReader([long, long], ['missing']);
    expect(read(1, 2, 'missing')).toEqual([`${'y'.repeat(SNIPPET_WINDOW_CHARS)}…`, `${'y'.repeat(SNIPPET_WINDOW_CHARS)}…`]);
  });
});

describe('isMinifiedText (b1176)', () => {
  it('very long lines and few line breaks are minified; normal code, null and one long line among many short are not', () => {
    expect(isMinifiedText([oneLine(1000), ''])).toBe(true);
    expect(isMinifiedText(['x'.repeat(MINIFIED_LINE_CHARS - 1)])).toBe(false);
    expect(isMinifiedText(['x'.repeat(MINIFIED_LINE_CHARS), ...Array(100).fill('short line')])).toBe(false);
    expect(isMinifiedText(['function a() {', '  return 1;', '}'])).toBe(false);
    expect(isMinifiedText(null)).toBe(false);
  });
});

describe('view model of a minified file (b1176)', () => {
  it('5000 functions on one line: each snippet is bounded, the file node is flagged, the data stays near the multi-line size', () => {
    const repo = tmpDir('c4pm-b1176-');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src', 'one.min.js'), oneLine(5000) + '\n');
    const byId = nodesById(buildViewModel(runSnapshot({ repo, write: false, quiet: true }), 'summary').root);
    const file = byId.get('src/one.min.js')!;
    expect(file.minified).toBe(true);
    expect(file.detail).toMatch(/ · minified$/);
    const fns = [...byId.values()].filter((n) => n.kind === 'function');
    expect(fns).toHaveLength(5000);
    for (const n of fns) expect(n.code![0].length).toBeLessThanOrEqual(SNIPPET_WINDOW_CHARS + 2);
    expect(byId.get('src/one.min.js#f4321')!.code![0]).toContain('function f4321(a){return a+4321}');
    // the whole page data is a few hundred bytes per function, not the line (about 158 KB) per function
    expect(JSON.stringify(fns.map((n) => n.code)).length).toBeLessThan(5000 * 300);
  });

  it('normal code: no flag, snippets exactly the source lines', () => {
    const repo = tmpDir('c4pm-b1176-normal-');
    fs.mkdirSync(path.join(repo, 'src'));
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export function a(x: number): number {\n  return x;\n}\n');
    const byId = nodesById(buildViewModel(runSnapshot({ repo, write: false, quiet: true }), 'summary').root);
    expect(byId.get('src/a.ts')!.minified).toBeUndefined();
    expect(byId.get('src/a.ts')!.detail).not.toContain('minified');
    expect(byId.get('src/a.ts#a')!.code).toEqual(['export function a(x: number): number {', '  return x;', '}']);
  });
});

describe('element content hashes on one long line (b1176)', () => {
  it('elements with the same line range share the hash of those lines (same values as before, one hash per range)', () => {
    const code = `${oneLine(3)}\nfunction g(){\nreturn 1}\n`;
    const outline: FileOutline = {
      file: 'x.js', lineCount: 4, parseError: false,
      elements: [
        { name: 'f0', kind: 'function', startLine: 1, endLine: 1, lineCount: 1 },
        { name: 'f1', kind: 'function', startLine: 1, endLine: 1, lineCount: 1 },
        { name: 'g', kind: 'function', startLine: 2, endLine: 3, lineCount: 2 },
      ],
    };
    addContentHashes(outline, code);
    const [f0, f1, g] = outline.elements;
    expect(f0.hash).toBe(f1.hash);
    expect(g.hash).not.toBe(f0.hash);
    const again: FileOutline = { ...outline, elements: [{ name: 'f1', kind: 'function', startLine: 1, endLine: 1, lineCount: 1 }] };
    addContentHashes(again, code);
    expect(again.elements[0].hash).toBe(f1.hash);
  });
});

describe('path literals of one huge block (b1176)', () => {
  it('each block is read once for all its path strings; every variable still reaches its file call', () => {
    const repo = tmpDir('c4pm-b1176-paths-');
    fs.mkdirSync(path.join(repo, 'src'));
    const body = Array.from({ length: 3000 }, (_, i) => `const p${i}='src/a${i}.ts';fs.readFileSync(p${i});`).join('');
    fs.writeFileSync(path.join(repo, 'src', 'bundle.js'), `const fs=require('fs');(function(){${body}})();\n`);
    const snapshot = runSnapshot({ repo, write: false, quiet: true, collectCalls: true });
    const lits = snapshot.calls!.find((c) => c.file === 'src/bundle.js')!.pathLiterals!;
    expect(lits).toHaveLength(3000);
    expect(lits.every((l) => l.call === 'fs.readFileSync')).toBe(true);
    expect(lits[2999].value).toBe('src/a2999.ts');
  });
});
