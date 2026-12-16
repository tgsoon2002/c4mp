import fs from 'fs';
import path from 'path';
import { runPanel } from './helpers/panelScripts';
import { all, byClass, mk, text } from './helpers/viewer-harness';

// P13-T12c: right-panel nits (summary list vs chips, container count/plurals, empty-container placeholders,
// duplicate weight text, plan code block CSS). Real viewer/panel.js in a vm on the shared fake DOM (runPanel).

function fixture() {
  const f1 = mk('c.f1', 'function', 'big', [], { file: 'src/a.ts', line: 1, endLine: 438, weight: 438, detail: '438 lines',
    findings: [{ severity: 'critical', rule: 'r-node', message: 'node crit' }] });
  const f2 = mk('c.f2', 'function', 'tiny', [], { file: 'src/a.ts', line: 500, endLine: 500, weight: 1, detail: '1 line' });
  const comp = mk('s.api.comp', 'component', 'Comp', [f1, f2], { weight: 439 });
  const api = mk('s.api', 'container', 'Api', [comp], { detail: 'Node.js', weight: 439 });
  const empty = mk('s.empty', 'container', 'Empty', [], { detail: 'no parsed code', weight: 1 });
  const unk = mk('s.unk', 'container', 'Unk', [], { detail: 'Unknown', weight: 1 });
  const root = mk('s', 'system', 'Sys', [api, empty, unk], { weight: 441 });
  // 20 plan findings (critical) on top of 1 node finding -> list capped at 15 with "... N more"
  const planFindings = Array.from({ length: 20 }, (_, i) => ({ severity: 'critical', rule: 'pf', message: 'plan ' + i }));
  return {
    schemaVersion: 1, title: 'Sys', subtitle: 'sub', root, files: [], drift: null, edges: [], planFindings,
    summary: 'Sys — 3 containers, 1 components, 1 files, 1 code elements, 1 component edges, 1 unresolved imports',
  };
}

function run() {
  const h = runPanel(fixture());
  const root = h.sandbox.C4PM_DATA.root;
  const open = (n: any) => { h.panel.children.length = 0; h.select(n); };
  return { panel: h.panel, open, root, api: root.children[0], comp: root.children[0].children[0], empty: root.children[1], unk: root.children[2], selected: () => h.selected[h.selected.length - 1] ?? null };
}

describe('P13-T12c: panel nits', () => {
  test('1: summary list shows what the chips count (node + plan findings), capped with "… N more"', () => {
    const h = run();
    h.open(null);
    expect(byClass(h.panel, 'pn-count').map(text)).toContain('21 critical');
    const titles = byClass(h.panel, 'pn-summary-title').map(text);
    expect(titles).toContain('Critical (21)');
    expect(byClass(h.panel, 'pn-finding-critical')).toHaveLength(15);
    expect(byClass(h.panel, 'pn-finding-more').map(text)).toEqual(['… 6 more']);
  });

  test('1: node finding in the list links to its node', () => {
    const h = run();
    h.open(null);
    const links = byClass(h.panel, 'pn-finding-node');
    expect(links.map(text)).toEqual(['big']);
    links[0].onclick!();
    expect(h.selected()).toBe('c.f1');
  });

  test('2/3: header line count matches chip, correct singular/plural', () => {
    const h = run();
    h.open(null);
    expect(byClass(h.panel, 'pn-count').map(text).slice(0, 3)).toEqual(['3 containers', '1 component', '2 functions']);
    const header = all(h.panel, e => e._text.startsWith('Sys — '))[0];
    expect(header._text).toBe('Sys — 3 containers, 1 component, 1 file, 1 code element, 1 component edge, 1 unresolved import');
  });

  test('3: weight bar and child rows say "1 line"', () => {
    const h = run();
    h.open(h.comp.children[1]);
    const label = byClass(h.panel, 'pn-bar-label')[0]._html;
    expect(label).toContain('<span>1 line</span>');
    expect(label).not.toContain('1 lines');
    h.open(h.comp);
    expect(byClass(h.panel, 'pn-child-weight').map(text)).toEqual(['438 lines', '1 line']);
  });

  test('5: empty / unknown container hides weight bar and Tech pill; known tech still shows', () => {
    const h = run();
    h.open(h.empty);
    expect(byClass(h.panel, 'pn-bar-section')).toHaveLength(0);
    expect(byClass(h.panel, 'pn-meta-pills')).toHaveLength(0);
    h.open(h.unk);
    expect(byClass(h.panel, 'pn-meta-pills')).toHaveLength(0);
    h.open(h.api);
    expect(byClass(h.panel, 'pn-meta-pills').map(text)).toEqual(['Tech: Node.js']);
    expect(byClass(h.panel, 'pn-bar-section')).toHaveLength(1);
  });

  test('6: child row does not repeat "N lines" in name and weight column', () => {
    const h = run();
    h.open(h.comp);
    const rows = byClass(h.panel, 'pn-child-row').map(text);
    expect(rows).toEqual(['big() 438 lines', 'tiny() 1 line']);
    expect(byClass(h.panel, 'pn-child-name').map(text)).toEqual(['big()', 'tiny()']);
  });

  test('4/7: css for used-by links and scrollable plan code block', () => {
    const src = fs.readFileSync(path.join(__dirname, '../viewer/panel.css'), 'utf8');
    expect(src).toMatch(/\.pn-used-by-link \{[^}]*text-decoration: underline/);
    expect(src).toMatch(/\.pn-used-by \{[^}]*padding: 4px 12px 8px/);
    const code = /\.pn-code \{([^}]*)\}/.exec(src)![1];
    expect(code).toContain('overflow-x: auto');
    expect(Number(/max-height: (\d+)px/.exec(code)![1])).toBeGreaterThanOrEqual(30 * 18.4);
  });
});
