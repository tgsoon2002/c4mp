import * as fs from 'fs';
import * as path from 'path';
import { buildView, renderViewHtml } from '../src/page/html';
import { chromeInstalled, runChromeDom } from './helpers/chrome';
import { loadSample } from './helpers/nav-view';
import { WHEN_DRAWN, afterDraw, afterFit } from './helpers/pageWaits';
import { tmpDir } from './helpers/tmp';

// Viewer polish (Dec 12): layout and theme checks that need a real browser. The page is the nav-view sample (arch + io)
// rendered by renderViewHtml; a script after load writes what the page shows into <pre id="__m"> (storage-view-chrome
// pattern). State and rects only, never pixels. Skipped without Chrome.

const chromeIt = chromeInstalled ? it : it.skip;
const CHROME_ARGS = ['--headless', '--disable-gpu', '--hide-scrollbars', '--virtual-time-budget=45000'];   // b1328: room for the bounded polls of helpers/pageWaits (virtual time: costs no real time)
const TIMEOUT = 120000;

// Headless Chrome under --virtual-time-budget runs no animation frames after load (the map draws in rAF): a timer stand-in,
// as layout-chrome.test.ts does, so a requested redraw happens.
const RAF = `<script>window.requestAnimationFrame = function(cb){ return setTimeout(function(){ cb(performance.now()); }, 16); }; window.cancelAnimationFrame = function(id){ clearTimeout(id); };</script>`;

let page = '';
beforeAll(() => {
  page = path.join(tmpDir('c4mp-polish-chrome-'), 'view.html');
});

/** Opens the page at `hash` with `measure` (the body of a function run once the map has drawn, b1328, that returns a JSON value or a
 * promise of one); `head` is markup put first in <head> (runs before the viewer scripts); `html` the page (default: the sample). */
function measure<T>(hash: string, size: string, body: string, extraArgs: string[] = [], head = '', html = renderViewHtml(loadSample())): T {
  const script = `<script>${WHEN_DRAWN}
__whenDrawn(function(){ var write = function(out){ var pre = document.createElement('pre'); pre.id = '__m'; pre.textContent = encodeURIComponent(JSON.stringify(out)); document.body.appendChild(pre); };
var fail = function(e){ write({ err: String(e && e.stack || e) }); };
try { Promise.resolve((function(){ ${body} })()).then(write, fail); } catch (e) { fail(e); } });</script>`;
  const withHead = html.replace('<head>', () => `<head>${RAF}${head}`);
  fs.writeFileSync(page, withHead.replace('</body>', () => `${script}</body>`));
  const dom = runChromeDom([...CHROME_ARGS, ...extraArgs, '--dump-dom', `--window-size=${size}`, `file://${page}${hash}`], { timeout: 45000 });
  const m = dom.match(/<pre id="__m">(.*?)<\/pre>/s);
  if (!m) throw new Error(`measurement element not found in the dumped DOM of ${hash}`);
  const out = JSON.parse(decodeURIComponent(m[1]));
  if (out && out.err) throw new Error(out.err);
  return out as T;
}

interface Box { x: number; y: number; r: number; b: number }
const inside = (a: Box, o: Box) => a.x >= o.x && a.y >= o.y && a.r <= o.r && a.b <= o.b;
const overlaps = (a: Box, o: Box) => a.x < o.r && o.x < a.r && a.y < o.b && o.y < a.b;

// ===== b600: the legend =====
interface LegendM { wrap: Box; closed: Box; open: Box; hitClosed: boolean; hitOpen: boolean; swatches: number; toggles: number; credit: Box; hudTr: Box; summary: string }
const LEGEND = `
var box = function(e){ var r = e.getBoundingClientRect(); return { x: r.left, y: r.top, r: r.right, b: r.bottom }; };
var lg = document.getElementById('legend');
var hit = function(){ var r = lg.getBoundingClientRect(); var e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!e && lg.contains(e); };
var out = { wrap: box(document.getElementById('map-wrap')), closed: box(lg), hitClosed: hit(), summary: lg.querySelector('summary').textContent };
lg.open = true;
out.open = box(lg); out.hitOpen = hit();
var sw = lg.querySelector('.legend-swatch'); var sr = sw.getBoundingClientRect(); var se = document.elementFromPoint(sr.left + sr.width / 2, sr.top + sr.height / 2);
out.hitOpen = out.hitOpen && se === sw;
out.swatches = lg.querySelectorAll('.legend-swatch').length; out.toggles = lg.querySelectorAll('.legend-overlay input').length;
out.credit = box(document.getElementById('made-with')); out.hudTr = box(document.getElementById('hud-tr'));
return out;`;

describe('b600: the legend is a card at the bottom right of the map (real Chrome)', () => {
  for (const [hash, size] of [['#arch', '1280,800'], ['#arch', '1000,800'], ['#io', '1280,800'], ['#io', '1000,800']]) {
    chromeIt(`${hash} at ${size}: visible inside #map-wrap closed and open, on top, clear of the credit link and the camera buttons`, () => {
      const m = measure<LegendM>(hash, size, LEGEND);
      expect(m.summary).toBe('Legend');
      expect(inside(m.closed, m.wrap)).toBe(true);
      expect(inside(m.open, m.wrap)).toBe(true);
      expect(m.closed.b - m.closed.y).toBeGreaterThan(10);
      expect(m.open.b - m.open.y).toBeGreaterThan(m.closed.b - m.closed.y);
      expect(m.hitClosed).toBe(true);
      expect(m.hitOpen).toBe(true);
      expect(m.swatches).toBeGreaterThan(3);
      expect(m.toggles).toBeGreaterThanOrEqual(3);
      expect(overlaps(m.open, m.credit)).toBe(false);
      expect(overlaps(m.open, m.hudTr)).toBe(false);
    }, TIMEOUT);
  }
});

// ===== b780: the theme picked in the settings popup after load reaches every surface =====
// Each surface: [selector, property], read after the pick and compared with a page that loaded in that theme. The canvas
// (the map reads its colours from CSS at draw time) is compared as a whole picture.
const SURFACES: [string, string][] = [
  ['body', 'background-color'], ['body', 'color'], ['#header', 'background-color'], ['#left', 'background-color'],
  ['#panel-col', 'background-color'], ['#map-wrap', 'background-color'], ['#settings-pop', 'background-color'],
  ['#settings-pop .set-l', 'color'], ['#settings-pop .set-title', 'color'], ['#settings-pop .set-status', 'color'],
  ['#search', 'background-color'], ['#search', 'color'], ['#legend', 'background-color'], ['#legend summary', 'color'],
  ['#hud-tr button', 'background-color'], ['#hud-tr button', 'color'], ['.side-toggle', 'background-color'], ['.lt-row', 'color'],
];
interface ThemeM { theme: string; attr: string | null; colours: string[]; canvas: string }
const themeRead = (pick: string | null) => `
var S = window.C4PM_SETTINGS;
document.getElementById('btn-gear').click();
${pick ? `Array.prototype.find.call(document.querySelectorAll('#settings-pop .seg button'), function(b){ return b.textContent === '${pick}'; }).click();` : ''}
${afterDraw(`
  done({ theme: S.get('theme'), attr: document.documentElement.getAttribute('data-theme'), canvas: document.getElementById('map').toDataURL(),
    colours: ${JSON.stringify(SURFACES)}.map(function(s){ var e = document.querySelector(s[0]); return e ? getComputedStyle(e).getPropertyValue(s[1]) : 'missing'; }) });`)}`;
const OS_DARK = ['--force-dark-mode', '--blink-settings=preferredColorScheme=0'];
const OS_LIGHT = ['--blink-settings=preferredColorScheme=1'];   // headless Chrome follows the Mac's appearance: a "light OS" page needs this on a Mac in Dark mode
const ATTR_DARK = `<script>document.documentElement.setAttribute('data-theme', 'dark');</script>`;
const ATTR_LIGHT = `<script>document.documentElement.setAttribute('data-theme', 'light');</script>`;
const rows = (a: ThemeM, b: ThemeM) => SURFACES.map((s, i) => `${s.join(' ')}: ${a.colours[i]} vs ${b.colours[i]}`).filter((_, i) => a.colours[i] !== b.colours[i]);

describe('b780: a theme picked in the settings after load reaches every surface (real Chrome)', () => {
  chromeIt('light OS, Dark picked: every surface and the map look as on a page loaded with data-theme dark', () => {
    const picked = measure<ThemeM>('#arch', '1280,800', themeRead('Dark'), OS_LIGHT);
    const loaded = measure<ThemeM>('#arch', '1280,800', themeRead(null), [], ATTR_DARK);
    const light = measure<ThemeM>('#arch', '1280,800', themeRead(null), OS_LIGHT);
    expect(picked.attr).toBe('dark');
    expect(picked.colours).not.toContain('missing');
    expect(rows(picked, loaded)).toEqual([]);
    expect(picked.canvas === loaded.canvas).toBe(true);
    expect(rows(picked, light).length).toBe(SURFACES.length);   // every surface changed
    expect(picked.canvas === light.canvas).toBe(false);
  }, TIMEOUT);

  chromeIt('OS dark, Light picked: everything is light; System picked again: dark like the OS', () => {
    const osDark = measure<ThemeM>('#arch', '1280,800', themeRead(null), OS_DARK);
    const attrDark = measure<ThemeM>('#arch', '1280,800', themeRead(null), [], ATTR_DARK);
    expect(rows(osDark, attrDark)).toEqual([]);   // the OS-dark and data-theme dark token blocks agree
    const picked = measure<ThemeM>('#arch', '1280,800', themeRead('Light'), OS_DARK);
    const loaded = measure<ThemeM>('#arch', '1280,800', themeRead(null), OS_DARK, ATTR_LIGHT);
    expect(picked.attr).toBe('light');
    expect(rows(picked, loaded)).toEqual([]);
    expect(picked.canvas === loaded.canvas).toBe(true);
    expect(rows(picked, osDark).length).toBe(SURFACES.length);
    const back = measure<ThemeM>('#arch', '1280,800', `Array.prototype.find.call(document.querySelectorAll('#settings-pop .seg button'), function(b){ return b.textContent === 'Light'; }).click(); ${themeRead('System')}`, OS_DARK);
    expect(back.attr).toBeNull();
    expect(rows(back, osDark)).toEqual([]);
    expect(back.canvas === osDark.canvas).toBe(true);
  }, TIMEOUT);
});

// ===== b1204: a theme picked in another open window reaches this one live (the 'storage' event) =====
// The other window is a same-origin iframe of the same file (file:// pages share an origin only with
// --allow-file-access-from-files); it picks Dark through C4PM_SETTINGS.set, so only localStorage connects the two.
const OTHER_WINDOW = (pick: string) => `
if (window !== window.top) return null;   // the iframe runs this script too
var f = document.createElement('iframe');
f.style.cssText = 'position:absolute;left:-2000px;width:800px;height:600px';
f.src = location.href.split('#')[0] + '#arch';
document.body.appendChild(f);
return new Promise(function(done, fail){
  var tries = 0;
  (function wait(){
    var S2 = f.contentWindow && f.contentWindow.C4PM_SETTINGS;
    if (!S2) { if (++tries > 100) { fail(new Error('the iframe viewer did not load')); return; } setTimeout(wait, 50); return; }
    var before = document.documentElement.getAttribute('data-theme');
    S2.set('theme', '${pick}');
    // the 'storage' event arrives asynchronously: wait until this window shows the picked theme, then read it
    var seen = 0;
    (function got(){
      if (document.documentElement.getAttribute('data-theme') !== '${pick}' && ++seen < 100) { setTimeout(got, 50); return; }
      Promise.resolve((function(){ ${themeRead(null)} })()).then(function(m){ m.before = before; done(m); }, fail);
    })();
  })();
});`;

describe('b1204: a theme picked in another open window is followed live (real Chrome)', () => {
  chromeIt('light OS, Dark picked in the other window: this page looks as a page loaded with data-theme dark, no reload', () => {
    const m = measure<ThemeM & { before: string | null }>('#arch', '1280,800', OTHER_WINDOW('dark'), ['--allow-file-access-from-files']);
    const loaded = measure<ThemeM>('#arch', '1280,800', themeRead(null), [], ATTR_DARK);
    expect(m.before).toBeNull();
    expect(m.theme).toBe('dark');
    expect(m.attr).toBe('dark');
    expect(rows(m, loaded)).toEqual([]);
    expect(m.canvas === loaded.canvas).toBe(true);
  }, TIMEOUT);
});

// ===== b893: under prefers-reduced-motion a dive jumps: no camera flight, no easing open =====
interface DiveM { id: string; early: { cam: number[]; animating: boolean }; late: { cam: number[]; animating: boolean } }
const DIVE = (hash: string) => `
var S = window.C4PM_STATE, M = window.C4PM_MAP, D = window.C4PM_DATA;
var leaf = function(x){ return x.children && x.children.length ? leaf(x.children[0]) : x; };
var n = ${hash === '#io' ? 'leaf(S.data.root)' : 'S.data.root.children.filter(function(c){ return c.children && c.children.length; })[0]'};   // io: a screen
var cam = function(){ var c = S.map.cam; return [c.s, c.tx, c.ty].map(function(v){ return Math.round(v * 1000) / 1000; }); };
M.flyTo(n.id);
return new Promise(function(done){
  setTimeout(function(){
    var early = { cam: cam(), animating: !!S.map.animating };
    setTimeout(function(){ done({ id: n.id, early: early, late: { cam: cam(), animating: !!S.map.animating } }); }, 2000);
  }, 60);
});`;

describe('b893: prefers-reduced-motion makes a dive jump (real Chrome)', () => {
  for (const hash of ['#arch', '#io']) {
    chromeIt(`${hash}: reduced motion, 60 ms after flyTo the camera and the openness are already final`, () => {
      const m = measure<DiveM>(hash, '1280,800', DIVE(hash), ['--force-prefers-reduced-motion']);
      expect(m.early.cam).toEqual(m.late.cam);
      expect(m.early.animating).toBe(false);
      expect(m.late.animating).toBe(false);
    }, TIMEOUT);
    chromeIt(`${hash}: without the preference the dive still flies (mid-flight at 60 ms)`, () => {
      const m = measure<DiveM>(hash, '1280,800', DIVE(hash));
      expect(m.early.cam).not.toEqual(m.late.cam);
    }, TIMEOUT);
  }
});

// ===== b1289: flyTo before the first size must not leave a NaN camera =====
const HOLD_SIZE = `<script>(function(){
  var Orig = window.ResizeObserver, held = [], go = false;
  window.ResizeObserver = function(cb){
    return new Orig(function(entries, observer){
      var run = function(){ cb.call(this, entries, observer); };
      if (go) run(); else held.push(run);
    });
  };
  window.__letSize = function(){ go = true; var q = held.splice(0); for (var i = 0; i < q.length; i++) q[i](); };
})();</script>`;
interface PendingFlyM { cam: number[]; want: number[] }
interface NanFitM { cam: number[] }

describe('b1289: flyTo before first size does not NaN the camera (real Chrome)', () => {
  chromeIt('#arch: flyTo while ResizeObserver is held, then let size, camera matches fitCam', () => {
    const body = `
var S = window.C4PM_STATE, M = window.C4PM_MAP, CAM = window.C4PM_CAM;
var n = S.data.root.children.filter(function(c){ return c.children && c.children.length; })[0];
M.flyTo(n.id);
window.__letSize();
return new Promise(function(done){
  setTimeout(function(){
    var c = S.map.cam, want = CAM.fitCam(CAM.worldOf(n));
    done({ cam: [c.s, c.tx, c.ty], want: [want.s, want.tx, want.ty] });
  }, 2000);
});`;
    const m = measure<PendingFlyM>('#arch', '1280,800', body, [], HOLD_SIZE);
    expect(m.cam.every(Number.isFinite)).toBe(true);
    expect(Math.abs(m.cam[0] - m.want[0])).toBeLessThanOrEqual(0.01);
    expect(Math.abs(m.cam[1] - m.want[1])).toBeLessThanOrEqual(0.01);
    expect(Math.abs(m.cam[2] - m.want[2])).toBeLessThanOrEqual(0.01);
  }, TIMEOUT);
  chromeIt('#arch: NaN camera then Fit is finite', () => {
    const body = `
var S = window.C4PM_STATE;
S.map.cam = { s: NaN, tx: NaN, ty: NaN };
document.getElementById('btn-fit').click();
return new Promise(function(done){
  // b1328: wait (bounded) until the camera is finite instead of a fixed 1000 ms; a camera that stays NaN is still reported
  var tries = 0;
  (function poll(){
    var c = S.map.cam, v = [c.s, c.tx, c.ty];
    if (v.every(Number.isFinite) || ++tries > 100) done({ cam: v }); else setTimeout(poll, 100);
  })();
});`;
    const m = measure<NanFitM>('#arch', '1280,800', body);
    expect(m.cam.every(Number.isFinite)).toBe(true);
  }, TIMEOUT);
});

// ===== b781: an IO app frame grows to fit its title (sim-demo-shop: 'Shop MCP', one tool, was cut to 'Shop …' at Fit) =====
const FIXTURE = path.join(__dirname, 'fixtures', 'sim-demo-shop');
// Every text the canvas draws, logged from before the viewer scripts; the log is reset before the Fit draw.
const TEXTS = `<script>window.__texts = []; (function(){ var f = CanvasRenderingContext2D.prototype.fillText;
CanvasRenderingContext2D.prototype.fillText = function(t){ window.__texts.push(String(t)); return f.apply(this, arguments); }; })();</script>`;
interface FitM { frames: { id: string; title: string; w: number }[]; texts: string[] }
/** measure() again (up to 3 runs) when the map never got a size in that Chrome run (diag.draws 0, cam null: headless Chrome under
 * load sometimes never lays the canvas out, so there is nothing to wait for; seen as cw 0, ch 0 in b1328). A run that did draw is
 * never repeated, so a real fault (a title not drawn) still fails. */
function measureSized<T extends { diag?: { draws: number } }>(hash: string, size: string, body: string, head: string, html: string): T {
  const once = (last: boolean): (T & { err?: string }) | null => {
    try { return measure<T & { err?: string }>(hash, size, body, [], head, html); } catch (e) { if (last) throw e; return null; }   // a script that threw (no map) leaves no result
  };
  let m = once(false);
  for (let i = 1; i < 3 && (!m || m.err || (m.diag && m.diag.draws === 0)); i++) m = once(i === 2) ?? m;
  return m as T;
}
// b1327/b1328: afterFit (helpers/pageWaits) clicks Fit and waits for a real drawn frame with text instead of a fixed timer;
// window.__texts then holds the text of that very draw (no second draw: a repeat draw once wrote none, texts []).
const FIT = afterFit(`
  var IOV = window.C4PM_IOVIEW, nav = window.C4PM_DATA.nav;
  var MP = window.C4PM_STATE.map;   // not M: the wait's own M would be shadowed by the hoisted var
  done({ texts: window.__texts, diag: { cw: MP.cw, ch: MP.ch, draws: MP.draws, cam: MP.cam }, frames: nav.groups.map(function(g){ return { id: g.fqn, title: g.title, w: IOV.rect(g.fqn).w }; }) });`);

// b1205: every screen entry whose frame is on the canvas; zoom > 1 zooms the camera about the 'Order confirmation' frame after Fit
const SCREENS = (zoom: number) => afterFit(`
  var nav = window.C4PM_DATA.nav, S = window.C4PM_STATE;
  var c = S.map.cam, cv = document.getElementById('map'), oc = window.C4PM_IOVIEW.rect(nav.groups.map(function(g){ return g.entries; }).flat().find(function(e){ return e.title === 'Order confirmation'; }).fqn);
  var cx = (oc.x + oc.w / 2) * c.s + c.tx, cy = (oc.y + oc.h / 2) * c.s + c.ty;
  c.tx = cx - (cx - c.tx) * ${zoom}; c.ty = cy - (cy - c.ty) * ${zoom}; c.s *= ${zoom};
  window.__texts = []; S.draw(performance.now());
  var all = [], vis = [];
  nav.groups.forEach(function(g){ g.entries.forEach(function(e){ if (e.kind === 'screen') all.push(e); }); });
  all.forEach(function(e){ var r = window.C4PM_IOVIEW.rect(e.fqn), x = r.x * c.s + c.tx, y = r.y * c.s + c.ty, w = r.w * c.s;
    if (x < cv.clientWidth && x + w > 0 && y < cv.clientHeight && y + r.h * c.s > 0) vis.push(e.title); });
  done({ texts: window.__texts, frames: [], screens: vis, diag: { draws: S.map.draws } });`);

describe('b781: an IO app frame is wide enough for its title at Fit (real Chrome, sim-demo-shop)', () => {
  let shopHtml = '';
  beforeAll(() => {
    if (!chromeInstalled) return;
    const root = path.join(tmpDir('c4mp-polish-shop-'), 'shop');
    fs.cpSync(FIXTURE, root, { recursive: true });
    fs.mkdirSync(path.join(root, '.git'));
    shopHtml = buildView({ repo: root }).html;
  }, TIMEOUT);

  for (const size of ['1280,800', '1600,1000', '1000,800']) {
    chromeIt(`${size}: every frame title is drawn whole, 'Shop MCP' too`, () => {
      const m = measureSized<FitM & { diag?: { draws: number } }>('#io', size, FIT, TEXTS, shopHtml);
      expect(m.frames.map(f => f.title)).toContain('Shop MCP');
      for (const f of m.frames) {
        if (!m.texts.includes(f.title)) throw new Error(`'${f.title}' not drawn whole; frames ${JSON.stringify(m.frames)}; texts ${JSON.stringify(m.texts)}; map ${JSON.stringify((m as FitM & { diag?: unknown }).diag)}`);
      }
    }, TIMEOUT);
  }

  // b1205: the title of every screen (in its title bar, or written above a small frame) is drawn whole, at Fit and zoomed in
  for (const [size, zoom] of [['1280,800', 1], ['1600,1000', 1], ['1000,800', 1], ['1280,800', 2.5], ['1280,800', 3.7], ['1000,800', 4.5], ['1280,800', 6]] as const) {
    chromeIt(`b1205 ${size}, Fit x ${zoom}: every screen title is drawn whole ('Order confirmation' was cut to 'Order confir…')`, () => {
      const m = measureSized<FitM & { screens: string[]; diag?: { draws: number } }>('#io', size, SCREENS(zoom), TEXTS, shopHtml);
      expect(m.screens).toContain('Order confirmation');
      for (const t of m.screens) expect({ title: t, drawn: m.texts.includes(t) }).toEqual({ title: t, drawn: true });
    }, TIMEOUT);
  }
});
