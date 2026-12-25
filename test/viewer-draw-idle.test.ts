import path from 'path';
import { buildView } from '../src/page/html';
import { type HarnessResult, loadViewer, runViewerScripts, win } from './helpers/viewer-harness';
import { loadSample } from './helpers/nav-view';

// b1248 (D6): draw only when needed. A map with a selection and no input draws nothing; the glow still pulses for
// PULSE_ACTIVE_MS (3000 ms) after the last input or change, then settles at its mid value; one frame per request; a hidden tab
// draws nothing. The page counts real frames in C4PM_STATE.map.draws. Time: a fake clock moves performance.now() and the
// frame queue together (the harness's own performance.now() is 0).

interface Rig { h: HarnessResult; w: any; map: any; step(ms: number): void; run(total: number, each?: number): void; draws(): number }

function rig(h: HarnessResult, clock: { t: number }): Rig {
  const w = (h.sandbox as any).window;
  const map = w.C4PM_STATE.map;
  const step = (ms: number) => { clock.t += ms; h.frames.advance(ms); h.frames.flush(); };
  return { h, w, map, step, run: (total, each = 100) => { for (let t = 0; t < total; t += each) step(each); }, draws: () => map.draws };
}

function load(selectId: string | null = 'api/routes'): Rig {
  const clock = { t: 0 };
  const built = buildView({ repo: path.join(__dirname, 'fixtures/sample-v2') });
  const h = runViewerScripts(built.html, { globals: { performance: { now: () => clock.t } } });
  const r = rig(h, clock);
  r.run(500, 50);                                  // first frames, fit camera
  r.w.C4PM_MAP.flyTo('api');                       // open the container: the selection's arrows are drawn
  r.run(1000, 50);
  if (selectId) r.w.C4PM_MAP.select(selectId);
  r.run(5000);                                     // pulse, settle, idle
  return r;
}

describe('b1248 D6: draw only when needed', () => {
  it('a selection idle for 4 s draws nothing; the glow pulsed first', () => {
    const r = load();
    const a = r.draws();
    r.run(4000);
    expect(r.draws() - a).toBe(0);
    // the first 3 s after a change still pulse (a new selection)
    r.w.C4PM_MAP.select('api/payments');
    const b = r.draws();
    r.run(3000);
    expect(r.draws() - b).toBeGreaterThan(5);
    expect(r.draws() - b).toBeLessThanOrEqual(40);
    const c = r.draws();
    r.run(4000);
    expect(r.draws() - c).toBeLessThanOrEqual(8);   // the settle (one mid crossing, <= 0.7 s) ends it
    const d = r.draws();
    r.run(4000);
    expect(r.draws() - d).toBe(0);
  });

  it('a pointermove on the map wakes the loop; it stops again after the window', () => {
    const r = load();
    const a = r.draws();
    (r.h.sandbox as any).document.getElementById('map').dispatch('pointermove', {});
    r.run(300, 50);
    expect(r.draws() - a).toBeGreaterThan(0);
    r.run(5000);
    const b = r.draws();
    r.run(4000);
    expect(r.draws() - b).toBe(0);
  });

  it('five requests in one frame draw once; a request plus a direct draw draw once', () => {
    const r = load();
    const a = r.draws();
    for (let i = 0; i < 5; i++) r.w.C4PM_STATE.requestDraw();
    r.step(16);
    expect(r.draws() - a).toBe(1);
    r.run(5000);
    const b = r.draws();
    r.w.C4PM_STATE.requestDraw();
    r.w.C4PM_STATE.draw();
    r.step(16);
    expect(r.draws() - b).toBe(1);
  });

  it('a hidden tab draws nothing; showing it draws the missed frame once and the loop resumes', () => {
    const r = load(null);
    const doc = r.h.sandbox.document as any;
    doc.visibilityState = 'hidden';
    doc.dispatch('visibilitychange', {});
    const a = r.draws();
    r.w.C4PM_MAP.select('api/routes');
    r.run(5000);
    expect(r.draws() - a).toBe(0);
    r.w.C4PM_STATE.requestDraw();
    r.run(1000);
    expect(r.draws() - a).toBe(0);
    doc.visibilityState = 'visible';
    doc.dispatch('visibilitychange', {});
    r.step(16);
    expect(r.draws() - a).toBe(1);
    r.run(500, 50);
    expect(r.draws() - a).toBeGreaterThan(1);
  });

  it('no glow, no loop: a selected node with no arrows and nothing lit draws once per request', () => {
    const r = load(null);
    const ends = new Set<string>();
    r.w.C4PM_STATE.data.edges.forEach((e: { from: string; to: string }) => { ends.add(e.from); ends.add(e.to); });
    const id = Object.keys(r.w.C4PM_STATE.nodeById).find(k => r.w.C4PM_STATE.nodeById[k].kind === 'component' && !ends.has(k));
    expect(id).toBeDefined();
    r.w.C4PM_MAP.select(id);
    r.run(500, 50);
    const a = r.draws();
    r.run(4000);
    expect(r.draws() - a).toBe(0);
    r.w.C4PM_STATE.requestDraw();
    r.run(4000);
    expect(r.draws() - a).toBe(1);
  });

  it('no glow, no loop: a request draws once (the IO view)', () => {
    // IO view: the renderer pulses nothing
    const clock = { t: 0 };
    const h = loadViewer(loadSample(), { hash: '#io', globals: { performance: { now: () => clock.t } } });
    const io = rig(h, clock);
    io.run(5000);
    const b = io.draws();
    io.w.C4PM_STATE.requestDraw();
    io.run(4000);
    expect(io.draws() - b).toBe(1);
  });
});
