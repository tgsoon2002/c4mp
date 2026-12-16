// Phase 17 E10 S3: messages of the More (optional) sections, the c4mp-plan tab address, Alt+click link. No `vscode` import.
import * as path from 'path';
import { runCli, testOwnPlan } from './helpers/runCli';
import { firstCodeLink } from '../editors/vscode/src/side/archSection';
import { parsePlanUri, planDocArgv, planUriParts } from '../editors/vscode/src/side/planDocText';
import { CtxMemory, routeMessage } from '../editors/vscode/src/side/router';

const r = (m: unknown) => routeMessage(m, new CtxMemory(), 0);

describe('More (optional) messages', () => {
  test('planForFile and openAt take a repo-relative path only', () => {
    expect(r({ c4mp: 'planForFile', file: 'src/a.ts' })).toEqual({ t: 'planForFile', file: 'src/a.ts' });
    for (const bad of ['../x', '/etc/passwd', 'C:\\x', 'a/../../b', '', 5, 'a\0b']) expect(r({ c4mp: 'planForFile', file: bad })).toBeNull();
    expect(r({ c4mp: 'openAt', file: 'src/a.ts', line: 7 })).toEqual({ t: 'openAt', file: 'src/a.ts', line: 7 });
    expect(r({ c4mp: 'openAt', file: 'src/a.ts', line: -1 })).toBeNull();
    expect(r({ c4mp: 'openAt', file: '../a.ts', line: 1 })).toBeNull();
  });
  test('reveal, arch (alt only when true), archToggle need a plan id', () => {
    expect(r({ c4mp: 'reveal', id: 'c4mp.c4mp.entry.serve' })).toEqual({ t: 'reveal', id: 'c4mp.c4mp.entry.serve' });
    expect(r({ c4mp: 'arch', id: 'a.b', alt: true })).toEqual({ t: 'arch', id: 'a.b', alt: true });
    expect(r({ c4mp: 'arch', id: 'a.b', alt: 'yes' })).toEqual({ t: 'arch', id: 'a.b', alt: false });
    expect(r({ c4mp: 'archToggle', id: 'a.b' })).toEqual({ t: 'archToggle', id: 'a.b' });
    expect(r({ c4mp: 'reveal', id: 'a b' })).toBeNull();
    expect(r({ c4mp: 'arch', id: '' })).toBeNull();
  });
  test('problem needs a uri and four whole numbers', () => {
    const ok = { c4mp: 'problem', uri: 'file:///r/a.ts', line: 1, character: 2, endLine: 1, endCharacter: 5 };
    expect(r(ok)).toEqual({ t: 'problem', uri: 'file:///r/a.ts', line: 1, character: 2, endLine: 1, endCharacter: 5 });
    expect(r({ ...ok, line: 1.5 })).toBeNull();
    expect(r({ ...ok, uri: 3 })).toBeNull();
  });
});

describe('plan uri (c4mp-plan)', () => {
  test('round trip with odd characters', () => {
    const p = planUriParts('/a b/c&d', 'src/a&b.ts');
    expect(p.scheme).toBe('c4mp-plan');
    expect(p.path).toBe('/c4mp-plan/src/Plan: a&b.ts');   // b1279 bug 7: VS Code names the tab after the last path part
    expect(parsePlanUri(p.query)).toEqual({ repo: '/a b/c&d', file: 'src/a&b.ts' });
    expect(planUriParts('/r', 'a.ts').path).toBe('/c4mp-plan/Plan: a.ts');
  });
  test('refuses a broken query', () => {
    expect(parsePlanUri('repo=x')).toBeNull();
    expect(parsePlanUri('repo=%E0%A4%A&file=a')).toBeNull();
    expect(parsePlanUri('repo=x&file=')).toBeNull();
  });
  test('argv', () => {
    expect(planDocArgv('/r', 'a.ts')).toEqual(['plan', 'show', 'a.ts', '--repo', '/r']);
  });
  testOwnPlan('a real plan show of an owned file', () => {
    const root = path.resolve(__dirname, '..', '..');
    const ok = runCli(planDocArgv(root, 'Project/src/serve/server.ts'));
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('is owned by');
  });
});

describe('firstCodeLink (Alt+click)', () => {
  const j = (links: unknown[], file = '.c4mp/projects/c4mp/plan/c4pm.c4') => JSON.stringify({ links, plan: { file } });
  test('resolves relative to the plan file folder', () => {
    expect(firstCodeLink(j(['../../../../Project/src/serve/']))).toEqual({ path: 'Project/src/serve', line: null, folder: true });
    expect(firstCodeLink(j(['../../../../Project/src/a.ts#L12-20']))).toEqual({ path: 'Project/src/a.ts', line: 12, folder: false });
    expect(firstCodeLink(j(['../../../../Project/src/a.ts#fn']))).toEqual({ path: 'Project/src/a.ts', line: null, folder: false });
  });
  test('no link, or a link leaving the repo -> null', () => {
    expect(firstCodeLink(j([]))).toBeNull();
    expect(firstCodeLink(j(['../../../../../../x.ts']))).toBeNull();
  });
  testOwnPlan('real plan show json of a linked component', () => {
    const real = runCli(['plan', 'show', 'c4mp.c4mp.entry.serve', '--json']);
    expect(firstCodeLink(real.stdout)).toEqual({ path: 'Project/src/serve', line: null, folder: true });
  });
});
