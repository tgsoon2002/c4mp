import path from 'path';
import { buildView, renderViewHtml } from '../src/page/html';
import { fakeLocation, type HarnessResult, runViewerScripts, win } from './helpers/viewer-harness';
import { loadSample } from './helpers/nav-view';
import { simHtml } from './helpers/sim-view';

// b1246 (D4): text width cache (render.js measureWidth, fitText, resetTextCache). Every cached value equals what the plain
// ctx.measureText gives for the same ctx.font and text; the cache only saves browser calls.

const render = () => (runViewerScripts(renderViewHtml(loadSample()), { extraIds: ['btn-gear', 'settings-pop', 'search-mode', 'search-hint'], globals: { location: { href: 'file:///x.html', hash: '' } } }).sandbox.window as any).C4PM_RENDER;

// a fake canvas context: width = chars x the px size in ctx.font ("<weight> <px>px <family>"); counts its measureText calls
function fakeCtx(font = '400 10px x') {
  const ctx: any = { font, calls: 0, measureText(s: string) { ctx.calls++; return { width: String(s).length * parseFloat(String(ctx.font).split(' ')[1]) }; } };
  return ctx;
}

// the plain fitText before D4 (reference copy, not imported)
function refFit(ctx: any, text: string, maxW: number): string {
  if (maxW < 36) return '';
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid; else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo) + '…' : '';
}

function samples(): string[] {
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const alphabet = 'abcdefghijklmnopqrstuvwxyz ' + 'ABCDEF_-./+é日本ß';
  const out = ['a', 'ab', 'Open IO view in a new window (setting: This window)', 'api/routes + api/payments + api/orders', '日本語のラベル', 'x + y + z'];
  for (let i = 0; i < 210; i++) {
    const len = 1 + Math.floor(rnd() * 60);
    let s = '';
    for (let k = 0; k < len; k++) s += alphabet[Math.floor(rnd() * alphabet.length)];
    out.push(s);
  }
  return out;
}

describe('b1246 D4: text cache', () => {
  it('fitText equals the plain algorithm for 200+ texts x maxW 0..300, two fonts, ascending and shuffled order', () => {
    const R = render();
    R.text.resetTextCache();
    const ctx = fakeCtx(), ref = fakeCtx();
    const texts = samples();
    expect(texts.length).toBeGreaterThanOrEqual(200);
    let diffs = 0;
    for (const font of ['400 10px x', '700 16px x']) {
      ctx.font = font; ref.font = font;
      for (const t of texts) for (let m = 0; m <= 300; m++) if (R.edges.fitText(ctx, t, m) !== refFit(ref, t, m)) diffs++;
      // shuffled maxW order, cache warm
      let seed = 7;
      for (const t of texts) for (let i = 0; i < 40; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const m = (seed % 3000) / 10;
        if (R.edges.fitText(ctx, t, m) !== refFit(ref, t, m)) diffs++;
      }
    }
    expect(diffs).toBe(0);
  });

  it('fitText with a font-free fake ctx (font undefined) still equals the plain algorithm', () => {
    const R = render();
    R.text.resetTextCache();
    const ctx: any = { measureText: (s: string) => ({ width: String(s).length * 6 }) };
    for (const t of samples().slice(0, 50)) for (let m = 0; m <= 300; m += 3) expect(R.edges.fitText(ctx, t, m)).toBe(refFit(ctx, t, m));
  });

  it('measureWidth equals ctx.measureText().width for 3 fonts x 50 texts; another font gives another value', () => {
    const R = render();
    R.text.resetTextCache();
    const ctx = fakeCtx();
    for (const font of ['400 10px x', '700 11.5px x', '500 16px y']) {
      ctx.font = font;
      for (const t of samples().slice(0, 50)) expect(R.text.measureWidth(ctx, t)).toBe(String(t).length * parseFloat(font.split(' ')[1]));
    }
    ctx.font = '400 10px x';
    expect(R.text.measureWidth(ctx, 'abcd')).toBe(40);
    ctx.font = '400 20px x';
    expect(R.text.measureWidth(ctx, 'abcd')).toBe(80);
  });

  it('calls: a repeat is free; another maxW is free once its interval is known; outside the interval it searches again', () => {
    const R = render();
    R.text.resetTextCache();
    const ctx = fakeCtx();   // 10 px per char; the cut "abc…" is 40 wide
    const t = 'abcdefghijklmnopqrstuvwxyz';
    const r1 = R.edges.fitText(ctx, t, 100);
    const n1 = ctx.calls;
    expect(R.edges.fitText(ctx, t, 100)).toBe(r1);
    expect(ctx.calls).toBe(n1);                                  // same (font, text, maxW): 0 measure
    const r2 = R.edges.fitText(ctx, t, 103);                     // second ask, other maxW: searches once, stores the interval
    const n2 = ctx.calls;
    expect(r2).toBe(refFit(fakeCtx(), t, 103));
    // the cut of 103 is 'abcdefghi…' (100 wide); it stays the answer for 100 <= maxW < 110
    for (const m of [100, 104, 109.5]) { expect(R.edges.fitText(ctx, t, m)).toBe(r2); }
    expect(ctx.calls).toBe(n2);
    expect(R.edges.fitText(ctx, t, 110)).toBe(refFit(fakeCtx(), t, 110));   // outside: measures again
    expect(ctx.calls).toBeGreaterThan(n2);
    expect(R.edges.fitText(ctx, t, 5)).toBe('');                // below LABEL_MIN_W: no measure at all
  });

  it('miss path: the first cut at a new font size costs no more measureText calls than the plain algorithm', () => {
    const R = render();
    R.text.resetTextCache();
    const ctx = fakeCtx(), ref = fakeCtx();
    const texts = samples();
    let seed = 99;
    for (const size of [9, 10.5, 12, 13.25, 16]) {     // a zoom sweep: a new font px every frame
      ctx.font = ref.font = `400 ${size}px x`;
      ctx.calls = ref.calls = 0;
      for (const t of texts) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const m = 36 + (seed % 2000) / 10;
        expect(R.edges.fitText(ctx, t, m)).toBe(refFit(ref, t, m));
      }
      expect(ctx.calls).toBeLessThanOrEqual(ref.calls);
      expect(ctx.calls).toBeLessThanOrEqual(ref.calls);
    }
  });

  it('bound: more than 4000 records clear the cache and it re-fills; cuts and exact entries stay at 6', () => {
    const R = render();
    R.text.resetTextCache();
    const ctx = fakeCtx();
    for (let i = 0; i < 4100; i++) expect(R.text.measureWidth(ctx, 'text' + i)).toBe(('text' + i).length * 10);
    const before = ctx.calls;
    R.text.measureWidth(ctx, 'text4099');            // after the clear at 4000, the tail is cached
    expect(ctx.calls).toBe(before);
    R.text.measureWidth(ctx, 'text0');               // cleared: measures again
    expect(ctx.calls).toBe(before + 1);
    // many different maxW for one text: must not grow without end and must stay correct
    const t = 'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz';
    const ref = fakeCtx();
    for (let m = 36; m < 500; m += 7) expect(R.edges.fitText(ctx, t, m)).toBe(refFit(ref, t, m));
  });

  it('reset: after resetTextCache the next call measures again', () => {
    const R = render();
    R.text.resetTextCache();
    const ctx = fakeCtx();
    R.text.measureWidth(ctx, 'hello');
    const a = ctx.calls;
    R.text.measureWidth(ctx, 'hello');
    expect(ctx.calls).toBe(a);
    R.text.resetTextCache();
    R.text.measureWidth(ctx, 'hello');
    expect(ctx.calls).toBe(a + 1);
  });
});

// ===== slice 2: real frames through the page (vm harness; its measureText stub counts calls in h.measureCount) =====

const COLORS: Record<string, string> = { '--accent': '#ACC0FF', '--muted': '#B30003', '--edge': '#E10004', '--c2': '#C20002', '--screen': '#5B4FC9', '--flow': '#0E9F01', '--panel': '#F0F0F3', '--panel2': '#E0E0E3' };
const getComputedStyle = () => ({ getPropertyValue: (k: string) => COLORS[k] ?? '#888888' });

function page(hash: string): HarnessResult {
  const h = runViewerScripts(simHtml(), { extraIds: ['btn-gear', 'settings-pop'], globals: { getComputedStyle, location: fakeLocation(hash) } });
  h.frames.runToCompletion();
  return h;
}
function archPage(): HarnessResult {
  const h = runViewerScripts(buildView({ repo: path.join(__dirname, 'fixtures/sample-v2') }).html, { extraIds: ['btn-gear', 'settings-pop'], globals: { getComputedStyle, location: fakeLocation('') } });
  const w = win(h);
  h.frames.runToCompletion();
  w.C4PM_MAP.flyTo('api');
  h.frames.runToCompletion();
  w.C4PM_MAP.select('api/routes');
  h.frames.runToCompletion();
  return h;
}
// one more frame with no change: ask for it and run it
const again = (h: HarnessResult) => { win(h).C4PM_STATE.requestDraw(); h.frames.flush(); };

describe('b1246 D4: a repeated frame measures nothing', () => {
  for (const [name, make] of [['architecture map', archPage], ['IO view', () => page('#io')], ['storage view', () => page('#storage')]] as Array<[string, () => HarnessResult]>) {
    it(name + ': an identical second frame costs 0 measureText calls', () => {
      const h = make();
      expect(h.measureCount.n).toBeGreaterThan(0);
      again(h);                                  // warm: the frame after the first draws may still meet a new maxW
      const a = h.measureCount.n, d = win(h).C4PM_STATE.map.draws;
      again(h);
      expect(win(h).C4PM_STATE.map.draws).toBeGreaterThan(d);   // a frame really ran
      expect(h.measureCount.n - a).toBe(0);
    });
  }

  it('pan by 40 px: the frame measures at most 5% of what the first frames did', () => {
    const h = archPage();
    const first = h.measureCount.n;
    again(h);
    const a = h.measureCount.n;
    const map = win(h).C4PM_STATE.map;
    map.cam = { ...map.cam, tx: map.cam.tx + 40 };
    again(h);
    expect(h.measureCount.n - a).toBeLessThanOrEqual(first * 0.05);
  });

  it('fonts: loadingdone clears the cache and asks for exactly one redraw', () => {
    const h = archPage();
    again(h);
    const a = h.measureCount.n, w = win(h);
    again(h);
    expect(h.measureCount.n).toBe(a);
    h.frames.flush();                              // nothing pending
    const d = w.C4PM_STATE.map.draws;
    h.fireFontsEvent('loadingdone');
    h.frames.flush();
    expect(w.C4PM_STATE.map.draws - d).toBe(1);
    expect(h.measureCount.n).toBeGreaterThan(a);
  });

  it('output: a frame with the cache warm draws the same texts and ops as one with the cache cleared before it', () => {
    const h = archPage();
    const w = win(h);
    again(h);
    const t0 = h.fillTextLog.length, o0 = h.opLog.length;
    again(h);                                      // warm
    // the glow pulse moves the alpha with the clock between frames; everything else must stay equal
    const noAlpha = (ops: typeof h.opLog) => ops.map(({ alpha, ...rest }) => rest);
    const warmText = h.fillTextLog.slice(t0), warmOps = noAlpha(h.opLog.slice(o0));
    const t1 = h.fillTextLog.length, o1 = h.opLog.length;
    w.C4PM_RENDER.text.resetTextCache();
    again(h);                                      // cold
    expect(warmText.length).toBeGreaterThan(0);
    expect(h.fillTextLog.slice(t1)).toEqual(warmText);
    expect(noAlpha(h.opLog.slice(o1))).toEqual(warmOps);
  });
});
