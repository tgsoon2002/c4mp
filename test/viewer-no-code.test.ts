import { renderDataHtml } from '../src/page/html';
import { buildPlanPage } from '../src/page/planPage';
import { readPlanSource } from '../src/page/planSource';
import type { ViewModel } from '../src/types';
import { BOARD_EXTRA_IDS } from './helpers/viewer-board-fixture';
import { all, byClass, byId, fakeStorage, type FakeEl, type Loaded, loadViewer, serializeText, SETTINGS_IDS } from './helpers/viewer-harness';

// Web tier 1 (A4, b1265): a page made from the plan texts alone (C4PM_DATA.noCode) says only what it knows and offers no
// change and no command. Each rule is also run on the same data without the flag: that page stays as it was.

const PLAN = `specification { element system element container element component element function element person element store element record element field element screen }
model {
  shop = system 'Shop' {
    api = container 'Api' {
      cart = component 'Cart' {
        link ../../../../src/cart.ts#add
        metadata { uid 'u-cart' status 'done' }
        add = function 'add' { metadata { status 'done' signature 'add(id: string): void' } }
        later = function 'later' { metadata { status 'planned' } }
        busy = function 'busy' { metadata { status 'in-progress' } }
        bare = function 'bare'
      }
      refund = component 'Refund' { metadata { status 'planned' } }
      db = store 'Main DB' {
        technology 'postgres'
        orders = record 'orders' { total = field 'total' { metadata { type 'int' } } }
      }
    }
    empty = container 'Empty'
    web = container 'Web' {
      home = screen 'Home' { metadata { status 'done' } }
    }
  }
  bank = system 'Bank'
}
`;
const item = (id: string, over: object = {}) => ({ id, title: 'T ' + id, kind: 'task', status: 'planned', ...over });
const BOARD = {
  schemaVersion: 1,
  boards: [{
    id: 'main', name: 'Main',
    groups: [{ id: 'planned', name: 'Planned', status: 'planned' }, { id: 'done', name: 'Done', status: 'done' }, { id: 'parked', name: 'Parked' }],
    items: [item('b1', { links: ['u-cart', 'u-gone'] }), item('b2', { status: 'done' })],
  }],
};
const HOSTILE = '<img src=x onerror=alert(1)>';

/** The page data; `flag` false = the same data as a page that has no noCode. */
function data(flag = true, over: Partial<ViewModel> = {}): ViewModel {
  const dir = '.c4mp/projects/shop/';
  const texts = new Map([[dir + 'plan/a.c4', PLAN], [dir + 'board/board.json', JSON.stringify(BOARD)]]);
  const model = { ...(buildPlanPage(readPlanSource(texts), { repoName: 'shop', commit: null, date: '2026-12-16T10:00:00Z' }).data as ViewModel), ...over };
  if (!flag) delete model.noCode;
  return model;
}
function open(flag = true, over: Partial<ViewModel> = {}, hash = '', globals: Record<string, unknown> = {}): Loaded {
  const h = loadViewer(renderDataHtml(JSON.stringify(data(flag, over))), { hash, extraIds: [...BOARD_EXTRA_IDS, ...SETTINGS_IDS, 'details-pop', 'btn-details'], globals });
  h.frames.runToCompletion();
  h.flushTimers();
  return h;
}
const panelText = (h: Loaded): string => serializeText(h.panel);
const idOf = (h: Loaded, name: string): string => {
  const nodes = h.w.C4PM_STATE.nodeById as Record<string, { name: string }>;
  const id = Object.keys(nodes).find((k) => nodes[k].name === name);
  if (!id) throw new Error('no node ' + name);
  return id;
};
const select = (h: Loaded, name: string): string => { h.w.C4PM_MAP.select(idOf(h, name)); return panelText(h); };
const buttons = (root: FakeEl): string[] => all(root, (e) => e.tagName === 'BUTTON').map((b) => b.textContent);
const isHidden = (h: Loaded, id: string): boolean => !!(byId(h, id) as unknown as { hidden?: boolean }).hidden;
const rowNames = (h: Loaded): string[] => byClass(byId(h, 'left'), 'lt-name').map((e) => e.textContent);

/** Every node's panel in the current view, and the page text around it. */
function everyPanel(h: Loaded): string {
  const out: string[] = [];
  for (const id of Object.keys(h.w.C4PM_STATE.nodeById)) { h.w.C4PM_MAP.select(id); out.push(panelText(h)); }
  h.w.C4PM_MAP.select(null);
  out.push(panelText(h), serializeText(byId(h, 'left')), serializeText(byId(h, 'legend')), serializeText(byId(h, 'settings-pop')), serializeText(byId(h, 'bar-chips')));
  return out.join('\n');
}
// What a page must not say when nobody read the code, and the commands it must not offer.
const UNKNOWN = [/no code yet/i, /not in the code/, /no code file/, /by scanning/, /Empty:/, /No code mapped/, /\d+ fn\b/, /\d+ files?\b/, /\d+ lines?\b/, /\d+ (critical|warning|info)\b/, /call tracking/];
const COMMAND = [/c4mp (plan|board|sim|serve)/, /Copy remove command/];

describe('the summary', () => {
  it('says the code was not read instead of finding counts', () => {
    const t = panelText(open());
    expect(t).toContain('Drawn from the plan. The code was not read or checked.');
    expect(t).not.toContain('How this map is built');
    expect(t).not.toMatch(/critical|warning/);
    const before = panelText(open(false));
    expect(before).toContain('How this map is built');
    expect(before).toContain('0 critical');
    expect(before).not.toContain('not read or checked');
  });

  it('no notices: no list; without the flag they are not shown', () => {
    const lists = (h: Loaded): number => byClass(h.panel, 'pn-notices').length;
    expect(lists(open(true, { notices: undefined }))).toBe(0);
    expect(lists(open(false, { notices: ['a'] }))).toBe(0);
  });

  it('lists the notices as plain text: the count, the first five, the rest on a click', () => {
    const notices = [HOSTILE, 'n2', 'n3', 'n4', 'n5', 'n6', 'n7'];
    const h = open(true, { notices });
    const box = byClass(h.panel, 'pn-notices')[0];
    const lines = () => byClass(box, 'pn-notice').map((e) => e.textContent);
    expect(box.tagName).toBe('DETAILS');
    expect(byClass(box, 'pn-summary-title')[0].textContent).toBe('Not read or not drawn (7)');
    expect(lines()).toEqual(notices.slice(0, 5));
    expect(all(box, (e) => e._html !== '' || e.tagName === 'IMG')).toHaveLength(0);
    const more = all(box, (e) => e.tagName === 'BUTTON')[0] as FakeEl & { onclick: () => void };
    expect(more.textContent).toBe('Show 2 more');
    more.onclick();
    expect(lines()).toEqual(notices);
    expect(buttons(box)).toEqual([]);
  });

  it.each(['#io', '#storage'])('says it in the %s view too', (hash) => {
    const t = panelText(open(true, { notices: ['one'] }, hash));
    expect(t).toContain('The code was not read or checked.');
    expect(t).toContain('Not read or not drawn (1)');
  });
});

describe('no claim about the code, no command', () => {
  it.each([['', 'arch'], ['#io', 'io'], ['#storage', 'storage']])('view %s: in no panel, tree, legend, chip or setting', (hash, view) => {
    const h = open(true, {}, hash);
    expect(h.w.C4PM_MODE.get()).toBe(view);
    const t = everyPanel(h);
    for (const re of [...UNKNOWN, ...COMMAND]) expect(t).not.toMatch(re);
  });

  it('the same data without the flag does say them (the patterns above are alive)', () => {
    const t = [everyPanel(open(false)), everyPanel(open(false, {}, '#storage'))].join('\n');
    for (const re of [...UNKNOWN, ...COMMAND]) expect(t).toMatch(re);
  });

  it('a component keeps its uid, its plan text and the files it names', () => {
    const h = open();
    const t = select(h, 'Cart');
    expect(t).toContain('uid u-cart');
    expect(buttons(h.panel)).toContain('Copy uid');
    expect(t).toContain('src/cart.ts');
    expect(t).toContain('The plan');
  });

  it('the header chips have no file count', () => {
    expect(byId(open(), 'bar-chips').textContent).toBe('3 containers · 2 components');
    expect(byId(open(false), 'bar-chips').textContent).toBe('3 containers · 2 components · 0 files');
  });

  it('a board link that names nothing is not said to exist in the plan', () => {
    const title = (flag: boolean) => {
      const h = open(flag);
      h.w.C4PM_BOARD.select('b1');
      return byClass(h.panel, 'bd-undrawn')[0].title;
    };
    expect(title(true)).toBe('No node on the map for this uid');
    expect(title(false)).toContain('the plan element exists');
  });
});

describe('planned or built, from the plan status', () => {
  it('only status planned carries the mark on the map', () => {
    const h = open();
    const state = (name: string) => h.w.C4PM_STATE.nodeById[idOf(h, name)].builtState;
    expect(['add', 'later', 'busy', 'bare'].map(state)).toEqual(['built', 'planned', undefined, undefined]);
  });

  it('"planned only" keeps the boxes and functions with status planned', () => {
    const h = open();
    const box = all(byId(h, 'left'), (e) => e.id === 'lt-planned-only')[0] as FakeEl & { checked: boolean; onchange: () => void };
    box.checked = true;
    box.onchange();
    expect(rowNames(h)).toEqual(expect.arrayContaining(['Refund', 'Cart', 'later']));
    for (const name of ['add', 'busy', 'bare', 'Empty', 'Web']) expect(rowNames(h)).not.toContain(name);
  });
});

describe('read-only', () => {
  it('no Files tab, and a kept Files tab is not restored', () => {
    const kept = JSON.stringify({ v: 1, tree: { tab: 'files' } });
    const tabs = (flag: boolean) => {
      const key = 'c4mp.view:' + (data().title ?? '');
      const h = open(flag, {}, '', { localStorage: fakeStorage({ [key]: kept }), sessionStorage: fakeStorage() });
      return byClass(byId(h, 'left'), 'lt-tab').map((b) => [(b as unknown as { hidden?: boolean }).hidden === true, b.attrs['aria-selected']]);
    };
    expect(tabs(true)).toEqual([[false, 'true'], [true, 'false']]);
    expect(tabs(false)).toEqual([[false, 'false'], [false, 'true']]);
  });

  it('no layout editing: the button is hidden and edit mode cannot be turned on', () => {
    const h = open();
    h.w.C4PM_MAP.setEdit(true);
    expect(h.w.C4PM_STATE.map.edit).toBe(false);
    for (const id of ['btn-edit', 'btn-reset', 'btn-arrange', 'btn-undo', 'btn-redo', 'btn-export']) expect([id, isHidden(h, id)]).toEqual([id, true]);
    const old = open(false);
    expect(isHidden(old, 'btn-edit')).toBe(false);
    old.w.C4PM_MAP.setEdit(true);
    expect(isHidden(old, 'btn-export')).toBe(false);
  });

  it('the legend has no drift, findings or stubs switch', () => {
    const names = (flag: boolean) => byClass(byId(open(flag), 'legend'), 'legend-overlay').map((l) => serializeText(l).trim());
    expect(names(true)).toEqual(['Board']);
    expect(names(false)).toEqual(['Drift', 'Findings', 'Stubs', 'Board']);
  });

  it('the Kanban board shows cards but moves nothing and edits no group', () => {
    const run = (flag: boolean) => {
      const h = open(flag);
      h.w.C4PM_BOARD.open();
      h.w.C4PM_BOARD.setView('kanban');
      const body = byId(h, 'board-drawer-body');
      const card = () => byClass(body, 'kb-card').find((c) => c.dataset.id === 'b1')!;
      const col = (id: string) => byClass(body, 'kb-col').find((c) => c.dataset.gid === id)!;
      const ids = (id: string) => byClass(col(id), 'kb-card').map((c) => c.dataset.id);
      const first = { draggable: (card() as unknown as { draggable: boolean }).draggable, title: card().title, buttons: buttons(body), head: (byClass(col('done'), 'kb-head')[0] as unknown as { draggable?: boolean }).draggable };
      const ev = { dataTransfer: { setData() {} }, preventDefault() {} };
      card().dispatch('dragstart', ev);
      col('done').dispatch('dragover', ev);
      col('done').dispatch('drop', ev);
      const dropped = ids('done');
      card().dispatch('keydown', { key: 'ArrowRight', altKey: true, target: card(), preventDefault() {} });
      const head = byClass(col('done'), 'kb-head')[0];
      head.dispatch('keydown', { key: 'ArrowLeft', altKey: true, target: head, preventDefault() {} });
      return { ...first, dropped, order: byClass(body, 'kb-col').map((c) => c.dataset.gid), text: serializeText(body), hint: byClass(byId(h, 'board-drawer-bar'), 'bd-hint')[0].textContent };
    };
    const ro = run(true);
    expect(ro).toMatchObject({ draggable: false, title: undefined, buttons: [], head: undefined, dropped: ['b2'], order: ['planned', 'done', 'parked'], hint: 'click a column head to collapse it' });
    expect(ro.text).not.toMatch(/pending|c4mp board/);
    const rw = run(false);
    expect(rw).toMatchObject({ draggable: true, buttons: ['×', '+ Group'], head: true, dropped: ['b1', 'b2'], order: ['done', 'planned', 'parked'] });
    expect(rw.text).toContain('c4mp board');
    expect(rw.hint).toContain('drag');
  });
});
