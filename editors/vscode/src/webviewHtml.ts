// HTML for the map webview: the static page with a CSP and an optional banner. Pure: no `vscode` import.
import * as fs from 'fs';
import * as path from 'path';

export type BannerAction = 'startServe' | 'rebuild' | 'useStatic';

export interface BannerSpec {
  text: string;
  actions: { label: string; action: BannerAction }[];
}

export const CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:";

/** The path `c4mp view` printed: the last non-empty stdout line, absolute, and existing. Else null. */
export function pagePathFrom(viewStdout: string, exists: (p: string) => boolean = (p) => fs.existsSync(p)): string | null {
  const lines = viewStdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  const last = lines[lines.length - 1];
  if (!last || !path.isAbsolute(last)) return null;
  return exists(last) ? last : null;
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * The banner stands above the page, not over it: a column of banner and page, so the page starts below the banner at any
 * banner height (its text wraps in a narrow tab). Comes after the page's own styles, where #root is 100vh high.
 */
export const BANNER_LAYOUT = '<style>body{display:flex;flex-direction:column;height:100vh;overflow:hidden}#root{flex:1 1 0;min-height:0;height:auto}</style>';

function bannerHtml(banner: BannerSpec): string {
  const buttons = banner.actions
    .map((a) => `<button type="button" data-c4mp-action="${a.action}" style="margin-left:8px">${escapeHtml(a.label)}</button>`)
    .join('');
  return (
    '<div id="c4mp-banner" style="flex:none;padding:6px 12px;' +
    'font:13px sans-serif;background:#fff3cd;color:#3d2e00;border-bottom:1px solid #d6b656">' +
    `<span>${escapeHtml(banner.text)}</span>${buttons}</div>${BANNER_LAYOUT}`
  );
}

// host.js exposes window.C4PM_HOST (the spec text says C4MP_HOST; the shipped name is C4PM_HOST).
const BANNER_SCRIPT =
  '<script>(function(){var b=document.getElementById("c4mp-banner");if(!b)return;' +
  'b.addEventListener("click",function(e){var t=e.target;var a=t&&t.getAttribute&&t.getAttribute("data-c4mp-action");' +
  'if(a&&window.C4PM_HOST&&window.C4PM_HOST.post)window.C4PM_HOST.post({c4mp:"banner",action:a});});})();</script>';

/** Page html with one CSP meta first in head and, when given, the banner after body open plus one script at the end of body. */
export function staticPageHtml(pageHtml: string, banner: BannerSpec | null): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`;
  let html = pageHtml;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) html = html.slice(0, head.index + head[0].length) + meta + html.slice(head.index + head[0].length);
  else html = meta + html;
  if (!banner) return html;
  const body = /<body(\s[^>]*)?>/i.exec(html);
  if (body) html = html.slice(0, body.index + body[0].length) + bannerHtml(banner) + html.slice(body.index + body[0].length);
  else html = bannerHtml(banner) + html;
  const end = html.lastIndexOf('</body>');
  return end >= 0 ? html.slice(0, end) + BANNER_SCRIPT + html.slice(end) : html + BANNER_SCRIPT;
}

export interface LiveWrapperOptions {
  url: string;
  port: number;
  nonce: string;
  banner: BannerSpec;
}

/** The live iframe src: `?host=vscode` goes before the `#t=<key>` fragment. */
export function liveFrameSrc(url: string): string {
  const hash = url.indexOf('#');
  const base = hash >= 0 ? url.slice(0, hash) : url;
  const frag = hash >= 0 ? url.slice(hash) : '';
  return `${base.replace(/\?.*$/, '')}?host=vscode${frag}`;
}

const LIVE_STYLE =
  'html,body{margin:0;height:100%;overflow:hidden}' +
  '#c4mp-banner{position:fixed;top:0;left:0;right:0;z-index:2;padding:4px 12px;font:12px sans-serif;background:#e8f1e8;color:#173417;border-bottom:1px solid #9bbf9b}' +
  '#c4mp-banner.warn{background:#fff3cd;color:#3d2e00;border-bottom-color:#d6b656}' +
  '#c4mp-banner button{margin-left:8px}' +
  '#c4mp-frame{position:fixed;top:28px;left:0;right:0;bottom:0;width:100%;height:calc(100% - 28px);border:0}';

/** The live page: a banner and one full-size iframe on the serve. The relay script trusts only the iframe window and its exact origin. */
export function liveWrapperHtml(opts: LiveWrapperOptions): string {
  const origin = `http://127.0.0.1:${opts.port}`;
  const n = opts.nonce;
  const csp = `default-src 'none'; frame-src ${origin}; script-src 'nonce-${n}'; style-src 'nonce-${n}'`;
  const src = liveFrameSrc(opts.url);
  const buttons = opts.banner.actions
    .map((a) => `<button type="button" data-c4mp-action="${a.action}">${escapeHtml(a.label)}</button>`)
    .join('');
  const script =
    '(function(){var vs=acquireVsCodeApi();var f=document.getElementById("c4mp-frame");var b=document.getElementById("c4mp-banner");' +
    `var ORIGIN=${JSON.stringify(origin)};var SRC=${JSON.stringify(src)};var ok=false;var t=null;` +
    'var label=b.firstChild;var saved=label.textContent;' +
    'var reload=document.createElement("button");reload.type="button";reload.textContent="Reload";reload.style.display="none";' +
    'var stat=document.createElement("button");stat.type="button";stat.textContent="Use static map";stat.style.display="none";' +
    'b.appendChild(reload);b.appendChild(stat);' +
    'function arm(){clearTimeout(t);t=setTimeout(function(){if(ok)return;b.className="warn";label.textContent="The live page did not load.";reload.style.display="";stat.style.display="";},15000);}' +
    'reload.addEventListener("click",function(){ok=false;b.className="";label.textContent=saved;reload.style.display="none";stat.style.display="none";f.src=SRC;arm();});' +
    'stat.addEventListener("click",function(){vs.postMessage({c4mp:"banner",action:"useStatic"});});' +
    'b.addEventListener("click",function(e){var a=e.target&&e.target.getAttribute&&e.target.getAttribute("data-c4mp-action");if(a)vs.postMessage({c4mp:"banner",action:a});});' +
    'window.addEventListener("message",function(e){var d=e.data;' +
    'if(e.source===f.contentWindow){if(e.origin!==ORIGIN||!d||typeof d.c4mp!=="string")return;if(d.c4mp==="ready"){ok=true;clearTimeout(t);}vs.postMessage(d);return;}' +
    'if(!d||typeof d.c4mp!=="string")return;if(f.contentWindow)f.contentWindow.postMessage(d,ORIGIN);});arm();})();';
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<style nonce="${n}">${LIVE_STYLE}</style></head><body>` +
    `<div id="c4mp-banner"><span>${escapeHtml(opts.banner.text)}</span>${buttons}</div>` +
    `<iframe id="c4mp-frame" sandbox="allow-scripts allow-same-origin allow-downloads" allow="clipboard-write" referrerpolicy="no-referrer" src="${escapeHtml(src)}"></iframe>` +
    `<script nonce="${n}">${script}</script></body></html>`
  );
}
