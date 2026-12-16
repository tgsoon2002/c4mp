import fs from 'fs';
import path from 'path';
import { buildKindWords } from '../src/view/kindWords';
import { runPanel } from './helpers/panelScripts';
import { byClass, mk, text } from './helpers/viewer-harness';

// P13-T12b: panel polish (summary counts, breadcrumb chips, meta pills, claim counts, Owns list).
// Real viewer/panel.js in a vm on the shared fake DOM (runPanel).

const fn = (id: string, name: string, file: string) => mk(id, 'function', name, [], { file, line: 2, endLine: 4 });

function fixture() {
  const fa = fn('o.fa', 'alpha', 'src/a.ts');
  const fb = fn('o.fb', 'beta', 'src/a.ts');
  const fc = fn('o.fc', 'gamma', 'src/c.ts');
  const sliceA = mk('shop.orders::slice::src/a.ts', 'slice', 'a.ts', [fa, fb], { file: 'src/a.ts' });
  const sliceC = mk('shop.orders::slice::src/c.ts', 'slice', 'c.ts', [fc], { file: 'src/c.ts' });
  const orders = mk('shop.orders', 'component', 'Orders', [sliceA, sliceC], {
    meta: { status: 'In Progress', owner: 'kim', sprint: 'S4' },
    claims: [
      { kind: 'file', path: 'src/a.ts', fn: null, ownedCount: 2 },
      { kind: 'file', path: 'src/c.ts', fn: null, ownedCount: 1 },
      { kind: 'file', path: 'src/lost.ts', fn: null, ownedCount: 0 },
      { kind: 'function', path: 'src/z.ts', fn: 'zed', ownedCount: 0 },
    ],
    lostClaims: [
      { path: 'src/lost.ts', fn: 'one', lostTo: 'shop.billing' },
      { path: 'src/z.ts', fn: 'zed', lostTo: 'ghost.id' },
    ],
    findings: [{ severity: 'warning', rule: 'r1', message: 'warn msg' }],
  });
  const billing = mk('shop.billing', 'component', 'Billing', [], {});
  const api = mk('shop.api', 'container', 'Api', [orders, billing], { detail: 'Node.js / TypeScript', meta: { priority: 'P1' } });
  const root = mk('shop', 'system', 'Shop', [api]);
  return {
    schemaVersion: 1, title: 'Shop', subtitle: 'sub', summary: 'sum', root, files: [], drift: null, edges: [],
    planFindings: [{ severity: 'critical', rule: 'pf', message: 'plan crit' }],
  };
}

function run() {
  const h = runPanel({ ...fixture(), kindWords: buildKindWords() }, { mode: true });   // b142: the chips come from the injected kind table (mode.js)
  const api = h.sandbox.C4PM_DATA.root.children[0];
  const open = (n: any) => { h.panel.children.length = 0; h.select(n); };
  return { panel: h.panel, open, api, orders: api.children[0] };
}

describe('P13-T12b: panel polish', () => {
  test('summary: how-built paragraph + counts from data', () => {
    const h = run();
    h.open(null);
    expect(byClass(h.panel, 'pn-how').map(text)[0]).toContain('How this map is built');
    expect(byClass(h.panel, 'pn-count').map(text)).toEqual([
      '1 container', '2 components', '3 functions', '1 critical', '1 warning', '0 info',
    ]);
  });

  test('breadcrumb: level chip before each crumb', () => {
    const h = run();
    h.open(h.orders);
    expect(byClass(h.panel, 'pn-crumb-chip').map(text)).toEqual(['C1', 'C2', 'C3']);
    expect(byClass(h.panel, 'pn-crumb').map(text)).toEqual(['Shop', 'Api', 'Orders']);
  });

  test('component meta: status pill + Owner/Sprint, nothing invented', () => {
    const h = run();
    h.open(h.orders);
    expect(byClass(h.panel, 'pn-status').map(text)).toEqual(['In Progress']);
    expect(byClass(h.panel, 'pn-status')[0]._classes.has('pn-status-in-progress')).toBe(true);
    expect(byClass(h.panel, 'pn-meta-pills').map(text)).toEqual(['In Progress Owner: kim Sprint: S4']);
  });

  test('container meta: Priority + Tech from detail; component without meta shows no pills', () => {
    const h = run();
    h.open(h.api);
    expect(byClass(h.panel, 'pn-meta-pills').map(text)).toEqual(['Priority: P1 Tech: Node.js / TypeScript']);
    h.open(h.api.children[1]);
    expect(byClass(h.panel, 'pn-meta-pills')).toHaveLength(0);
  });

  test('claims: "N fn" and "0 · lost to X" (title resolved, else id)', () => {
    const h = run();
    h.open(h.orders);
    expect(byClass(h.panel, 'pn-claim-meta').map(text)).toEqual([
      '2 fn', '1 fn', '0 fn · lost to Billing', '0 fn · lost to ghost.id',
    ]);
    expect(byClass(h.panel, 'pn-claim-lost')).toHaveLength(2);
  });

  test('Owns: one row per file with function names', () => {
    const h = run();
    h.open(h.orders);
    expect(byClass(h.panel, 'pn-owns-file').map(text)).toEqual(['src/a.ts alpha, beta', 'src/c.ts gamma']);
  });

  test('warning finding no longer uses the light-blue accent background', () => {
    const src = fs.readFileSync(path.join(__dirname, '../viewer/panel.css'), 'utf8');
    const m = /\.pn-finding-warning \{([^}]*)\}/.exec(src);
    expect(m).not.toBeNull();
    expect(m![1]).not.toContain('accentSoft');
    expect(m![1]).toContain('color: var(--ink)');
  });
});
