// Builds the promo page story chapters and their rail buttons from
// story/chapters.json, using one chapter template, and writes them into
// index.html between the story:start/end and rail:start/end markers.
// The output stays plain HTML, so search engines, link previews and
// visitors without JavaScript still see every chapter.
// media is one image or video, or a list of images shown side by side.
// Run from the repo root: node tools/build-story.mjs  (add --check to only verify)
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('..', import.meta.url);
const page = new URL('index.html', root);
const { chapters } = JSON.parse(readFileSync(new URL('story/chapters.json', root), 'utf8'));
const attr = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const N = chapters.length;

const media = m => {
  if (Array.isArray(m)) return `<div class="shots">` + m.map(x => media({ ...x, half: true })).join('') + `</div>`;
  if (m.type === 'video') {
    return `<video class="shot vid" src="${attr(m.src)}" poster="${attr(m.poster)}" width="${m.width}" height="${m.height}" muted loop playsinline preload="none" controls aria-label="${attr(m.label)}"></video>`;
  }
  const srcset = m.src800 ? ` srcset="${attr(m.src800)} 800w, ${attr(m.src)} ${m.width}w" sizes="${m.half ? '(max-width: 700px) 45vw, 380px' : '(max-width: 700px) 90vw, 780px'}"` : '';
  return `<img class="shot" src="${attr(m.src)}"${srcset} alt="${attr(m.alt)}" width="${m.width}" height="${m.height}" loading="lazy">`;
};

const logos = l => !l ? '' :
  `<div class="works"><span>${l.lead}</span>` +
  l.items.map(i => `<img src="${attr(i.src)}" alt="${attr(i.name)}" title="${attr(i.name)}" width="22" height="22" loading="lazy">`).join('') +
  (l.tail ? `<span>${l.tail}</span>` : '') + `</div>`;

const buttons = b => !b?.length ? '' :
  `<div class="btns">` + b.map((x, i) => `<a class="b ${i ? 'b2' : 'b1'}" href="${attr(x.href)}">${x.text}</a>`).join('') + `</div>`;

// The one chapter template.
const chapter = (c, i) => {
  const tag = [c.label, c.isNew && '<b>New</b>'].filter(Boolean).join(' · ');
  return `  <article class="ch panel"${c.id ? ` id="${attr(c.id)}"` : ''}>` +
    `<div class="n">${i + 1} of ${N}${tag ? ' · ' + tag : ''}</div>` +
    `<h2>${c.title}</h2>` +
    (c.text ? `<p>${c.text}</p>` : '') +
    logos(c.logos) +
    media(c.media) +
    buttons(c.buttons) +
    (c.note ? `<p class="note">${c.note}</p>` : '') +
    `</article>`;
};

const rail = chapters.map((c, i) => ` <button type="button" data-i="${i + 1}"><span>${c.rail}</span><i></i></button>`).join('\n');

const swap = (html, name, body) => {
  const re = new RegExp(`(<!-- ${name}:start[^>]*-->\\n)[\\s\\S]*?(\\n[ ]*<!-- ${name}:end -->)`);
  if (!re.test(html)) throw new Error(`Markers for "${name}" not found in index.html`);
  return html.replace(re, (_, a, b) => a + body + b);
};

const before = readFileSync(page, 'utf8');
let after = swap(before, 'story', chapters.map(chapter).join('\n'));
after = swap(after, 'rail', rail);

if (process.argv.includes('--check')) {
  if (after !== before) { console.error('index.html is out of date: run node tools/build-story.mjs'); process.exit(1); }
  console.log('index.html matches story/chapters.json');
} else {
  writeFileSync(page, after);
  console.log(`Wrote ${N} chapters into index.html`);
}
