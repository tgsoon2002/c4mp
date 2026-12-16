import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BANNER_LAYOUT, pagePathFrom, staticPageHtml, escapeHtml, liveWrapperHtml, liveFrameSrc } from '../editors/vscode/src/webviewHtml';

const CLI = path.join(__dirname, '..', 'dist', 'bin', 'cli.js');
let repo = '';
let page = '';
let stdout = '';

beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-wv-'));
  fs.writeFileSync(path.join(repo, 'a.ts'), 'export function a() { return 1; }\n');
  const env = { ...process.env, C4MP_USER_DIR: path.join(repo, '.user') };
  const out = path.join(repo, 'out.html');
  stdout = execFileSync('node', [CLI, 'view', '--repo', repo, '--out', out], { env, encoding: 'utf8', timeout: 120000 });
  page = fs.readFileSync(out, 'utf8');
}, 150000);

const count = (s: string, re: RegExp): number => (s.match(re) ?? []).length;
const banner = { text: 'Serve is <stopped>.', actions: [{ label: 'Start live serve', action: 'startServe' as const }] };

describe('staticPageHtml', () => {
  it('adds exactly one CSP meta, first child of head, no http(s)', () => {
    const html = staticPageHtml(page, null);
    expect(count(html, /http-equiv="Content-Security-Policy"/g)).toBe(1);
    expect(/<head[^>]*><meta http-equiv="Content-Security-Policy"/.test(html)).toBe(true);
    const content = /Content-Security-Policy" content="([^"]*)"/.exec(html)![1];
    expect(content).not.toMatch(/https?:/);
  });
  it('without a banner the script count is unchanged', () => {
    expect(count(staticPageHtml(page, null), /<script/g)).toBe(count(page, /<script/g));
  });
  it('the banner adds exactly one script and escapes its text', () => {
    const html = staticPageHtml(page, banner);
    expect(count(html, /<script/g)).toBe(count(page, /<script/g) + 1);
    expect(html).toContain('Serve is &lt;stopped&gt;.');
    expect(html).toContain('data-c4mp-action="startServe"');
    expect(/<body[^>]*><div id="c4mp-banner"/.test(html)).toBe(true);
  });
  it('b1279 bug 4: the banner takes its own room above the page, so it covers nothing, also when its text wraps', () => {
    const html = staticPageHtml(page, banner);
    const bar = /<div id="c4mp-banner" style="([^"]*)"/.exec(html)![1];
    expect(bar).not.toMatch(/position:\s*(fixed|absolute)/);
    expect(bar).toContain('flex:none');
    const at = html.indexOf(BANNER_LAYOUT);
    expect(at).toBeGreaterThan(html.lastIndexOf('#root {\n  display: flex'));   // after the page's own rule (100vh), so it wins
    expect(BANNER_LAYOUT).toMatch(/body\{[^}]*flex-direction:column/);
    expect(BANNER_LAYOUT).toMatch(/#root\{[^}]*flex:1 1 0[^}]*height:auto/);
    expect(staticPageHtml(page, null)).not.toContain(BANNER_LAYOUT);
  });
  it('escapeHtml', () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  });
});

describe('pagePathFrom', () => {
  it('the real view stdout gives the written path', () => {
    const p = pagePathFrom(stdout);
    expect(p).not.toBeNull();
    expect(fs.existsSync(p!)).toBe(true);
  });
  it('empty, relative and missing paths give null', () => {
    expect(pagePathFrom('')).toBeNull();
    expect(pagePathFrom('out.html\n')).toBeNull();
    expect(pagePathFrom(path.join(repo, 'nope.html'))).toBeNull();
  });
});

describe('liveWrapperHtml', () => {
  const KEY = 'C'.repeat(43);
  const opts = { url: `http://127.0.0.1:4815/#t=${KEY}`, port: 4815, nonce: 'N0nceValue', banner: { text: 'Live from c4mp serve (embedded) - http://127.0.0.1:4815 <x>', actions: [] } };
  const html = liveWrapperHtml(opts);
  it('CSP has frame-src for that port only and the nonce', () => {
    const csp = /Content-Security-Policy" content="([^"]*)"/.exec(html)![1];
    expect(csp).toBe("default-src 'none'; frame-src http://127.0.0.1:4815; script-src 'nonce-N0nceValue'; style-src 'nonce-N0nceValue'");
    expect(count(html, /frame-src/g)).toBe(1);
  });
  it('iframe keeps ?host=vscode before #t=, with sandbox and no referrer', () => {
    expect(html).toContain(`src="http://127.0.0.1:4815/?host=vscode#t=${KEY}"`);
    expect(liveFrameSrc(opts.url)).toBe(`http://127.0.0.1:4815/?host=vscode#t=${KEY}`);
    expect(html).toContain('sandbox="allow-scripts allow-same-origin allow-downloads"');
    expect(html).toContain('referrerpolicy="no-referrer"');
    expect(count(html, /<iframe/g)).toBe(1);
  });
  it('the relay checks the source window and the exact origin, never posts to *', () => {
    expect(html).toContain('e.source===f.contentWindow');
    expect(html).toContain('e.origin!==ORIGIN');
    expect(html).toContain('typeof d.c4mp!=="string"');
    expect(html).toContain('postMessage(d,ORIGIN)');
    expect(html).not.toContain('"*"');
    expect(html).toContain('15000');
  });
  it('nonce used once per tag, no inline style attribute, banner text escaped', () => {
    expect(count(html, /<script nonce="N0nceValue">/g)).toBe(1);
    expect(count(html, /<style nonce="N0nceValue">/g)).toBe(1);
    expect(count(html, /<script/g)).toBe(1);
    expect(html).not.toMatch(/<[a-z]+ [^>]*style="/);
    expect(html).toContain('(embedded) - http://127.0.0.1:4815 &lt;x&gt;');
  });
});
