import { renderViewHtml } from '../src/page/html';
import { runViewerScripts } from './helpers/viewer-harness';
import { loadSample } from './helpers/nav-view';
import { simHtml } from './helpers/sim-view';
import { boardPage } from './helpers/viewer-board-fixture';
import type { FakeEl } from './helpers/viewer-harness';

// Phase 17 E9 S1: viewer/host.js (C4PM_HOST) and the one source-link builder renderSourceLink (panelKit.js).

type Msg = Record<string, unknown>;

/** The address of a VS Code webview page: what event.origin and window.origin both are there (probed in VS Code 1.150, b1280). */
const WEBVIEW = 'vscode-webview://0tbvc9sm0jaq';

function setup(opts: { search?: string; framed?: boolean; vsApi?: boolean; origin?: string; readyState?: 'loading' | 'interactive' | 'complete' } = {}) {
  const posted: Array<[Msg, string]> = [];
  const apiPosted: Msg[] = [];
  let apiCalls = 0;
  const parent = { postMessage: (m: Msg, target: string) => { posted.push([m, target]); } };
  const globals: Record<string, unknown> = { location: { href: 'http://x/', search: opts.search ?? '', hash: '' } };
  if (opts.framed) globals.parent = parent;
  if (opts.origin !== undefined) globals.origin = opts.origin;
  if (opts.vsApi) globals.acquireVsCodeApi = () => { apiCalls++; return { postMessage: (m: Msg) => { apiPosted.push(m); } }; };
  const h = runViewerScripts(renderViewHtml(loadSample()), { globals, readyState: opts.readyState });
  const win = h.sandbox.window as any;
  win.C4PM_DATA.repoPath = '/repo';
  const kit = win.C4PM_PANEL_PARTS.kit;
  return { h, win, host: win.C4PM_HOST, kit, parent, posted, apiPosted, apiCalls: () => apiCalls };
}

describe('E9 S1: C4PM_HOST', () => {
  it('plain browser: kind browser, openSource false, link keeps its vscode:// href and default action', () => {
    const s = setup();
    expect(s.host.kind).toBe('browser');
    expect(s.host.canOpenWindows).toBe(true);
    expect(s.host.openSource('a.ts', 3)).toBe(false);
    const a = s.kit.renderSourceLink('src/a.ts', 3);
    expect(a.href).toBe('vscode://file/' + encodeURI('/repo/src/a.ts') + ':3');
    expect(a.textContent).toBe('Open in VS Code');
    let prevented = false;
    a.dispatch('click', { preventDefault: () => { prevented = true; } });
    expect(prevented).toBe(false);
    expect(s.posted).toEqual([]);
    s.win.C4PM_DATA.repoPath = '';
    expect(s.kit.renderSourceLink('src/a.ts', 3)).toBeNull();
  });

  it.each([
    ['live page', { search: '?host=vscode', framed: true }],
    ['snapshot', { vsApi: true }],
  ])('b1280 bug 5, %s: the link holds no address, takes the focus, and opens with a click, Enter and Space', (_n, opts) => {
    const s = setup(opts);
    const sent = () => [...s.posted.map(p => p[0]), ...s.apiPosted];
    const a = s.kit.renderSourceLink('src/a.ts', 3);
    expect(a.href).toBeFalsy();
    expect(a.attrs.href).toBeUndefined();
    expect(a.tabIndex).toBe(0);
    expect(a.attrs.role).toBe('link');
    const open = { c4mp: 'open', file: 'src/a.ts', line: 3 };
    a.dispatch('click', { preventDefault: () => undefined });
    expect(sent()).toEqual([open]);
    let prevented = 0;
    for (const key of ['Enter', ' ']) a.dispatch('keydown', { key, preventDefault: () => { prevented++; } });
    expect(sent()).toEqual([open, open, open]);
    expect(prevented).toBe(2);   // Space would scroll the panel
    a.dispatch('keydown', { key: 'Tab', preventDefault: () => { prevented++; } });
    expect([sent().length, prevented]).toEqual([3, 2]);
  });

  it('?host=vscode with a parent: kind vscode-frame; a click on the link posts open once', () => {
    const s = setup({ search: '?host=vscode', framed: true });
    expect(s.host.kind).toBe('vscode-frame');
    expect(s.host.canOpenWindows).toBe(false);
    const a = s.kit.renderSourceLink('src/a.ts', 3, 'here');
    expect(a.textContent).toBe('here');
    a.dispatch('click', { preventDefault: () => undefined });
    expect(s.posted).toEqual([[{ c4mp: 'open', file: 'src/a.ts', line: 3 }, '*']]);
    s.win.C4PM_DATA.repoPath = '';
    expect(s.kit.renderSourceLink('src/a.ts', 3)).not.toBeNull();   // the editor resolves the repo-relative path
  });

  it('a parent without ?host=vscode is a browser', () => {
    expect(setup({ framed: true }).host.kind).toBe('browser');
  });

  it('acquireVsCodeApi present: kind vscode-static, called once, openSource posts through it', () => {
    const s = setup({ vsApi: true });
    expect(s.host.kind).toBe('vscode-static');
    expect(s.host.openSource('src/a.ts', 7)).toBe(true);
    expect(s.host.post({ c4mp: 'x' })).toBe(true);
    expect(s.apiPosted).toEqual([{ c4mp: 'open', file: 'src/a.ts', line: 7 }, { c4mp: 'x' }]);
    expect(s.apiCalls()).toBe(1);
  });

  it('bad input: line 0, 1.5, non-string or empty file -> false, nothing posted', () => {
    const s = setup({ search: '?host=vscode', framed: true });
    expect(s.host.openSource('a.ts', 0)).toBe(false);
    expect(s.host.openSource('a.ts', 1.5)).toBe(false);
    expect(s.host.openSource(5 as any, 1)).toBe(false);
    expect(s.host.openSource('', 1)).toBe(false);
    expect(s.posted).toEqual([]);
  });

  it.each([
    ['live page', { search: '?host=vscode', framed: true }],
    ['snapshot', { vsApi: true }],
  ])('openUrl, %s: posts the address to the extension and opens no window', (_n, opts) => {
    const s = setup(opts);
    const opened: unknown[] = [];
    (s.h.sandbox as any).open = (...a: unknown[]) => { opened.push(a); return null; };
    expect(s.host.openUrl('https://example.com/a')).toBe(true);
    expect([...s.posted.map(p => p[0]), ...s.apiPosted]).toEqual([{ c4mp: 'openUrl', url: 'https://example.com/a' }]);
    expect(opened).toEqual([]);
  });

  it('openUrl in a browser: a new tab with no opener; an empty or non-string address does nothing', () => {
    const s = setup();
    const opened: unknown[] = [];
    (s.h.sandbox as any).open = (...a: unknown[]) => { opened.push(a); return null; };
    expect(s.host.openUrl('')).toBe(false);
    expect(s.host.openUrl(5 as any)).toBe(false);
    expect(s.host.openUrl('https://example.com/a')).toBe(true);
    expect(opened).toEqual([['https://example.com/a', '_blank', 'noopener,noreferrer']]);
    expect(s.posted).toEqual([]);
  });

  it('inbound: only messages from window.parent with a string data.c4mp reach on() handlers', () => {
    const s = setup({ search: '?host=vscode', framed: true });
    const got: Msg[] = [];
    s.host.on('ping', (m: Msg) => got.push(m));
    s.h.fireWindowEvent('message', { source: {}, data: { c4mp: 'ping', n: 1 } });
    s.h.fireWindowEvent('message', { source: s.parent, data: { c4mp: 5 } });
    s.h.fireWindowEvent('message', { source: s.parent, data: null });
    expect(got).toEqual([]);
    s.h.fireWindowEvent('message', { source: s.parent, data: { c4mp: 'ping', n: 2 } });
    expect(got).toEqual([{ c4mp: 'ping', n: 2 }]);
  });

  it('b1280 bug 2, snapshot: a message of the own webview origin is accepted, whatever its source; any other origin is refused', () => {
    const s = setup({ vsApi: true, origin: WEBVIEW });
    expect(s.host.kind).toBe('vscode-static');
    const got: Msg[] = [];
    s.host.on('ping', (m: Msg) => got.push(m));
    const send = (origin: string | undefined, source: unknown = {}) => s.h.fireWindowEvent('message', { origin, source, data: { c4mp: 'ping', from: origin } });
    for (const bad of ['https://evil.example', 'vscode-webview://another', 'null', '', undefined]) { send(bad); send(bad, s.win.parent); }
    expect(got).toEqual([]);
    send(WEBVIEW);   // the source is the outer frame, which the page cannot name: VS Code replaces window.parent
    expect(got).toEqual([{ c4mp: 'ping', from: WEBVIEW }]);
  });

  it.each(['null', undefined])('b1280 bug 2, snapshot: a page with no real origin (%s) accepts nothing', (origin) => {
    const s = setup({ vsApi: true, origin });
    const got: Msg[] = [];
    s.host.on('ping', (m: Msg) => got.push(m));
    s.h.fireWindowEvent('message', { origin, source: {}, data: { c4mp: 'ping' } });
    expect(got).toEqual([]);
  });

  it('b1280 bug 2, live page: the own origin is not enough, the sender must be window.parent', () => {
    const s = setup({ search: '?host=vscode', framed: true, origin: 'http://127.0.0.1:4815' });
    const got: Msg[] = [];
    s.host.on('ping', (m: Msg) => got.push(m));
    s.h.fireWindowEvent('message', { origin: 'http://127.0.0.1:4815', source: {}, data: { c4mp: 'ping' } });
    expect(got).toEqual([]);
  });

  it('b1280 bug 2, snapshot: here, reveal and theme work with what VS Code really sends', () => {
    const s = setup({ vsApi: true, origin: WEBVIEW });
    const send = (data: Msg) => s.h.fireWindowEvent('message', { origin: WEBVIEW, source: {}, data });
    const vf = (s.win.C4PM_DATA.files as Array<{ path: string; owners: string[] }>).find(f => f.owners.length > 0)!;
    send({ c4mp: 'here', file: vf.path });
    expect(s.win.C4PM_MAP.here()).toEqual(vf.owners);
    const id = s.win.C4PM_DATA.root.children[0].id as string;
    send({ c4mp: 'reveal', id });
    expect(s.win.C4PM_MAP.selectedId()).toBe(id);
    send({ c4mp: 'setting', key: 'theme', value: 'dark' });
    expect(s.win.C4PM_SETTINGS.get('theme')).toBe('dark');
  });

  it('browser host registers no message listener', () => {
    expect(setup().h.windowListeners['message']).toBeUndefined();
  });
});

// Phase 17 E9 S3: board paths, own window, settings (a VS Code host cannot open windows).
describe('E9 S3: no windows in a VS Code host', () => {
  const frame = { search: '?host=vscode', framed: true };
  const popRows = (h: any) => ((h.sandbox.document as any).getElementById('settings-pop').children as FakeEl[])
    .filter(c => c.classList.contains('set-row')).map(c => c.children[0].textContent);
  const withIds = (opts: { search?: string; framed?: boolean }) => {
    const globals: Record<string, unknown> = { location: { href: 'http://x/', search: opts.search ?? '', hash: '' }, localStorage: { getItem: () => null, setItem: () => undefined } };
    if (opts.framed) globals.parent = { postMessage: () => undefined };
    return runViewerScripts(renderViewHtml(loadSample()), { globals, extraIds: ['settings-pop', 'btn-gear', 'view-toast'] });
  };

  it('vscode host: openIn reads here (stored value untouched) and the popup has no openIn row', () => {
    const h = withIds(frame);
    const win = h.sandbox.window as any;
    expect(win.C4PM_SETTINGS.get('openIn')).toBe('here');
    expect(popRows(h)).not.toContain('Open a view in');
    expect(popRows(h)).toContain('Theme');
  });

  it('browser: openIn is the stored default and the row is shown', () => {
    const h = withIds({});
    expect((h.sandbox.window as any).C4PM_SETTINGS.get('openIn')).toBe('window');
    expect(popRows(h)).toContain('Open a view in');
  });

  it('C4PM_OPEN in a vscode host never calls window.open: the view opens in the same panel', () => {
    const opened: unknown[] = [];
    const loc = { href: 'http://x/', search: '?host=vscode', hash: '' };
    const h = runViewerScripts(renderViewHtml(loadSample()), { globals: { location: loc, parent: { postMessage: () => undefined }, open: (...a: unknown[]) => { opened.push(a); return null; } }, extraIds: ['view-toast'] });
    (h.sandbox.window as any).C4PM_OPEN('io');
    expect(opened).toEqual([]);
    expect(loc.hash).toBe('#io');
  });

  it('sequence bar: no Own window button in a vscode host, the button stays in a browser', () => {
    const run = (vs: boolean) => {
      const globals: Record<string, unknown> = { location: { href: 'file:///x.html', search: vs ? '?host=vscode' : '', hash: '' }, localStorage: { getItem: () => null, setItem: () => undefined } };
      if (vs) globals.parent = { postMessage: () => undefined };
      const h = runViewerScripts(simHtml(), { extraIds: ['seq-drawer', 'seq-drawer-edge', 'seq-bar', 'seq-body', 'center', 'simbar', 'view-toast', 'btn-gear', 'settings-pop'], globals });
      const w = h.sandbox.window as any;
      w.C4PM_SIM.select('s-1');
      w.C4PM_SIM.act('seq');
      return ((h.sandbox.document as any).getElementById('seq-bar').children as FakeEl[]).map(c => c.textContent);
    };
    expect(run(true)).not.toContain('⧉ Own window');
    expect(run(true)).toContain('✕');
    expect(run(false)).toContain('⧉ Own window');
  });

  it('board docs: Open button beside Copy path in a vscode host only, for a path doc only', () => {
    const find = (root: FakeEl, cls: string) => { const out: FakeEl[] = []; const walk = (n: FakeEl) => (n.children || []).forEach(c => { if (c.classList && c.classList.contains(cls)) out.push(c); walk(c); }); walk(root); return out; };
    const mk = (vs: boolean) => boardPage({
      prelude: vs ? "window.parent = { postMessage: function (m) { (window.__posted = window.__posted || []).push(m); } }; window.location = { href: 'http://x/', search: '?host=vscode', hash: '' };" : '',
      board: (m) => {
        const b = require('./helpers/viewer-board-fixture').sampleBoard(m);
        Object.assign(b.boards[0].items[0], { docs: [{ label: 'Design', path: 'docs/design.md' }, { url: 'https://example.com/spec' }] });
        return b;
      },
    });
    const b = mk(false);
    b.sandbox.C4PM_BOARD.select('b1');
    expect(find(b.h.panel, 'bd-open').length).toBe(0);
    const v = mk(true);
    expect(v.sandbox.C4PM_HOST.kind).toBe('vscode-frame');
    v.sandbox.C4PM_BOARD.select('b1');
    const open = find(v.h.panel, 'bd-open');
    expect(open.length).toBe(1);
    expect(find(v.h.panel, 'bd-copy').length).toBe(2);
    open[0].click();
    expect(v.sandbox.__posted).toEqual([{ c4mp: 'open', file: 'docs/design.md', line: 1 }]);
  });
});

// Phase 17 E9 S4: inbound messages (you are here, reveal, setting) and the outbound ready.
describe('E9 S4: inbound messages', () => {
  const frame = { search: '?host=vscode', framed: true };
  const failed = (s: ReturnType<typeof setup>) => s.posted.filter(p => (p[0] as Msg).c4mp === 'revealFailed');

  it('here: the owners of a scanned file are marked; null and an unknown file clear', () => {
    const s = setup(frame);
    const vf = (s.win.C4PM_DATA.files as Array<{ path: string; owners: string[] }>).find(f => f.owners.length > 0)!;
    s.h.fireWindowEvent('message', { source: s.parent, data: { c4mp: 'here', file: vf.path } });
    expect(s.win.C4PM_MAP.here()).toEqual(vf.owners);
    s.h.fireWindowEvent('message', { source: s.parent, data: { c4mp: 'here', file: null } });
    expect(s.win.C4PM_MAP.here()).toEqual([]);
    s.h.fireWindowEvent('message', { source: s.parent, data: { c4mp: 'here', file: vf.path } });
    s.h.fireWindowEvent('message', { source: s.parent, data: { c4mp: 'here', file: 'no/such/file.ts' } });
    expect(s.win.C4PM_MAP.here()).toEqual([]);
  });

  it('reveal: flyTo and select once for a known id; an unknown id posts revealFailed and changes nothing', () => {
    const s = setup(frame);
    const M = s.win.C4PM_MAP;
    const log: string[] = [];
    const fly = M.flyTo, sel = M.select;
    M.flyTo = (id: string) => { log.push('fly ' + id); return fly(id); };
    M.select = (id: string) => { log.push('select ' + id); return sel(id); };
    const id = s.win.C4PM_DATA.root.children[0].id as string;
    s.h.fireWindowEvent('message', { source: s.parent, data: { c4mp: 'reveal', id } });
    expect(log).toEqual(['fly ' + id, 'select ' + id]);
    expect(failed(s)).toEqual([]);
    s.h.fireWindowEvent('message', { source: s.parent, data: { c4mp: 'reveal', id: 'nope.nothing' } });
    expect(log.length).toBe(2);
    expect(failed(s)).toEqual([[{ c4mp: 'revealFailed', id: 'nope.nothing' }, '*']]);
  });

  it('setting: theme dark sets data-theme on <html>; another key or a bad value is ignored', () => {
    const s = setup(frame);
    const html = (s.h.sandbox.document as any).documentElement;
    s.h.fireWindowEvent('message', { source: s.parent, data: { c4mp: 'setting', key: 'theme', value: 'dark' } });
    expect(html.getAttribute('data-theme')).toBe('dark');
    s.h.fireWindowEvent('message', { source: s.parent, data: { c4mp: 'setting', key: 'help', value: 'hide' } });
    expect(s.win.C4PM_SETTINGS.get('help')).toBe('show');
    s.h.fireWindowEvent('message', { source: s.parent, data: { c4mp: 'setting', key: 'theme', value: 'purple' } });
    expect(s.win.C4PM_SETTINGS.get('theme')).toBe('dark');
  });

  it('a message from a non-parent source is ignored', () => {
    const s = setup(frame);
    s.h.fireWindowEvent('message', { source: {}, data: { c4mp: 'setting', key: 'theme', value: 'dark' } });
    expect(s.win.C4PM_SETTINGS.get('theme')).toBe('system');
  });

  it('ready: a vscode host posts { c4mp: ready } once; a browser posts nothing', () => {
    const s = setup({ ...frame, readyState: 'loading' });
    s.h.fireWindowEvent('load');
    expect(s.posted.filter(p => (p[0] as Msg).c4mp === 'ready').length).toBe(1);
    const b = setup();
    b.h.flushTimers();
    b.h.fireWindowEvent('load');
    expect(b.posted).toEqual([]);
  });

  const readies = (s: ReturnType<typeof setup>) => [...s.posted.map(p => p[0]), ...s.apiPosted].filter(m => m.c4mp === 'ready').length;
  it('b1285: the live page loads its scripts after the load event: ready is sent once, after all scripts have run', () => {
    const s = setup({ ...frame, readyState: 'complete' });
    expect(readies(s)).toBe(0);   // not while the scripts run: the map and the settings come after host.js
    s.h.flushTimers();
    expect(readies(s)).toBe(1);
    s.h.fireWindowEvent('load');
    s.h.flushTimers();
    expect(readies(s)).toBe(1);
  });
  it.each([
    ['snapshot', { vsApi: true, readyState: 'loading' as const }],
    ['live page whose scripts came first', { ...frame, readyState: 'interactive' as const }],
  ])('b1285, %s: ready waits for the load event and is sent once', (_n, opts) => {
    const s = setup(opts);
    s.h.flushTimers();
    expect(readies(s)).toBe(0);
    s.h.fireWindowEvent('load');
    s.h.flushTimers();
    expect(readies(s)).toBe(1);
  });
});

describe('E9 S4: you are here is drawn', () => {
  it('a marked box gets the label; none marked, no label; setHere keeps unknown ids and ignores non-strings', () => {
    const s = setup({ search: '?host=vscode', framed: true });
    const M = s.win.C4PM_MAP;
    const id = s.win.C4PM_DATA.root.children[0].id as string;
    M.draw();
    expect(s.h.fillTextLog).not.toContain('you are here');
    M.setHere([id]);
    s.h.fillTextLog.length = 0;
    M.draw();
    expect(s.h.fillTextLog).toContain('you are here');
    M.setHere(['not-in-this-view', 5 as any]);
    expect(M.here()).toEqual(['not-in-this-view']);
    M.setHere(null);
    expect(M.here()).toEqual([]);
  });
});
