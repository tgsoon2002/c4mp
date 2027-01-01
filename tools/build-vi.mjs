// Builds vi/index.html, the Vietnamese home page, from index.html and
// tools/vi.json (English text on the left, Vietnamese on the right).
// Edit index.html first, add or change the line in tools/vi.json, then run
//   node tools/build-vi.mjs          (add --check to only verify)
// It stops when an English text has no Vietnamese, or a line is no longer used.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const root = new URL('..', import.meta.url);
const read = p => readFileSync(new URL(p, root), 'utf8');
const { text, attr, script, same } = JSON.parse(read('tools/vi.json'));
const en = read('index.html');
let vi = en;
const bad = [];
const all = (a, b) => { if (!vi.includes(a)) bad.push('not on the page any more: ' + a); else vi = vi.replaceAll(a, () => b); };
const SITE = 'https://tgsoon2002.github.io/c4mp/';

// the language button, and no jump to Vietnamese from the Vietnamese page
vi = vi.replace(/<!-- lang:start -->[\s\S]*?<!-- lang:end -->/, `<!-- lang:start -->
<nav class="lang" aria-label="Ngôn ngữ"><a href="~/" hreflang="en" lang="en" data-lang="en">English</a><a href="./" hreflang="vi" lang="vi" data-lang="vi" aria-current="true">Tiếng Việt</a></nav>
<!-- lang:end -->`);
all(`<script>try{if(localStorage.getItem('c4mp-lang')==='vi')location.replace('vi/'+location.hash)}catch(e){}</script>\n`, '');
all('<html lang="en" ', '<html lang="vi" ');
all(`<link rel="canonical" href="${SITE}">`, `<link rel="canonical" href="${SITE}vi/">`);
all(`<meta property="og:url" content="${SITE}">`, `<meta property="og:url" content="${SITE}vi/">\n<meta property="og:locale" content="vi_VN">`);

for (const [a, b] of Object.entries(text)) all('>' + a + '<', '>' + b + '<');
for (const [a, b] of Object.entries(attr)) all('="' + a + '"', '="' + b + '"');
for (const [a, b] of Object.entries(script)) all(a, b);

// one folder deeper
vi = vi.replace(/(srcset)="([^"]+)"/g, (m, k, v) => `${k}="${v.replace(/(^|, )assets\//g, '$1../assets/')}"`)
  .replace(/(src|href|poster)="(assets|learn|docs|lite|demo)\//g, '$1="../$2/')
  .replaceAll('href="~/"', 'href="../"');
vi = vi.replace('<!doctype html>\n', '<!doctype html>\n<!-- Made from ../index.html by tools/build-vi.mjs. Do not edit here. -->\n');

// anything still in English?
const nodes = h => new Set(h.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<(code|pre)\b[^>]*>[\s\S]*?<\/\1>/g, '<x>').split(/<[^>]*>/).map(s => s.trim()).filter(s => /[A-Za-z]{2}/.test(s)));
const attrs = h => new Set([...h.matchAll(/\b(?:alt|title|aria-label)="([^"]+)"/g)].map(m => m[1]));
const keep = new Set(same);
for (const f of [nodes, attrs]) { const e = f(en); for (const s of f(vi)) if (e.has(s) && !keep.has(s)) bad.push('no Vietnamese yet: ' + s); }
if (bad.length) { console.error(bad.join('\n')); process.exit(1); }

const out = new URL('vi/index.html', root);
if (process.argv.includes('--check')) { if (read('vi/index.html') !== vi) { console.error('vi/index.html is out of date: run node tools/build-vi.mjs'); process.exit(1); } console.log('vi/index.html is up to date'); }
else { mkdirSync(new URL('vi/', root), { recursive: true }); writeFileSync(out, vi); console.log('wrote vi/index.html'); }
