import path from 'path';
import { buildView, renderViewHtml } from '../src/page/html';
import { TOOL_VERSION } from '../src/constants';
import { byId as el, type FakeEl, type HarnessResult, runViewerScripts, win } from './helpers/viewer-harness';

// P33 (b774): the settings popup "Report a problem" row, run in the fake DOM like viewer-settings.test.ts.

const IDS = ['btn-details', 'details-pop', 'btn-gear', 'settings-pop', 'search-mode', 'search-hint'];
const VERSION = TOOL_VERSION.replace(/^c4mp@/, '');

function setup(store: Record<string, string> = {}, oldPage = false, extra: Record<string, unknown> = {}) {
  const { model } = buildView({ repo: path.join(__dirname, 'fixtures/sample-v2') });
  const ls = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = String(v); },
    removeItem: (k: string) => { delete store[k]; },
  };
  let html = renderViewHtml(model);
  if (oldPage) html = html.replace(`,"toolVersion":${JSON.stringify(TOOL_VERSION)}`, '');
  const copied: string[] = [];
  const h = runViewerScripts(html, {
    extraIds: IDS,
    globals: {
      localStorage: ls,
      Promise,
      navigator: {
        userAgent: 'Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36',
        clipboard: { writeText: (t: string) => { copied.push(t); return Promise.resolve(); } },
      },
      ...extra,
    },
  });
  const has = (a: any, b: any): boolean => a === b || (a.children ?? []).some((c: any) => has(c, b));
  ['settings-pop', 'details-pop', 'btn-gear', 'btn-details'].forEach(id => {
    const e = (h.sandbox.document as any).getElementById(id);
    if (id.endsWith('pop')) e.hidden = true;
    e.contains = (t: unknown) => has(e, t);
  });
  return { h, store, copied };
}

const pop = (h: HarnessResult) => el(h, 'settings-pop');
const reportRow = (h: HarnessResult) => pop(h).querySelector('.set-report')!;
const btn = (root: FakeEl, text: string): FakeEl => root.querySelectorAll('button').find(b => b.textContent === text)!;

function openReport(h: HarnessResult): FakeEl {
  btn(reportRow(h), 'Report a problem').click();
  return reportRow(h).querySelector('textarea')!;
}

describe('P33 b774 Report a problem', () => {
  it('the popup holds one .set-report row; opening it shows a textarea that starts with the version and the issue hint', () => {
    const { h } = setup();
    expect(pop(h).querySelectorAll('.set-report').length).toBe(1);
    const ta = openReport(h);
    expect(ta).not.toBeNull();
    expect(ta.value.startsWith('c4mp ' + VERSION)).toBe(true);
    expect(ta.value).toContain('Report a problem');
    expect(ta.value).toContain('c4mp bug-report --issue');
    expect(ta.value.trim().endsWith('To open a prefilled GitHub issue, run: c4mp bug-report --issue')).toBe(true);
  });

  it('linux paths and emails in an error message are stripped too (QA)', () => {
    const { h } = setup();
    h.fireWindowEvent('error', { message: 'cannot read /home/bob/proj/secret.ts for someone@example.com', filename: 'app.js' });
    const text = openReport(h).value;
    expect(text).not.toContain('/home/bob');
    expect(text).not.toContain('someone@example.com');
    expect(text).toContain('secret.ts');
  });

  it('a window error is kept without a home path; 25 errors keep only the last 20', () => {
    const { h } = setup();
    h.fireWindowEvent('error', { message: 'boom at /Users/x/x/app.js:1', filename: 'file:///Users/x/x/app.js' });
    let text = openReport(h).value;
    expect(text).toContain('boom');
    expect(text).not.toContain('/Users/x');

    const again = setup().h;
    for (let i = 0; i < 25; i++) again.fireWindowEvent('error', { message: 'err-' + String(i).padStart(2, '0'), filename: 'app.js' });
    text = openReport(again).value;
    expect(text).not.toContain('err-00');
    expect(text).not.toContain('err-04');
    expect(text).toContain('err-05');
    expect(text).toContain('err-24');
  });

  it('the text has no URL scheme, no element title, and no stack', () => {
    const { h } = setup();
    const map = win(h).C4PM_MAP;
    const data = win(h).C4PM_DATA;
    let picked: { id: string; name: string } | null = null;
    (function walk(n: { id: string; name: string; children?: unknown[] }) {
      if (picked || !n) return;
      if (n.name && n.name !== n.id && map.nodeById(n.id)) { picked = { id: n.id, name: n.name }; return; }
      (n.children || []).forEach((c: any) => walk(c));
    })(data.root);
    expect(picked).not.toBeNull();
    map.select(picked!.id);
    h.fireWindowEvent('error', {
      message: 'boom',
      filename: 'app.js',
      error: { stack: 'Error: boom\n    at secretFn (app.js:1:1)' },
    });
    const text = openReport(h).value;
    expect(text).not.toContain('http://');
    expect(text).not.toContain('https://');
    expect(text).toContain(picked!.id);
    expect(text).not.toContain(picked!.name);
    expect(text).not.toContain('secretFn');
    expect(text).not.toMatch(/\n\s+at /);
  });

  it('Copy calls navigator.clipboard.writeText with the same text; Download calls downloadText with c4mp-report.txt', async () => {
    const { h, copied } = setup();
    const text = openReport(h).value;
    btn(reportRow(h), 'Copy').click();
    await Promise.resolve();
    expect(copied).toEqual([text]);
    const downloads: Array<{ name: string; text: string; type: string }> = [];
    win(h).C4PM_CONTROLS.downloadText = (name: string, body: string, type: string) => { downloads.push({ name, text: body, type }); };
    btn(reportRow(h), 'Download .txt').click();
    expect(downloads).toEqual([{ name: 'c4mp-report.txt', text, type: 'text/plain' }]);
  });

  it('an old page without toolVersion still shows the row, with version line c4mp (unknown)', () => {
    const { h } = setup({}, true);
    expect(win(h).C4PM_DATA.toolVersion).toBeUndefined();
    expect(pop(h).querySelectorAll('.set-report').length).toBe(1);
    const text = openReport(h).value;
    expect(text.startsWith('c4mp (unknown)')).toBe(true);
  });
});
