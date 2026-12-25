import { renderViewHtml } from '../src/page/html';
import { runViewerScripts } from './helpers/viewer-harness';
import { loadSample } from './helpers/nav-view';

// Double tap fix (K 2026-12-19): a finger tap may wobble up to 10 px and two taps count within 450 ms and 40 px
// (controls.js wirePointers). A mouse keeps 6 px of path, 350 ms and 20 px.

function setup() {
  const clock = { t: 1000 };
  const h = runViewerScripts(renderViewHtml(loadSample()), { globals: { performance: { now: () => clock.t } } });
  const win = h.sandbox.window as any;
  const node = win.C4PM_DATA.root.children[0];
  win.C4PM_CAM.hitTest = () => node;
  const flown: unknown[] = [];
  win.C4PM_CAM.flyTo = (c: unknown) => { flown.push(c); };
  const selected: string[] = [];
  win.C4PM_MAP.onSelect((n: any) => { if (n) selected.push(n.id); });
  const tap = (x: number, y: number, type: string, wobble: [number, number][] = []) => {
    const ev = (cx: number, cy: number) => ({ pointerId: 1, pointerType: type, clientX: cx, clientY: cy });
    h.canvas.dispatch('pointerdown', ev(x, y));
    let last: [number, number] = [0, 0];
    wobble.forEach(([dx, dy]) => { last = [dx, dy]; h.canvas.dispatch('pointermove', ev(x + dx, y + dy)); });
    clock.t += 80;
    h.canvas.dispatch('pointerup', ev(x + last[0], y + last[1]));
  };
  return { win, clock, tap, flown, selected };
}

describe('double tap on the map (touch and mouse)', () => {
  it('touch: two wobbly taps 28 px and 400 ms apart are a double tap, and the map does not pan', () => {
    const s = setup();
    const cam0 = { ...s.win.C4PM_STATE.map.cam };
    s.tap(100, 100, 'touch', [[3, 2], [5, 4]]);
    s.clock.t += 320;
    s.tap(120, 118, 'touch', [[2, 3]]);
    expect(s.flown.length).toBe(1);
    expect(s.win.C4PM_STATE.map.cam.tx).toBe(cam0.tx);
    expect(s.win.C4PM_STATE.map.cam.ty).toBe(cam0.ty);
  });
  it('mouse: the same two clicks 28 px apart are two single clicks (unchanged)', () => {
    const s = setup();
    s.tap(100, 100, 'mouse');
    s.clock.t += 320;
    s.tap(120, 118, 'mouse');
    expect(s.flown.length).toBe(0);
    expect(s.selected.length).toBe(2);
  });
  it('touch: a drag past 10 px pans and is no tap', () => {
    const s = setup();
    const tx0 = s.win.C4PM_STATE.map.cam.tx;
    s.tap(100, 100, 'touch', [[6, 0], [20, 0], [40, 0]]);
    expect(s.selected.length).toBe(0);
    expect(s.win.C4PM_STATE.map.cam.tx).not.toBe(tx0);
  });
  it('touch: taps 600 ms apart are two single taps', () => {
    const s = setup();
    s.tap(100, 100, 'touch');
    s.clock.t += 520;
    s.tap(100, 100, 'touch');
    expect(s.flown.length).toBe(0);
    expect(s.selected.length).toBe(2);
  });
});
