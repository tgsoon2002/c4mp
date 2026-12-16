// Phase 17 E10 S2: side view HTML (pure). No `vscode` import.
import { esc, htmlShell, renderBoard, renderSettings, renderYou } from '../editors/vscode/src/side/sideHtml';
import type { SettingsViewState } from '../editors/vscode/src/side/sideHtml';
import type { BoardChips, BoardItem } from '../editors/vscode/src/side/boardData';

const chips: BoardChips = { who: 'mine', status: { 'in-progress': true, planned: false } };
const serve = { running: false, port: null, owned: false, embedded: false };
const withProject: SettingsViewState = {
  project: { repo: '/r', dataDir: '/r/.c4mp', legacy: false, source: 'setting' },
  serve,
  theme: 'dark',
  level: 'info',
  versions: { c4mp: '0.12.0', ext: '0.12.0' },
  autoStart: true,
};
const noProject: SettingsViewState = { ...withProject, project: { repo: null, reason: 'none', candidates: [], message: 'No .c4mp folder found.' } };
const items: BoardItem[] = [{ id: 'b1', title: '<b>x</b> & "q"', status: 'in-progress', owner: 'K', board: 'main' }];

describe('esc', () => {
  test('escapes <script>, &, quotes', () => {
    expect(esc('<script>a&b"c\'</script>')).toBe('&lt;script&gt;a&amp;b&quot;c&#39;&lt;/script&gt;');
  });
});

describe('htmlShell', () => {
  test('nonce on the script and style tags only; CSP is default-src none', () => {
    const h = htmlShell('<p>hi</p>', 'abc123');
    expect(h).toContain("default-src 'none'; style-src 'nonce-abc123'; script-src 'nonce-abc123'");
    expect(h.match(/nonce="abc123"/g)).toHaveLength(2);
    expect(h).toMatch(/<style nonce="abc123">/);
    expect(h).toMatch(/<script nonce="abc123">/);
  });
  test('no inline handler anywhere', () => {
    const all = [htmlShell(renderBoard(items, chips, 'K'), 'n'), htmlShell(renderSettings(withProject), 'n'), htmlShell(renderYou({ me: 'K', source: 'file' }), 'n')].join('');
    expect(all).not.toMatch(/\son[a-z]+\s*=/i);
  });
});

describe('renderYou', () => {
  test('initial, name, source text, Change...', () => {
    const h = renderYou({ me: 'kien', source: 'git' });
    expect(h).toContain('>K<');
    expect(h).toContain('You: kien');
    expect(h).toContain('from git user.name');
    expect(h).toContain('Change...');
    expect(renderYou({ me: 'K', source: 'file' })).toContain('from c4mp settings');
  });
  test('not set', () => {
    const h = renderYou({ me: null, source: 'none' });
    expect(h).toContain('You: not set');
    expect(h).toContain('Set your name...');
  });
});

describe('renderSettings', () => {
  test('no project: the message and both buttons, no serve rows', () => {
    const h = renderSettings(noProject);
    expect(h).toContain('No .c4mp folder found.');
    expect(h).toContain('Pick .c4mp folder...');
    expect(h).toContain('Create plan here (c4mp init)');
    expect(h).not.toContain('Live serve');
  });
  test('with project: serve rows, inline port input without onclick, level aria-pressed', () => {
    const h = renderSettings(withProject);
    expect(h).toContain('Live serve');
    expect(h).toContain('Stopped');
    expect(h).toContain('id="port-input"');
    expect(h).toContain('Apply');
    expect(h).toContain('Cancel');
    expect(h).not.toMatch(/onclick/i);
    expect(h).toMatch(/aria-pressed="true"[^>]*>Info</);
    expect(h).toMatch(/aria-pressed="false"[^>]*>Critical</);
    expect(h).toContain('Phase 33, planned');
    expect(h).toContain('c4mp 0.12.0 - extension 0.12.0');
  });
  test('running serve shows the port and a Stop button', () => {
    const h = renderSettings({ ...withProject, serve: { running: true, port: 4815, owned: true, embedded: false } });
    expect(h).toContain('Running on :4815');
    expect(h).toContain('Stop');
  });
  test('an adopted serve says it was started elsewhere', () => {
    const h = renderSettings({ ...withProject, serve: { running: true, port: 4170, owned: false, embedded: true } });
    expect(h).toContain('Running on :4170 (started elsewhere)');
  });
  test('a remote window shows the local-window text and no serve buttons', () => {
    const h = renderSettings({ ...withProject, serve: { running: false, port: null, owned: false, embedded: false, remote: true } });
    expect(h).toContain('Live serve needs a local window');
    expect(h).not.toContain('c4mp.serve.start');
    expect(h).not.toContain('port-edit');
  });
});

describe('renderBoard', () => {
  test('row carries data-vscode-context with webviewSection c4mp-item and the escaped id; text is escaped', () => {
    const h = renderBoard(items, chips, 'K', { owners: ['K'] });
    const m = /data-vscode-context="([^"]*)"/.exec(h);
    expect(m).not.toBeNull();
    const ctx = JSON.parse((m as RegExpExecArray)[1].replace(/&quot;/g, '"')) as Record<string, unknown>;
    expect(ctx).toEqual({ webviewSection: 'c4mp-item', id: 'b1', preventDefaultContextMenuItems: true });
    expect(h).toContain('&lt;b&gt;x&lt;/b&gt; &amp; &quot;q&quot;');
    expect(h).not.toContain('<b>x</b>');
    expect(h).toContain('+ New item');
  });
  test('an id with markup is escaped in the context attribute', () => {
    const h = renderBoard([{ ...items[0], id: 'b1"><i>' }], chips, 'K');
    expect(h).not.toContain('<i>');
  });
  test('empty texts, exact', () => {
    expect(renderBoard([], chips, 'K')).toContain('No items match. Try "All".');
    expect(renderBoard([], chips, 'K', { noProject: true })).toContain('No board yet. Pick a .c4mp folder in Settings and tools.');
    expect(renderBoard([], chips, 'Kien Nguyen', { owners: ['K', 'Jay', 'Claude'] })).toContain('No item is owned by "Kien Nguyen". Owners here: K, Jay, Claude.');
    const e = renderBoard([], chips, 'K', { error: 'bad <json>' });
    expect(e).toContain('Board could not be read: bad &lt;json&gt;');
    expect(e).toContain('Show log');
  });
  test('chips carry aria-pressed', () => {
    const h = renderBoard(items, chips, 'K');
    expect(h).toMatch(/aria-pressed="true"[^>]*>Mine</);
    expect(h).toMatch(/aria-pressed="false"[^>]*>All</);
    expect(h).toMatch(/aria-pressed="true"[^>]*>In progress</);
  });
});
