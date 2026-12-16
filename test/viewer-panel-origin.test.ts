import { runPanel } from './helpers/panelScripts';
import { mk, textNoHtml as text } from './helpers/viewer-harness';

// P14-T14: panel "Where from" section, empty-box reason, KIND_NOTE says "imports".
// Real viewer/panel.js in a vm on the shared fake DOM (runPanel).

function fixture() {
  const comp = mk('shop.api.orders', 'component', 'Orders', [mk('f', 'file', 'a.ts', [])]);
  const scanned = mk('shop.api', 'container', 'API', [comp], { origin: { kind: 'scanned', folder: 'api', manifest: 'api/package.json' } });
  const plan = mk('shop.web', 'container', 'Web', [mk('g', 'file', 'b.ts', [])], { origin: { kind: 'plan', planFile: 'c4/architecture.c4', planLine: 10, planEndLine: 12 } });
  const both = mk('shop.db', 'container', 'Db', [mk('h', 'file', 'c.ts', [])], { origin: { kind: 'both', folder: 'db', manifest: 'db/package.json', planFile: 'c4/architecture.c4', planLine: 13, planEndLine: 13 } });
  const rootBox = mk('_root', 'container', 'Root', [], { origin: { kind: 'scanned', folder: '.', rule: 'no manifest folder holds these files' } });
  const planEmpty = mk('shop.ghost', 'container', 'Ghost', [], { origin: { kind: 'plan', planFile: 'c4/architecture.c4', planLine: 20 } });
  const shared = mk('shop::shared', 'shared', 'Shared', [], { origin: { kind: 'synthetic', rule: 'files imported by claimed code' } });
  const unassigned = mk('shop::unassigned', 'unassigned', 'Unassigned', [], { origin: { kind: 'synthetic', rule: 'no claim' } });
  const bare = mk('shop.bare', 'container', 'Bare', []);
  const root = mk('shop', 'system', 'Shop', [scanned, plan, both, rootBox, planEmpty, shared, unassigned, bare]);
  return { schemaVersion: 1, root, files: [], planFindings: [], drift: null, edges: [] };
}

function run() {
  const h = runPanel(fixture());
  const kid = (i: number) => h.sandbox.C4PM_DATA.root.children[i];
  return { panel: h.panel, kid, show: (i: number) => { h.select(kid(i)); return text(h.panel); } };
}

describe('P14-T14: panel "Where from"', () => {
  test('(a) scanned container: folder and manifest', () => {
    const t = run().show(0);
    expect(t).toContain('Where from');
    expect(t).toContain('Found by scanning the code. Folder: api. Manifest: api/package.json');
    expect(t).not.toContain('Empty:');
  });

  test('(b) plan container: file:line-endLine', () => {
    expect(run().show(1)).toContain('Declared in the plan: c4/architecture.c4:10-12');
  });

  test('(c) both: scan line and plan line; equal end line is not repeated', () => {
    const t = run().show(2);
    expect(t).toContain('Found by scanning the code. Folder: db');
    expect(t).toContain('Declared in the plan: c4/architecture.c4:13');
    expect(t).not.toContain('13-13');
  });

  test('(d) _root-style node: rule printed as Note, folder "." is the repo root; (e) empty scanned reason', () => {
    const t = run().show(3);
    expect(t).toContain('Note: no manifest folder holds these files');
    expect(t).toContain('Empty: no source files were parsed in the repo root.');
  });

  test('empty plan-only container: nothing links to code', () => {
    expect(run().show(4)).toContain('Empty: nothing in the plan links to code yet.');
  });

  test('synthetic shared: automatically + rule; (f) notes say imports, not calls it', () => {
    const h = run();
    const shared = h.show(5);
    expect(shared).toContain('Made by C4PM automatically (not in any .c4 file). Rule: files imported by claimed code');
    expect(shared).toContain("isn't written in any .c4 file");
    expect(shared).toContain('files owned by other components import');
    const un = h.show(6);
    expect(un).toContain('imports');
    expect(un).not.toContain('calls it');
    expect(un).toMatch(/No component claims/);
    expect(un).toContain('unplanned code');
    expect(un).toContain('dead code');
  });

  test('(g) node without origin: no Where from section', () => {
    expect(run().show(7)).not.toContain('Where from');
  });
});
