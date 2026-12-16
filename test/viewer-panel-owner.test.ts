import { runPanel } from './helpers/panelScripts';
import { all, mk, tag, textNoHtml as text, type FakeEl } from './helpers/viewer-harness';

// P13-T9c: function panel owner button + "how claimed" line. Real viewer/panel.js in a vm on the shared fake DOM (runPanel).

const fn = (id: string, name: string, file: string) => mk(id, 'function', name, [], { file, line: 2, endLine: 4 });

function fixture() {
  const fnClaimed = fn('o.fnA', 'a', 'src/a.ts');
  const fnFile = fn('o.fnB', 'b', 'src/a.ts');
  const fnFolder = fn('o.fnC', 'c', 'lib/c.ts');
  const fnMethod = fn('o.fnM', 'run', 'src/m.ts');
  const orders = mk('shop.orders', 'component', 'Orders', [fnClaimed, fnFile, fnFolder, fnMethod], {
    source: 'arch/sub/main.c4',
    claims: [
      { kind: 'folder', path: 'src/', fn: null, ownedCount: 0 },
      { kind: 'file', path: 'src/a.ts', fn: null, ownedCount: 1 },
      { kind: 'function', path: 'src/a.ts', fn: 'a', ownedCount: 1 },
      { kind: 'folder', path: 'lib/', fn: null, ownedCount: 1 },
      { kind: 'function', path: 'src/m.ts', fn: 'Svc.run', ownedCount: 1 },
    ],
  });
  const folderFn = fn('f.fn', 'x', 'p/x.ts');
  const folderComp = mk('shop.folder', 'component', 'Folder', [folderFn]);
  const shFn = fn('s.fn', 'fmt', 'src/u.ts');
  const shared = mk('shop::shared', 'shared', 'Shared', [shFn]);
  const unFn = fn('u.fn', 'dead', 'src/d.ts');
  const unassigned = mk('shop::unassigned', 'unassigned', 'Unassigned', [unFn]);
  const root = mk('shop', 'system', 'Shop', [orders, folderComp, shared, unassigned]);
  return { schemaVersion: 1, root, files: [], planFindings: [], drift: null, edges: [] };
}

function run() {
  const h = runPanel(fixture());
  const kids = h.sandbox.C4PM_DATA.root.children;
  return { panel: h.panel, selected: h.selected, open: h.select, orders: kids[0], folder: kids[1], shared: kids[2], unassigned: kids[3] };
}

const howLine = (p: FakeEl) => all(p, e => e.className.includes('pn-owner-how')).map(text);
const ownerBtns = (p: FakeEl) => all(p, e => e.className === 'pn-owner').flatMap(w => all(w, e => tag(e) === 'button'));

describe('P13-T9c: function panel owner', () => {
  test('claim-mode owner is a button to the component id; most specific claim wins', () => {
    const h = run();
    h.open(h.orders.children[0]);
    const btns = ownerBtns(h.panel);
    expect(btns).toHaveLength(1);
    btns[0].onclick!();
    expect(h.selected).toEqual(['shop.orders']);
    expect(howLine(h.panel)).toEqual(['claimed by function link src/a.ts#a in main.c4']);
  });

  test.each([
    [1, 'claimed by file link src/a.ts in main.c4'],
    [2, 'claimed by folder link lib/ in main.c4'],
    [3, 'claimed by function link src/m.ts#Svc.run in main.c4'],
  ])('child %i how-claimed text', (idx, expected) => {
    const h = run();
    h.open(h.orders.children[idx]);
    expect(howLine(h.panel)).toEqual([expected]);
  });

  test('folder-mode component (no claims): owner button, no how-claimed line', () => {
    const h = run();
    h.open(h.folder.children[0]);
    expect(ownerBtns(h.panel).map(b => b.textContent)).toEqual(['Folder']);
    expect(howLine(h.panel)).toEqual([]);
  });

  test('shared / unassigned owner: no link, explanatory text', () => {
    const h = run();
    h.open(h.shared.children[0]);
    expect(ownerBtns(h.panel)).toHaveLength(0);
    expect(all(h.panel, e => e.className === 'pn-owner').map(text)).toEqual(['owner: Shared auto: used by other components']);
    expect(howLine(h.panel)).toEqual(['auto: used by other components']);
    h.panel.children.length = 0;
    h.open(h.unassigned.children[0]);
    expect(ownerBtns(h.panel)).toHaveLength(0);
    expect(howLine(h.panel)).toEqual(['nothing claims it']);
  });
});
