import * as fs from 'fs';
import * as path from 'path';
import vm from 'vm';
import { Command } from 'commander';
import {
  allNodes, captureCli, captureConsole, copyFixture, copyFixtureInto, findNode, fixture, git, gitCommit, gitInit, listing,
  makeTree, META, planFrom, readJson, snapshotFor, tmpDir, viewNode, WEB_CONTAINER, fn, outline,
} from '.';
import { buildViewModel } from '../../src/view/model';
import { byClass, el, mk, panelDocument, text, textNode } from './viewer-harness';
import { loadPanelScripts } from './panelScripts';

// TR-0 (b358): the shared helpers' own checks (the trial test files use them for real).

describe('tmp', () => {
  it('tmpDir: a new empty real-path folder each call', () => {
    const a = tmpDir('c4mp-helpers-');
    const b = tmpDir('c4mp-helpers-');
    expect(a).not.toBe(b);
    expect(fs.realpathSync(a)).toBe(a);
    expect(fs.readdirSync(a)).toEqual([]);
  });

  it('makeTree writes nested files; listing lists them sorted (size or mtime); readJson parses', () => {
    const root = makeTree(tmpDir(), { 'b.json': '{"x":1}', 'a/c.txt': 'hey' });
    expect(listing(root)).toEqual(['a/c.txt:3', 'a:d', 'b.json:7']);
    expect(listing(root, { mtime: true }).map((l) => l.split(':')[0]).sort()).toEqual(['a', 'a/c.txt', 'b.json']);
    expect(readJson(path.join(root, 'b.json'))).toEqual({ x: 1 });
  });
});

describe('fixtures', () => {
  it('copyFixture copies; copyFixtureInto with clear keeps only .git', () => {
    const dir = copyFixture('sample');
    expect(listing(dir)).toEqual(listing(fixture('sample')));
    fs.mkdirSync(path.join(dir, '.git'));
    copyFixtureInto('sample-v2', dir, { clear: true });
    expect(listing(dir).filter((l) => !l.startsWith('.git'))).toEqual(listing(fixture('sample-v2')));
    expect(fs.existsSync(path.join(dir, '.git'))).toBe(true);
  });
});

describe('gitRepo', () => {
  it('gitInit + gitCommit: commits with the test user and the given date; returns the sha', () => {
    const repo = gitInit(makeTree(tmpDir(), { 'a.ts': 'export const a = 1;\n' }));
    const sha = gitCommit(repo, 'first', { date: '2026-01-01T10:00:00Z' });
    expect(git(repo, ['rev-parse', 'HEAD'])).toBe(sha);
    expect(git(repo, ['log', '-1', '--format=%ae|%an|%s|%aI'])).toBe('test@example.com|Test User|first|2026-01-01T10:00:00Z');
  });
});

describe('cliCapture', () => {
  const run = captureCli((p: Command) => {
    p.command('hi <name>').action((name: string) => { console.log(`hi ${name}`); console.error('note'); });
    p.command('bad').action(() => { process.exitCode = 3; });
  }, []);

  it('captureCli: stdout, stderr and exit code; commander errors are stderr with code 1', async () => {
    expect(await run(['hi', 'K'])).toEqual({ stdout: 'hi K', stderr: 'note', code: 0 });
    expect(await run(['bad'])).toEqual({ stdout: '', stderr: '', code: 3 });
    const unknown = await run(['nope']);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain('nope');
    expect(process.exitCode).toBeUndefined();
  });

  it('captureConsole: lines and the return value; console restored after a throw', () => {
    const log = console.log;
    expect(captureConsole(() => { console.log('a', 1); console.error('e'); return 7; })).toEqual({ out: 'a 1', err: 'e', result: 7 });
    expect(() => captureConsole(() => { throw new Error('x'); })).toThrow('x');
    expect(console.log).toBe(log);
  });
});

describe('viewModelBuild', () => {
  const C4 = [
    'model {',
    "  app = system 'Claim App' {",
    "    web = container 'Web' {",
    "      auth = component 'Auth' {",
    '        link ../src/util.ts#formatDate',
    '      }',
    '    }',
    '  }',
    '}',
  ].join('\n');

  it('planFrom -> snapshotFor -> buildViewModel; findNode and allNodes walk the tree', () => {
    const plan = planFrom(C4);
    expect(plan.elements.map((e) => e.id)).toEqual(['app', 'app.web', 'app.web.auth']);
    const snap = snapshotFor(plan, { outlines: [outline('src/util.ts', [fn('formatDate', 1, 5)])] });
    expect(snap.meta).toEqual(META);
    expect(snap.containers).toEqual([WEB_CONTAINER]);
    const m = buildViewModel(snap, 's', plan);
    expect(findNode(m.root, 'app.web.auth')?.kind).toBe('component');
    expect(findNode(m.root, 'nope')).toBeUndefined();
    expect(allNodes(m.root).map((n) => n.id)).toContain('src/util.ts#formatDate');
  });

  it('viewNode / allNodes: depth first, parent first', () => {
    const root = viewNode('s', 'system', [viewNode('a', 'container', [viewNode('a.x', 'component')]), viewNode('b', 'container')]);
    expect(allNodes(root).map((n) => n.id)).toEqual(['s', 'a', 'a.x', 'b']);
  });
});

describe('viewer-harness panel DOM', () => {
  it('panel.js renders into el() elements: text, byClass and text nodes read back', () => {
    const panel = el('div');
    const els = { panel, search: el('input'), 'search-results': el('div'), legend: el('div') };
    let onSelect: (n: unknown) => void = () => {};
    const f1 = mk('c.f1', 'function', 'big', [], { file: 'src/a.ts', line: 1, endLine: 9, weight: 9, detail: '9 lines' });
    const root = mk('s', 'system', 'Sys', [mk('s.api', 'container', 'Api', [mk('s.api.comp', 'component', 'Comp', [f1])])]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sandbox: Record<string, any> = {
      console: { ...console, debug: () => {}, warn: () => {}, log: () => {} },
      Set, Map, Array, Object, String, Number, JSON, Math, RegExp,
      document: panelDocument(els),
      getComputedStyle: () => ({ getPropertyValue: () => '#888' }),
      C4PM_DATA: { schemaVersion: 1, title: 'Sys', subtitle: 'sub', root, files: [], drift: null, edges: [], planFindings: [], summary: 'Sys' },
      C4PM_MAP: { onSelect: (cb: (n: unknown) => void) => { onSelect = cb; }, flyTo: () => {}, select: () => {}, overlays: {}, setOverlay: () => {} },
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    loadPanelScripts(sandbox);
    onSelect(f1);
    expect(text(panel)).toContain('big');
    expect(byClass(panel, 'pn-section').length).toBeGreaterThan(0);
    const t = textNode('plain words');
    expect(t.nodeType).toBe(3);
    const box = el('p');
    box.appendChild(t);
    expect(text(box)).toBe('plain words');
  });
});
