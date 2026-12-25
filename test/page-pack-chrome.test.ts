import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildPageModel, pageData, renderViewHtml } from '../src/page/html';
import type { ViewModel } from '../src/types';
import { chromeInstalled, runChromeDom } from './helpers/chrome';
import { WHEN_DRAWN } from './helpers/pageWaits';

// b574: a packed page (C4MP_PAGE_PACK=1, what `view` writes for a big repo) in real Chrome: no page error, window.C4PM_DATA
// is the plain page data, and the map, the IO view and the tree draw the same as on the plain page. Skipped when Chrome is missing.

const chromeIt = chromeInstalled ? it : it.skip;
interface Result { err: string | null; errs: string[]; json: string; map: string; io: string; tree: number }

const ERRS = `<script>window.__errs = [];
(function(){ var ce = console.error; console.error = function(){ window.__errs.push(Array.prototype.map.call(arguments, String).join(' ')); return ce.apply(console, arguments); };
window.addEventListener('error', function(e){ window.__errs.push('error: ' + (e.message || e.type)); }); })();</script>`;

// After load: the data as JSON, the map canvas as a PNG, then the IO view drawn and its canvas, and the tree's row count.
const SCRIPT = `(function(){
var out = { err: null };
var finish = function(){ out.errs = window.__errs; var pre = document.createElement('pre'); pre.id = '__m'; pre.textContent = encodeURIComponent(JSON.stringify(out)); document.body.appendChild(pre); };
${WHEN_DRAWN}
__whenDrawn(function(){ try {
  out.json = window.__json;
  var st = window.C4PM_STATE;
  st.draw(performance.now());
  out.map = st.map.canvas.toDataURL();
  out.tree = document.querySelectorAll('#left *').length;
  window.C4PM_MODE.set('io');
  st.draw(performance.now());
  out.io = st.map.canvas.toDataURL();
} catch (e) { out.err = String(e && e.stack || e); } finish(); });
})();`;

let tmp: string;
let model: ViewModel;

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-pack-chrome-')));
  const repo = path.join(tmp, 'shop');
  fs.cpSync(path.join(__dirname, 'fixtures', 'sim-demo-shop'), repo, { recursive: true });
  fs.mkdirSync(path.join(repo, '.git'));
  model = buildPageModel({ repo }).model;
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.C4MP_PAGE_PACK;
});

function run(pack: boolean): Result {
  process.env.C4MP_PAGE_PACK = pack ? '1' : '0';
  const html = renderViewHtml(model);
  delete process.env.C4MP_PAGE_PACK;
  expect(html.includes('c4mpPacked')).toBe(pack);
  const file = path.join(tmp, pack ? 'packed.html' : 'plain.html');
  // the data as JSON right after the data script, before the viewer links its nodes (parent pointers)
  const at = html.indexOf(';</script>', html.indexOf('window.C4PM_DATA = ')) + 1;
  const withJson = `${html.slice(0, at)}window.__json = JSON.stringify(window.C4PM_DATA);${html.slice(at)}`;
  fs.writeFileSync(file, withJson.replace('<head>', () => `<head>${ERRS}`).replace('</body>', () => `<script>${SCRIPT}</script></body>`));
  const dom = runChromeDom(['--headless', '--disable-gpu', '--dump-dom', '--virtual-time-budget=8000', '--window-size=1400,900', `file://${file}`]);
  const m = dom.match(/<pre id="__m">(.*?)<\/pre>/s);
  if (!m) throw new Error('measurement element not found in dumped DOM');
  return JSON.parse(decodeURIComponent(m[1]));
}

describe('packed page in real Chrome (b574)', () => {
  chromeIt('the packed page has the plain data and draws the map, IO view and tree as the plain page', () => {
    const plain = run(false);
    const packed = run(true);
    expect(packed.err).toBeNull();
    expect(packed.errs).toEqual([]);
    expect(plain.err).toBeNull();
    expect(packed.json).toBe(JSON.stringify(pageData(model)));
    expect(packed.json).toBe(plain.json);
    expect(packed.tree).toBeGreaterThan(0);
    expect(packed.tree).toBe(plain.tree);
    expect(packed.map).toBe(plain.map);
    expect(packed.io).toBe(plain.io);
  }, 180000);
});
