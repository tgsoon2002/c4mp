import { runPanel } from './helpers/panelScripts';
import { all, el, mk, tag, textNoHtml as text, type FakeEl } from './helpers/viewer-harness';

// P14-T16: panel uid row, "Copy uid", "Copy remove command", uid in search.
// Real viewer/panel.js in a vm on the shared fake DOM (runPanel).

const UID = '3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c';

function fixture() {
  const comp = mk('shop.api.orders', 'component', 'Orders', [], { uid: UID, origin: { kind: 'plan' }, claims: [{ kind: 'file', path: 'a.ts' }] });
  const planCont = mk('shop.api', 'container', 'API', [comp], { origin: { kind: 'plan' } });
  const scannedCont = mk('shop.worker', 'container', 'Worker', [], { origin: { kind: 'scanned', folder: 'worker', manifest: 'worker/package.json' } });
  const bareCont = mk('shop.bare', 'container', 'Bare', [], {});
  const fileNode = mk('src/a.ts', 'file', 'a.ts', [], { file: 'src/a.ts' });
  const fnNode = mk('src/a.ts#run', 'function', 'run', [], { file: 'src/a.ts', line: 3 });
  const root = mk('shop', 'system', 'Shop', [planCont, scannedCont, bareCont, fileNode, fnNode], { origin: { kind: 'plan' } });
  return { schemaVersion: 1, root, files: [], planFindings: [], drift: null, repoPath: '/r/my repo' };
}

interface Harness {
  panel: FakeEl; search: FakeEl; searchListeners: Record<string, ((ev: unknown) => void)[]>; results: FakeEl; data: any; select: (n: unknown) => void;
  copied: () => string | undefined; execCalls: string[]; body: FakeEl[];
}

function run(opts: { clipboard?: 'ok' | 'none' | 'reject'; execReturn?: boolean } = {}): Harness {
  let copied: string | undefined;
  const execCalls: string[] = [];
  const body: FakeEl[] = [];
  const navigator: Record<string, any> = {};
  if (opts.clipboard !== 'none') {
    navigator.clipboard = {
      writeText: (s: string) => {
        if (opts.clipboard === 'reject') return Promise.reject(new Error('blocked'));
        copied = s;
        return Promise.resolve();
      },
    };
  }
  const search = el('input');
  const searchListeners: Record<string, ((ev: unknown) => void)[]> = {};
  search.addEventListener = (t, fn) => { (searchListeners[t] = searchListeners[t] || []).push(fn); };
  const h = runPanel(fixture(), {
    els: { search },
    globals: { Error, Promise, navigator },
    document: {
      createElement: (t: string) => Object.assign(el(t), { select() {} }),
      body: {
        appendChild: (c: FakeEl) => { body.push(c); return c; },
        removeChild: (c: FakeEl) => { body.splice(body.indexOf(c), 1); return c; },
      },
      execCommand: (cmd: string) => {
        if (cmd === 'copy') execCalls.push(body.map(b => b.value || '').join('|'));
        return opts.execReturn !== false;
      },
    },
  });
  return {
    panel: h.panel, search, searchListeners, results: h.els['search-results'], data: h.sandbox.C4PM_DATA,
    select: h.select,
    copied: () => copied,
    execCalls,
    body,
  };
}

const uidRows = (p: FakeEl) => all(p, e => e.className.includes('pn-uid'));
const buttons = (p: FakeEl) => all(p, e => tag(e) === 'button');
const buttonByText = (p: FakeEl, t: string) => buttons(p).find(b => text(b) === t);
const flush = () => new Promise(r => setImmediate(r));

describe('P14-T16: panel uid row and copy buttons', () => {
  test('component with uid shows "uid <uuid>" and Copy uid copies exactly the uuid', async () => {
    const h = run();
    h.select(h.data.root.children[0].children[0]);
    const rows = uidRows(h.panel);
    expect(rows).toHaveLength(1);
    expect(text(rows[0])).toContain('uid ' + UID);
    const copyBtn = buttonByText(h.panel, 'Copy uid');
    expect(copyBtn).toBeDefined();
    copyBtn!.onclick!();
    await flush();
    expect(h.copied()).toBe(UID);
    expect(text(buttonByText(h.panel, 'Copied')!)).toBe('Copied');
  });

  test('Copy remove command copies "c4mp plan remove <uuid> --repo \'/r/my repo\'"', async () => {
    const h = run();
    h.select(h.data.root.children[0].children[0]);
    buttonByText(h.panel, 'Copy remove command')!.onclick!();
    await flush();
    expect(h.copied()).toBe("c4mp plan remove " + UID + " --repo '/r/my repo'");
  });

  test('scanned-only node (origin.kind scanned, no uid) shows the folder-mode note and its command uses the node id', async () => {
    const h = run();
    h.select(h.data.root.children[1]);
    const rows = uidRows(h.panel);
    expect(rows).toHaveLength(1);
    expect(text(rows[0])).toContain('not on the map in folder mode — run c4mp plan show Worker');
    expect(buttonByText(h.panel, 'Copy uid')).toBeUndefined();
    buttonByText(h.panel, 'Copy remove command')!.onclick!();
    await flush();
    expect(h.copied()).toBe("c4mp plan remove shop.worker --repo '/r/my repo'");
  });

  test('plan node without uid shows "run c4mp plan ids"', () => {
    const h = run();
    h.select(h.data.root.children[0]);
    expect(text(uidRows(h.panel)[0])).toContain('uid: none yet (run c4mp plan ids)');
    expect(buttonByText(h.panel, 'Copy uid')).toBeUndefined();
  });

  test('file and function nodes get no uid row', () => {
    const h = run();
    h.select(h.data.root.children[3]);
    expect(uidRows(h.panel)).toHaveLength(0);
    h.select(h.data.root.children[4]);
    expect(uidRows(h.panel)).toHaveLength(0);
  });

  test('search by a uid fragment finds the node', () => {
    const h = run();
    const input = h.searchListeners.input;
    expect(input).toBeDefined();
    input.forEach(fn => fn({ target: { value: '3f2b8c1e' } }));
    expect(text(h.results)).toContain('Orders');
    expect(text(h.results)).not.toContain('No results');
  });

  test('clipboard blocked (navigator.clipboard undefined) uses the textarea fallback', () => {
    const h = run({ clipboard: 'none' });
    h.select(h.data.root.children[0].children[0]);
    buttonByText(h.panel, 'Copy uid')!.onclick!();
    expect(h.execCalls).toEqual([UID]);
    expect(h.body).toHaveLength(0);
    expect(buttonByText(h.panel, 'Copied')).toBeDefined();
  });

  test('clipboard write rejected falls back to the textarea', async () => {
    const h = run({ clipboard: 'reject' });
    h.select(h.data.root.children[0].children[0]);
    buttonByText(h.panel, 'Copy uid')!.onclick!();
    await flush();
    expect(h.execCalls).toEqual([UID]);
    expect(buttonByText(h.panel, 'Copied')).toBeDefined();
  });

  test('failed fallback copy sets "Copy failed" (no silent success)', () => {
    const h = run({ clipboard: 'none', execReturn: false });
    h.select(h.data.root.children[0].children[0]);
    buttonByText(h.panel, 'Copy uid')!.onclick!();
    expect(buttonByText(h.panel, 'Copy failed')).toBeDefined();
    expect(buttonByText(h.panel, 'Copied')).toBeUndefined();
  });

  test('uid-row buttons do not use the breadcrumb class pn-crumb', () => {
    const h = run();
    h.select(h.data.root.children[0].children[0]);
    const uidButtons = uidRows(h.panel).flatMap(r => buttons(r));
    expect(uidButtons.map(text)).toEqual(['Copy uid', 'Copy remove command']);
    uidButtons.forEach(b => expect(b.className.split(/\s+/)).not.toContain('pn-crumb'));
  });
});
