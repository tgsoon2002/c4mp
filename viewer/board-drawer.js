// board-drawer.js: the board drawer under the map (P16-B28b). Opens, closes, minimizes, resizes; board
// select and one tab per registered view; calls C4PM_BOARD.views[view](#board-drawer-body, entry) on every change.
// Also fills the chip in the top bar (#board-chips). The map redraws by itself (ResizeObserver on #map-wrap).
(function () {
  'use strict';
  const B = window.C4PM_BOARD;
  if (!B || !window.C4PM_MAP) return;   // no board: nothing to do

  const $ = id => document.getElementById(id);
  const drawer = $('board-drawer');
  const bar = $('board-drawer-bar');
  const edge = $('board-drawer-edge');
  const body = $('board-drawer-body');
  const chips = $('board-chips');
  if (!drawer || !bar || !body) return;

  // b1319: the lite page (WebLite/src/boot.ts sets window.C4MP_LITE before the viewer starts). The serve and view pages never set it,
  // so every `LITE` branch below is dead there. Lite: a closed drawer stays as a strip at the bottom (drag it up or tap it to open,
  // drag it down or tap it to close), no minimize and close buttons, and the four views are one button with a small menu.
  const LITE = window.C4MP_LITE === true;
  const KEY_H = 'c4mp.boardH';
  const MIN_H = 120;
  const MAX_FRAC = LITE ? 0.9 : 0.78;   // b1315: lite only: the drawer may take most of the map's column (the .c4mp-lite max-height follows)
  const VIEW_ORDER = ['timeline', 'kanban', 'list', 'dashboard', 'releases'];
  const VIEW_LABEL = { timeline: 'Timeline', kanban: 'Kanban', list: 'List', dashboard: 'Dashboard', releases: 'Releases' };
  // b1373: read here, board-releases.js registers its view after this file. b1408: Lite has a reader instead of the data.
  const HAS_RELEASES = !!(window.C4PM_DATA.releases || window.C4MP_RELEASES_LOAD);
  const VIEW_HINT = {
    timeline: 'bar = start → due · diamond = one day · dashed = planned · red edge = overdue · arrow = depends on · click a phase name to collapse it',
    kanban: 'click a column head to collapse it' + (window.C4PM_DATA.noCode ? '' : ' · drag a card to another group · drag a head to reorder'),   // b1265: read-only
    list: 'click a row to light up its c-items · double-click to zoom the map to them',
    dashboard: 'counts per status, kind and owner',
    releases: 'click a release to open it · click an item or a board id to select it',
  };

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  // ---- the bar (built once; the tabs are rebuilt on every render because views register after this file loads) ----
  const title = el('strong', null, 'Board');
  title.hidden = !B.hasBoard;   // without a board the Releases tab is the only name the bar needs
  const select = el('select', 'ui-ctl');
  select.setAttribute('aria-label', 'Board');
  // The picker is built again on every render: "Show archived" (b1315) adds or takes away the boards marked archived.
  function fillSelect() {
    select.textContent = '';
    B.boards().forEach(b => {
      const o = el('option', null, b.archived ? b.name + ' (archived)' : b.name);   // textContent: a board name is never markup
      o.value = b.id;
      select.appendChild(o);
    });
  }
  fillSelect();
  const archivedBox = el('label', 'bd-archived');
  const archivedCheck = el('input');
  archivedCheck.type = 'checkbox';
  archivedBox.appendChild(archivedCheck);
  archivedBox.appendChild(document.createTextNode(' Show archived'));
  archivedBox.title = 'Also list the boards marked archived (phase boards that are over)';
  archivedBox.hidden = !LITE || !B.hasArchived();   // b1315: the lite page only
  archivedCheck.addEventListener('change', () => B.setShowArchived(archivedCheck.checked));
  const tabs = el('span', 'bd-seg');
  tabs.setAttribute('role', 'tablist');
  const slotKanban = el('span', 'bd-slot');    // the Kanban view puts "+ Group" here
  slotKanban.id = 'board-slot-kanban';
  const slotTimeline = el('span', 'bd-slot');  // the Timeline view puts "- +" (zoom) here
  slotTimeline.id = 'board-slot-timeline';
  const hint = el('span', 'bd-hint ui-ellipsis');
  const btnMin = el('button', 'ui-ctl', '▾');
  btnMin.type = 'button';
  btnMin.title = 'Minimize / restore the board';
  const btnClose = el('button', 'ui-ctl', '×');
  btnClose.type = 'button';
  btnClose.title = 'Close the board';
  const end = el('span', 'bd-end');
  if (!LITE) {   // b1319: the lite strip does both jobs
    end.appendChild(btnMin);
    end.appendChild(btnClose);
  }
  [title, select, archivedBox, tabs, slotKanban, slotTimeline, hint, end].forEach(n => bar.appendChild(n));

  let minimized = false;

  select.addEventListener('change', () => {
    B.setBoard(select.value);
    // a selected b-item of another board is deselected (as in the demo)
    const sel = B.selectedId();
    const e = sel && B.entryOf(sel);
    if (e && e.id !== B.boardId()) B.select(null);
  });
  btnMin.addEventListener('click', () => setMinimized(!minimized));
  btnClose.addEventListener('click', () => B.close());

  // ---- height (drag the top edge). --board-h on #board-drawer; default 46% (style.css) until set. The drag, the clamp
  // (min 120 px, max 78% of #center) and the stored key are drawer-resize.js (shared with the sequence drawer, UI13) ----
  const size = window.C4PM_DRAWER.drawerResize({
    drawer, edge, key: KEY_H, cssVar: '--board-h', min: MIN_H, maxFrac: MAX_FRAC,
    container: () => $('center'), enabled: () => !minimized && (!LITE || B.isOpen()),
  });

  // ---- b1319 lite: the strip (the drawer's top edge, always on screen) ----
  const stripText = el('span', 'bd-strip-text');
  // Shows "Tasks · <board>" and whether the drawer is open (aria-expanded); the drawer stays on screen (as the strip) while it has a board.
  function syncStrip() {
    const open = B.isOpen();
    const e = B.entry();
    stripText.textContent = B.hasBoard ? 'Tasks' + (e ? ' · ' + e.name : '') : 'Releases';
    edge.setAttribute('aria-expanded', open ? 'true' : 'false');
    const what = B.hasBoard ? 'Tasks' : 'Releases';
    edge.setAttribute('aria-label', what + (open ? ': drag down or press to close' : ': drag up or press to open'));
    drawer.hidden = !e && !HAS_RELEASES;
    drawer.classList.toggle('bd-strip', !open);
  }
  // One gesture on the strip. Closed: a tap, or a drag up of 24 px or more, opens it. Open: a tap closes it, and a drag down that
  // leaves the drawer at its smallest height closes it (the resize itself is drawerResize's); Enter / Space also toggle.
  function wireStrip() {
    if (!edge) return;
    edge.setAttribute('role', 'button');
    edge.setAttribute('tabindex', '0');
    edge.setAttribute('aria-controls', 'board-drawer-body');
    edge.appendChild(stripText);
    let y0 = null, wasOpen = false, moved = 0;
    edge.addEventListener('pointerdown', e => {
      y0 = e.clientY; wasOpen = B.isOpen(); moved = 0;
      if (!wasOpen && edge.setPointerCapture && e.pointerId !== undefined) { try { edge.setPointerCapture(e.pointerId); } catch (x) { /* ignore */ } }
    });
    edge.addEventListener('pointermove', e => {
      if (y0 === null) return;
      moved = Math.max(moved, Math.abs(e.clientY - y0));
      if (!wasOpen && y0 - e.clientY >= 24) { y0 = null; B.open(); }
    });
    edge.addEventListener('pointerup', e => {
      if (y0 === null) return;
      const dy = y0 - e.clientY;
      y0 = null;
      if (moved < 6) { if (wasOpen) B.close(); else B.open(); return; }
      const h = size.height();
      if (wasOpen && dy < 0 && h !== null && h <= MIN_H + 8) {
        // closed by the drag: the next tap must not reopen it at the smallest height, so the stored height goes back to about the default
        const c = $('center');
        if (c) size.set(Math.round(c.getBoundingClientRect().height * 0.46));
        B.close();
      }
    });
    edge.addEventListener('pointercancel', () => { y0 = null; });
    edge.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.preventDefault) e.preventDefault();
      if (B.isOpen()) B.close(); else B.open();
    });
  }
  if (LITE) wireStrip();

  // ---- b1319 lite: the four views as one button and a small menu ----
  let viewMenuOpen = false;
  function buildViewMenu(cur) {
    const btn = el('button', 'ui-ctl bd-view-btn', (VIEW_LABEL[cur] || cur || 'View') + ' ▾');
    btn.type = 'button';
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', viewMenuOpen ? 'true' : 'false');
    btn.title = 'Show the board as Timeline, Kanban, List or Dashboard';
    const menu = el('div', 'bd-menu');
    menu.setAttribute('role', 'menu');
    menu.hidden = !viewMenuOpen;
    viewNames().forEach(name => {
      const b = el('button', 'ui-ctl', VIEW_LABEL[name] || name);
      b.type = 'button';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', name === cur ? 'true' : 'false');
      b.addEventListener('click', () => {
        viewMenuOpen = false;
        const changed = name !== B.view();
        B.setView(name);
        if (!changed) renderAndKeep();
      });
      menu.appendChild(b);
    });
    // b1379: the button can sit at the right edge of a phone. The open menu moves left by what would be cut off, and opens
    // upward when the window has no room under the bar. Measured, so it holds wherever the bar wraps the button to.
    const place = () => {
      if (menu.hidden || !menu.style || !menu.getBoundingClientRect) return;
      menu.style.left = menu.style.top = menu.style.bottom = '';   // css-guard: dynamic
      const r = menu.getBoundingClientRect();
      const over = r.right - (document.documentElement.clientWidth - 4);
      if (over > 0) menu.style.left = -Math.min(over, r.left - 4) + 'px';   // css-guard: dynamic
      if (r.bottom > window.innerHeight - 4) { menu.style.top = 'auto'; menu.style.bottom = '100%'; }   // css-guard: dynamic
    };
    btn.addEventListener('click', e => {
      if (e && e.stopPropagation) e.stopPropagation();
      viewMenuOpen = !viewMenuOpen;
      menu.hidden = !viewMenuOpen;
      btn.setAttribute('aria-expanded', viewMenuOpen ? 'true' : 'false');
      place();
    });
    tabs.appendChild(btn);
    tabs.appendChild(menu);
    place();   // a redraw while the menu is open builds it again
  }
  if (LITE) {
    const shutMenu = () => { if (viewMenuOpen) { viewMenuOpen = false; render(); } };
    document.addEventListener('click', e => { if (viewMenuOpen && !(e && e.target && tabs.contains(e.target))) shutMenu(); });
    document.addEventListener('keydown', e => { if (e && e.key === 'Escape') shutMenu(); });
  }

  // b1224: every change of the board is kept at once (a closed browser view does not always fire pagehide).
  function renderAndKeep() {
    render();
    if (window.C4PM_VIEWSTATE) window.C4PM_VIEWSTATE.save();   // does nothing before and during the restore
  }
  function setMinimized(on) {
    minimized = !!on;
    renderAndKeep();
  }

  // ---- top bar chip: <board name> · done/total done · N overdue ----
  function updateChips() {
    if (!chips) return;
    const e = B.entry();
    if (!e) { chips.hidden = true; return; }
    const items = e.items || [];
    const done = items.filter(i => i.status === 'done').length;
    const over = items.filter(i => B.isOverdue(i)).length;
    chips.textContent = e.name + ' · ' + done + '/' + items.length + ' done' + (over ? ' · ' + over + ' overdue' : '');
    chips.hidden = false;
  }

  function viewNames() {
    const reg = Object.keys(B.views).filter(B.usable);
    return VIEW_ORDER.filter(v => reg.indexOf(v) >= 0).concat(reg.filter(v => VIEW_ORDER.indexOf(v) < 0));
  }

  // ---- scroll memory (P16-B28c): a view is redrawn on every change (select, edit), which replaces its scrollable
  // elements. Before a redraw every scrolled element (the body and any descendant) is noted under its position in
  // the tree (child-index path from the body); after the redraw the same paths get their offsets back. Generic: no
  // view needs to know about it (List table wrapper, each Kanban column list, the Timeline scrollers). ----
  let lastView = null;
  // walks the tree by child index (no selectors); path = indexes joined by '/', '' = the body itself
  function walkTree(fn) {
    const go = (node, path) => {
      fn(node, path);
      Array.prototype.forEach.call(node.children || [], (c, i) => go(c, path === '' ? String(i) : path + '/' + i));
    };
    go(body, '');
  }
  function saveScroll() {
    const out = [];
    walkTree((n, path) => { if (n.scrollTop || n.scrollLeft) out.push({ path, top: n.scrollTop, left: n.scrollLeft }); });
    return out;
  }
  function restoreScroll(saved) {
    if (!saved.length) return;
    const want = {};
    saved.forEach(s => { want[s.path] = s; });
    walkTree((n, path) => {
      const s = want[path];
      if (s) { n.scrollTop = s.top; n.scrollLeft = s.left; }
    });
  }

  // ---- the Board edge tab (#btn-board: bottom centre of the map area, so it rides the drawer's top edge) ----
  // arrow = what a click does: up opens / restores the drawer, down minimizes it
  const tabBtn = $('btn-board');
  function syncTab() {
    if (!tabBtn) return;
    const shown = B.isOpen() && !minimized;
    const what = B.hasBoard ? 'the board' : 'the releases';
    const label = shown ? 'Minimize ' + what + ' (it stays as a bar)' : B.isOpen() ? 'Restore ' + what
      : 'Open ' + what + ' under the map' + (B.hasBoard ? ' (Timeline, Kanban, List)' : '');
    tabBtn.textContent = shown ? '▼' : '▲';
    tabBtn.title = label;
    tabBtn.setAttribute('aria-label', label);
    tabBtn.setAttribute('aria-pressed', shown ? 'true' : 'false');
  }
  function buttonClick() {
    if (!B.isOpen()) { minimized = false; B.open(); return; }
    setMinimized(!minimized);
  }

  function render() {
    updateChips();
    drawer.hidden = !B.isOpen();
    if (LITE) syncStrip();   // lite: the closed drawer stays on screen as the strip (after the line above: it decides hidden)
    syncTab();
    if (!B.isOpen()) return;
    drawer.classList.toggle('bd-min', minimized);
    btnMin.textContent = minimized ? '▴' : '▾';
    fillSelect();
    select.value = B.boardId() || '';
    archivedCheck.checked = B.showArchived();
    const cur = B.view();
    // b1373: the release list is of the repo, not of one board: the board picker means nothing there
    select.hidden = cur === 'releases';
    archivedBox.hidden = !LITE || !B.hasArchived() || cur === 'releases';
    tabs.textContent = '';
    if (LITE) buildViewMenu(cur);
    else viewNames().forEach(name => {
      const b = el('button', 'ui-ctl', VIEW_LABEL[name] || name);
      b.type = 'button';
      b.setAttribute('aria-pressed', name === cur ? 'true' : 'false');
      b.addEventListener('click', () => {
        // a tab click restores a minimized drawer; setView renders (onChange) only when the view really changes
        const changed = name !== B.view();
        minimized = false;
        B.setView(name);
        if (!changed) renderAndKeep();
      });
      tabs.appendChild(b);
    });
    slotKanban.hidden = cur !== 'kanban';
    slotTimeline.hidden = cur !== 'timeline';
    hint.textContent = (cur && VIEW_HINT[cur]) || '';
    hint.title = hint.textContent;
    if (minimized) return;   // only the bar stays; the view is drawn again on restore
    slotKanban.textContent = '';
    slotTimeline.textContent = '';
    const saved = cur === lastView ? saveScroll() : [];   // a redraw of the same view keeps its scroll offsets (P16-B28c)
    lastView = cur;
    body.textContent = '';
    if (!cur) { body.appendChild(el('div', 'bd-empty', 'No board view is available.')); return; }
    try {
      B.views[cur](body, B.entry());
    } catch (err) {
      console.error('[C4PM_BOARD] view failed', cur, err);
      body.textContent = '';
      body.appendChild(el('div', 'bd-empty', 'The ' + cur + ' view failed: ' + (err && err.message ? err.message : String(err))));
    }
    restoreScroll(saved);
  }

  B.onChange(renderAndKeep);
  B.drawer = { buttonClick, setHeight: size.set, height: size.height, minimize: setMinimized, isMinimized: () => minimized, render };
  updateChips();
  syncTab();
  if (LITE) syncStrip();

  // Phase 30 SV9b (b642): the view-state part 'board' = { open, min, scroll }: the drawer open or closed, and minimized (b1224: a
  // new browser view starts from these two), and the scroll offsets (b1224: { board, view, at }, only while the view is shown and
  // scrolled; used again for the same board and view; the timeline part, set later, places the Timeline by its day). The board, the
  // view and the height are kept already (localStorage c4mp.boardId, c4mp.boardView: board.js; c4mp.boardH: drawer-resize.js).
  // viewState.js loads after this file, so the part is added at DOMContentLoaded (or on the next timer in a loaded page).
  const drawerPart = {
    browser: v => ({ open: v.open, min: v.min }),
    get: () => {
      const out = { open: B.isOpen(), min: minimized };
      const at = out.open && !out.min ? saveScroll() : [];
      if (at.length) out.scroll = { board: B.boardId(), view: B.view(), at };
      return out;
    },
    set: v => {
      if (!v || typeof v !== 'object' || typeof v.open !== 'boolean') return;
      if (!v.open) { if (B.isOpen()) B.close(); return; }
      minimized = !LITE && v.min === true;   // lite has no minimized state
      if (B.isOpen()) render(); else B.open();   // open() renders (onChange)
      const s = v.scroll;
      if (!minimized && s && s.board === B.boardId() && s.view === B.view() && Array.isArray(s.at)) restoreScroll(s.at.filter(Boolean));
    },
  };
  // C4PM_STATE.whenReady (state.js): a page without state.js has no viewState.js either.
  if (window.C4PM_STATE) window.C4PM_STATE.whenReady(() => { if (window.C4PM_VIEWSTATE) window.C4PM_VIEWSTATE.part('board', drawerPart); });
})();
