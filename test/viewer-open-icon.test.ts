import { renderViewHtml } from '../src/page/html';
import { runViewerScripts } from './helpers/viewer-harness';
import { loadSample } from './helpers/nav-view';

// Phase 17 E9 S2: Alt+click and the open icon on every box (controls.js wirePointers, render.js drawOpenIcon / openIconHit).

type Msg = Record<string, unknown>;
const ICON_INK = '#0b5fd0';

function setup(vscode: boolean) {
  const posted: Msg[] = [];
  const parent = { postMessage: (m: Msg) => { posted.push(m); } };
  const globals: Record<string, unknown> = { location: { href: 'http://x/', search: vscode ? '?host=vscode' : '', hash: '' } };
  if (vscode) globals.parent = parent;
  const h = runViewerScripts(renderViewHtml(loadSample()), { globals });
  const win = h.sandbox.window as any;
  const all: any[] = [];
  const walk = (n: any) => { all.push(n); (n.children || []).forEach(walk); };
  walk(win.C4PM_DATA.root);
  const withFile = all.find(n => n.file && n.line);
  const noFile = all.find(n => !n.file && n.kind !== 'person' && n.kind !== 'external');
  const selected: string[] = [];
  win.C4PM_MAP.onSelect((n: any) => { if (n) selected.push(n.id); });
  // the hit test is the page's own camera code: here the pointer is always "over" the chosen node, drawn at a known rect
  let hit: any = null;
  win.C4PM_CAM.hitTest = () => hit;
  const click = (n: any, x: number, y: number, extra: Record<string, unknown> = {}) => {
    hit = n;
    h.canvas.dispatch('pointerdown', { pointerId: 1, clientX: x, clientY: y, ...extra });
    h.canvas.dispatch('pointerup', { pointerId: 1, clientX: x, clientY: y, ...extra });
  };
  return { h, win, posted, withFile, noFile, selected, click };
}

const RECT = { x: 100, y: 100, w: 200, h: 80 };   // icon centre (286, 114), radius 8, hit radius 10

describe('E9 S2: openIconHit (pure)', () => {
  const { win, withFile, noFile } = setup(true);
  const hit = win.C4PM_RENDER.beans.openIconHit;
  it('inside and outside the circle', () => {
    expect(hit(withFile, RECT, { x: 286, y: 114 })).toBe(true);
    expect(hit(withFile, RECT, { x: 295, y: 114 })).toBe(true);    // 9 px away: inside the 10 px hit radius
    expect(hit(withFile, RECT, { x: 297, y: 114 })).toBe(false);   // 11 px away
    expect(hit(withFile, RECT, { x: 150, y: 140 })).toBe(false);
  });
  it('false for a node without a file and for a box narrower than 90 px', () => {
    expect(hit(noFile, RECT, { x: 286, y: 114 })).toBe(false);
    expect(hit(withFile, { x: 0, y: 0, w: 89, h: 50 }, { x: 75, y: 14 })).toBe(false);
  });
});

describe('E9 S2: Alt+click and the icon click', () => {
  it('vscode host: Alt+click on a node with a file posts open at its line and does not select', () => {
    const s = setup(true);
    s.click(s.withFile, 150, 140, { altKey: true });
    expect(s.posted).toEqual([{ c4mp: 'open', file: s.withFile.file, line: s.withFile.line }]);
    expect(s.selected).toEqual([]);
  });
  it('vscode host: a click on the open icon posts open and never selects', () => {
    const s = setup(true);
    s.withFile._R = { ...RECT };
    s.click(s.withFile, 286, 114);
    expect(s.posted.length).toBe(1);
    expect(s.selected).toEqual([]);
  });
  it('vscode host: a plain click elsewhere on the box selects and posts nothing', () => {
    const s = setup(true);
    s.withFile._R = { ...RECT };
    s.click(s.withFile, 150, 140);
    expect(s.posted).toEqual([]);
    expect(s.selected).toEqual([s.withFile.id]);
  });
  it('vscode host: Alt+click on a node without a file posts nothing and selects (a normal click)', () => {
    const s = setup(true);
    s.click(s.noFile, 150, 140, { altKey: true });
    expect(s.posted).toEqual([]);
    expect(s.selected).toEqual([s.noFile.id]);
  });
  it('browser host: Alt+click posts nothing and still selects', () => {
    const s = setup(false);
    s.click(s.withFile, 150, 140, { altKey: true });
    expect(s.posted).toEqual([]);
    expect(s.selected).toEqual([s.withFile.id]);
  });
});

describe('E9 S2: drawing the icon', () => {
  const draw = (vscode: boolean, node: (s: ReturnType<typeof setup>) => any, w = 200) => {
    const s = setup(vscode);
    s.h.frames.flush();   // one real frame first: it reads the theme colours drawBubble needs
    const before = s.h.opLog.length;
    s.win.C4PM_RENDER.beans.drawBubble({ n: node(s), R: { ...RECT, w }, a: 1 });
    return s.h.opLog.slice(before).filter(o => o.style === ICON_INK).length;
  };
  it('a vscode host draws it on a wide box with a file', () => {
    expect(draw(true, s => s.withFile)).toBeGreaterThan(0);
  });
  it('a browser host never draws it', () => {
    expect(draw(false, s => s.withFile)).toBe(0);
  });
  it('no icon on a box without a file or narrower than 90 px', () => {
    expect(draw(true, s => s.noFile)).toBe(0);
    expect(draw(true, s => s.withFile, 80)).toBe(0);
  });
});
