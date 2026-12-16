import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { PANEL_SCRIPTS } from '../../src/page/html';
import { el, panelDocument, type FakeEl } from './viewer-harness';

// LAY-12c (b389): the panel vm tests load the side panel the way the page does: settings.js first (every panel part reads
// window.C4PM_SETTINGS), mode.js when asked, then PANEL_SCRIPTS in order (viewModel.js ... panel.js). One list, from html.ts.
// `sandbox` must already be a vm context (vm.createContext). TR-5 (b363): runPanel below builds that sandbox for most tests.
const viewerDir = path.join(__dirname, '../../viewer');

export function loadPanelScripts(sandbox: vm.Context, opts: { mode?: boolean } = {}): void {
  const files = ['settings.js', ...(opts.mode ? ['mode.js'] : []), ...PANEL_SCRIPTS];
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(viewerDir, f), 'utf8'), sandbox, { filename: f });
}

export interface PanelRun {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sandbox: Record<string, any>;
  panel: FakeEl;
  /** The elements getElementById finds: panel, search, search-results, legend. */
  els: Record<string, FakeEl>;
  /** What a map click does: calls the panel's C4PM_MAP.onSelect callback with node `n`. */
  select(n: unknown): void;
  /** C4PM_MAP.flyTo / .select calls in order, as 'fly:<id>' / 'sel:<id>'. */
  calls: string[];
  /** The ids C4PM_MAP.select got, in order. */
  selected: string[];
}

export interface PanelOpts {
  /** Load mode.js too (the kind word table). */
  mode?: boolean;
  /** Extra sandbox globals (e.g. navigator, encodeURI). */
  globals?: Record<string, unknown>;
  /** Fields merged over panelDocument (e.g. body, execCommand, a createElement of its own). */
  document?: Record<string, unknown>;
  /** Fields merged over the fake C4PM_MAP. */
  map?: Record<string, unknown>;
  /** Elements of its own for getElementById (e.g. a search input that records its listeners). */
  els?: Record<string, FakeEl>;
}

/** TR-5 (b363): the side panel in a vm on the shared fake DOM, with `data` as window.C4PM_DATA and a fake C4PM_MAP. */
export function runPanel(data: unknown, opts: PanelOpts = {}): PanelRun {
  const els: Record<string, FakeEl> = { panel: el('div'), search: el('input'), 'search-results': el('div'), legend: el('div'), ...opts.els };
  let onSelect: (n: unknown) => void = () => {};
  const calls: string[] = [];
  const selected: string[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sandbox: Record<string, any> = {
    console: { ...console, debug: () => {}, warn: () => {}, log: () => {} },
    Set, Map, Array, Object, String, Number, JSON, Math, RegExp,
    document: { ...panelDocument(els), ...opts.document },
    getComputedStyle: () => ({ getPropertyValue: () => '#888' }),
    ...opts.globals,
  };
  sandbox.window = sandbox;
  sandbox.C4PM_DATA = data;
  sandbox.C4PM_MAP = {
    onSelect: (cb: (n: unknown) => void) => { onSelect = cb; },
    flyTo: (id: string) => { calls.push('fly:' + id); },
    select: (id: string) => { calls.push('sel:' + id); selected.push(id); },
    overlays: {}, setOverlay: () => {},
    ...opts.map,
  };
  vm.createContext(sandbox);
  loadPanelScripts(sandbox, { mode: opts.mode });
  return { sandbox, panel: els.panel, els, select: (n) => onSelect(n), calls, selected };
}
