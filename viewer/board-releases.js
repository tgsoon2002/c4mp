// board-releases.js: the Releases view of the board drawer (b1373 R8). One scrollable list: next, planned, past; a click
// on a release opens its notes and items. Read-only, except on a c4mp serve page: in / skip toggles on next and planned
// releases (b1411). The data is window.C4PM_DATA.releases (ViewReleases, src/types.ts).
// The drawer calls the registered function again on every C4PM_BOARD change, so the open releases are kept here.
// C4MP Lite has no data in the page: window.C4MP_RELEASES_LOAD (WebLite) reads it when the view is first drawn (b1408).
// All text of the notes, board and commits goes in through textContent: nothing of it is ever markup.
(function () {
  'use strict';
  const B = window.C4PM_BOARD;
  const LOAD = window.C4MP_RELEASES_LOAD;
  let DATA = (window.C4PM_DATA && window.C4PM_DATA.releases) || undefined;
  if (!B || !(DATA || LOAD)) return;   // no release data and no way to read it: the drawer has no Releases tab
  let loading = false;
  let failed = '';

  const KIND_LETTER = { task: 'T', feature: 'F', issue: 'I', bug: 'B', decision: 'D', question: 'Q' };
  const STATUS_CLASS = { planned: 1, 'in-progress': 1, done: 1, abandoned: 1 };   // known words only get a colour class
  const RELEASE_DOT = { past: 'done', next: 'in-progress', planned: 'planned' };
  const REPO_KINDS = { repo: '', 'github-release': '/releases', 'homebrew-tap': '', 'scoop-bucket': '' };   // where = owner/repo on GitHub
  const WEB_RE = /^https?:\/\//i;
  const TOKEN_RE = /(`[^`]+`)|(https?:\/\/[^\s<>"'`]+)|\b(b\d+)\b/g;

  // The in / skip toggles write the repo, so only a page of c4mp serve has them (as the board edits, b645): never the
  // c4mp view page, C4MP Lite or the static page of VS Code.
  const LIVE = window.C4PM_LIVE && typeof window.C4PM_LIVE.request === 'function' ? window.C4PM_LIVE : null;
  let saving = false;    // one mark at a time
  let markError = '';

  const opened = new Set();   // release keys, and '' for the problem list
  // A mark makes serve reload the page: there the open rows are kept for the tab.
  const OPEN_KEY = 'c4mp.releases.open:' + ((window.C4PM_DATA && window.C4PM_DATA.repoPath) || '');
  if (LIVE) {
    try { (JSON.parse(window.sessionStorage.getItem(OPEN_KEY)) || []).forEach(k => opened.add(k)); } catch (err) { /* nothing kept */ }
  }
  function keepOpened() {
    if (!LIVE) return;
    try { window.sessionStorage.setItem(OPEN_KEY, JSON.stringify([...opened])); } catch (err) { /* storage blocked: nothing kept */ }
  }
  let actions = { select: () => {}, openUrl: () => {} };

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  const dot = status => el('span', 'bd-dot st-dot' + (STATUS_CLASS[status] ? ' st-' + status : ''));

  // Only http and https become live; anything else is shown as text by the caller.
  function link(url, text, cls) {
    const a = el('a', cls, text);
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.addEventListener('click', ev => {
      if (ev && ev.preventDefault) ev.preventDefault();
      actions.openUrl(url);
    });
    return a;
  }

  function itemLink(id) {
    const b = el('button', 'ui-link brl-ref', id);
    b.type = 'button';
    b.title = B.item(id).title;
    b.addEventListener('click', ev => actions.select(id, ev));
    return b;
  }

  // A URL in running text does not take the sentence's punctuation or an unopened bracket with it.
  function trimUrl(url) {
    const count = c => url.split(c).length - 1;
    for (;;) {
      const last = url.slice(-1);
      if ('.,;:!?'.indexOf(last) >= 0 || (last === ')' && count(')') > count('(')) || (last === ']' && count(']') > count('['))) url = url.slice(0, -1);
      else return url;
    }
  }

  // One line of the notes as DOM: `code`, the ids of board items and http(s) URLs are made live, the rest is text.
  function renderNoteLine(text) {
    const out = el('span');
    let from = 0;
    const plain = to => { if (to > from) out.appendChild(document.createTextNode(text.slice(from, to))); };
    for (const m of String(text).matchAll(TOKEN_RE)) {
      let node = null;
      let length = m[0].length;
      if (m[1]) node = el('code', null, m[1].slice(1, -1));
      else if (m[2]) {
        const url = trimUrl(m[2]);
        length = url.length;
        node = link(url, url);
      } else if (B.item(m[3])) node = itemLink(m[3]);
      if (!node) continue;
      plain(m.index);
      out.appendChild(node);
      from = m.index + length;
    }
    plain(text.length);
    return out;
  }

  // The lines of a section as blocks: a bullet with its wrapped lines is one block, a fenced block stays as written.
  function noteBlocks(lines) {
    const out = [];
    let cur = null;
    let code = null;
    lines.forEach(line => {
      if (/^\s*(```|~~~)/.test(line)) {
        if (code) { code = null; } else { code = { kind: 'code', lines: [] }; out.push(code); }
        cur = null;
        return;
      }
      if (code) { code.lines.push(line); return; }
      const bullet = /^(\s*)(?:[-*+]|\d+\.)\s+(.*)$/.exec(line);
      if (bullet) { cur = { kind: 'li', depth: Math.min(Math.floor(bullet[1].length / 2), 3), text: bullet[2] }; out.push(cur); }
      else if (!line.trim()) cur = null;
      else if (cur) cur.text += ' ' + line.trim();
      else { cur = { kind: 'p', text: line.trim() }; out.push(cur); }
    });
    return out;
  }

  function notes(section) {
    const box = el('div', 'brl-sec');
    if (section.heading) box.appendChild(el('h4', 'brl-h ui-label', section.heading));
    noteBlocks(section.lines).forEach(b => {
      if (b.kind === 'code') { box.appendChild(el('pre', 'brl-code', b.lines.join('\n'))); return; }
      const d = el('div', b.kind === 'li' ? 'brl-li brl-d' + b.depth : 'brl-p');
      d.appendChild(renderNoteLine(b.text));
      box.appendChild(d);
    });
    return box;
  }

  function itemRow(item, release, marked) {
    const known = item.kind === 'board' && B.item(item.ref);
    const can = canMark(release);
    // a mentioned (not done) item holds its mark as pendingMark: only the page that can change it shows it
    const skipped = marked ? item.mark === 'skip' : can && item.pendingMark === 'skip';
    const row = el('li', 'brl-item' + (skipped ? ' skip' : '') + (known && B.selectedId() === item.ref ? ' sel ui-sel' : ''));
    const main = el(known ? 'button' : 'div', 'brl-item-main');
    if (known) {
      main.type = 'button';
      main.addEventListener('click', ev => actions.select(item.ref, ev));
      main.appendChild(el('span', 'bd-kind bk-' + (KIND_LETTER[known.kind] ? known.kind : 'task'), KIND_LETTER[known.kind] || '?'));
    }
    main.appendChild(el('span', 'brl-id', item.kind === 'commit' ? item.ref.slice('commit:'.length) : item.ref));
    main.appendChild(el('span', 'brl-title', item.title));
    row.appendChild(main);
    const meta = el('span', 'brl-meta');
    if (item.status) { const s = el('span', 'brl-st'); s.appendChild(dot(item.status)); s.appendChild(document.createTextNode(item.status)); meta.appendChild(s); }
    if (can) {
      meta.appendChild(markButton(release, item.ref, skipped));
      if (!marked) meta.appendChild(el('span', 'brl-note', 'takes effect once done'));
    } else if (marked && release.status !== 'past') meta.appendChild(el('span', 'brl-mark ui-pill', skipped ? 'skip' : 'in'));
    if (item.plannedIn && item.plannedIn !== release.boardItem) {
      const s = el('span', 'brl-note', 'planned in ');
      s.appendChild(B.item(item.plannedIn) ? itemLink(item.plannedIn) : document.createTextNode(item.plannedIn));
      meta.appendChild(s);
    }
    if (item.commits && item.commits.length) meta.appendChild(el('span', 'brl-note', item.commits.join(' ')));
    row.appendChild(meta);
    return row;
  }

  function itemList(heading, items, release, marked) {
    const box = el('div', 'brl-sec');
    box.appendChild(el('h4', 'brl-h ui-label', heading + ' (' + items.length + ')'));
    const ul = el('ul', 'brl-items');
    items.forEach(i => ul.appendChild(itemRow(i, release, marked)));
    box.appendChild(ul);
    return box;
  }

  function targetUrl(t) {
    return [t.url, t.where].find(u => WEB_RE.test(u || '')) || null;   // url: the model's page of an owner/repo target
  }

  function counts(release) {
    const skipped = release.items.filter(i => i.mark === 'skip').length;
    if (release.status === 'past') return plural(release.items.length, 'item');
    return (release.items.length - skipped) + ' in' + (skipped ? ' · ' + skipped + ' skipped' : '');
  }

  // Only next and planned releases take a mark; a planned one without a version cannot be named in the marks file.
  function canMark(release) {
    return !!LIVE && release.status !== 'past' && (release.status === 'next' || !!release.version);
  }

  // Put a written mark on the page data, so the page shows it even while unsaved board edits hold back the reload.
  function applyMark(release, ref, mark) {
    if (ref.startsWith('target:')) {
      const id = ref.slice('target:'.length);
      const from = mark === 'skip' ? release.targets : release.skippedTargets || [];
      const t = from.find(x => x.id === id);
      if (!t) return;
      from.splice(from.indexOf(t), 1);
      (mark === 'skip' ? (release.skippedTargets || (release.skippedTargets = [])) : release.targets).push(t);
      return;
    }
    const item = release.items.find(i => i.ref === ref);
    if (item) item.mark = mark;
    else (release.mentioned || []).filter(i => i.ref === ref).forEach(i => { i.pendingMark = mark; });
  }

  // POST api/release-mark: serve writes one line of plan/release-marks.txt, rebuilds, and live.js reloads the page.
  function sendMark(release, ref, mark) {
    const redraw = () => { if (B.view() === 'releases' && B.drawer) B.drawer.render(); };
    const done = error => { saving = false; markError = error; redraw(); };
    const lost = () => done('Mark not saved: c4mp serve is not running.');
    saving = true;
    markError = '';
    redraw();
    let sent;
    try {
      sent = LIVE.request('POST', 'api/release-mark', { expect: (LIVE.stamps && LIVE.stamps.marks) || '', release: release.key, item: ref, mark });
    } catch (e) { lost(); return; }
    sent.then(ans => {
      const json = (ans && ans.json) || {};
      if (ans && ans.status === 200 && json.ok) {
        if (LIVE.stamps && typeof json.stamp === 'string') LIVE.stamps.marks = json.stamp;
        applyMark(release, ref, mark);
        done('');
        return;
      }
      done('Mark not saved: ' + ((json.error && json.error.message) || json.message || 'c4mp serve answered ' + (ans && ans.status)));
    }, lost);
  }

  // The in / skip toggle of one item or target; it writes, so it is drawn only where canMark says so.
  function markButton(release, ref, skipped) {
    const b = el('button', 'brl-mark-btn ui-pill', skipped ? 'skip' : 'in');
    b.type = 'button';
    b.disabled = saving;
    b.setAttribute('aria-pressed', skipped ? 'false' : 'true');
    b.title = skipped ? 'Skipped. Click to put ' + ref + ' back in' : 'In. Click to skip ' + ref;
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', () => sendMark(release, ref, skipped ? 'in' : 'skip'));
    return b;
  }

  // One target chip, with its toggle where the release takes marks (a skipped target is drawn only there).
  function targetChip(release, t, skipped) {
    const url = targetUrl(t);
    const cls = 'brl-chip ui-pill' + (skipped ? ' skip' : '');
    const chip = url ? link(url, t.label || t.id, cls) : el('span', cls, t.label || t.id);
    chip.title = t.kind + ': ' + t.where;
    if (!canMark(release)) return chip;
    const box = el('span', 'brl-target');
    box.appendChild(chip);
    box.appendChild(markButton(release, 'target:' + t.id, skipped));
    return box;
  }

  // A button that opens and closes one part of the list; the part is drawn only when open.
  function toggle(key, cls, redraw) {
    const b = el('button', cls);
    b.type = 'button';
    b.setAttribute('aria-expanded', opened.has(key) ? 'true' : 'false');
    b.addEventListener('click', () => { if (opened.has(key)) opened.delete(key); else opened.add(key); keepOpened(); redraw(); });
    b.appendChild(el('span', 'brl-arrow', opened.has(key) ? '▾' : '▸'));
    return b;
  }

  function releaseRow(release, redraw) {
    const sec = el('section', 'brl-rel ui-card brl-' + release.status);
    const head = el('div', 'brl-head');
    const open = toggle(release.key, 'brl-toggle', redraw);
    open.appendChild(el('strong', 'brl-name', release.title));
    open.appendChild(el('span', 'brl-date', release.date || (release.status === 'next' ? '' : 'no date')));
    const status = el('span', 'brl-status ui-pill');
    status.appendChild(dot(RELEASE_DOT[release.status]));
    status.appendChild(document.createTextNode(release.status));
    open.appendChild(status);
    open.appendChild(el('span', 'brl-count', counts(release)));
    head.appendChild(open);

    const links = el('span', 'brl-links');
    release.targets.forEach(t => links.appendChild(targetChip(release, t, false)));
    if (canMark(release)) (release.skippedTargets || []).forEach(t => links.appendChild(targetChip(release, t, true)));
    const tag = release.tag && release.tag.name;
    if (release.url && WEB_RE.test(release.url)) links.appendChild(link(release.url, tag || 'release page', 'brl-page'));
    else if (tag) links.appendChild(el('span', 'brl-note', tag));
    head.appendChild(links);
    sec.appendChild(head);
    if (!opened.has(release.key)) return sec;

    const body = el('div', 'brl-body');
    if (release.boardItem && B.item(release.boardItem)) {
      const p = el('div', 'brl-note', 'Releases board item ');
      p.appendChild(itemLink(release.boardItem));
      body.appendChild(p);
    }
    if (LIVE && release.status !== 'past' && !canMark(release)) body.appendChild(el('div', 'brl-note', 'No version yet, so no in/skip marks: put one in the title of its releases board item.'));
    release.sections.forEach(s => body.appendChild(notes(s)));
    if (release.items.length) body.appendChild(itemList('Items', release.items, release, true));
    if (release.mentioned && release.mentioned.length) body.appendChild(itemList('Mentioned by commits, not done (not counted)', release.mentioned, release, false));
    if (!release.sections.length && !release.items.length && !(release.mentioned || []).length) body.appendChild(el('div', 'brl-note', 'No notes and no items.'));
    sec.appendChild(body);
    return sec;
  }

  // Where "not released" starts (spec 2.3).
  function cutText(cut) {
    const last = DATA.releases.find(r => r.status === 'past');
    const version = last ? last.title : null;
    if (cut.kind === 'tag') return 'since ' + (version || cut.ref) + ' (tag ' + cut.ref + (cut.date ? ', ' + cut.date.slice(0, 10) : '') + ')';
    if (cut.kind === 'notes-commit') return 'since ' + (version || 'the last release') + ' (commit ' + String(cut.ref).slice(0, 8) + (cut.date ? ', ' + cut.date.slice(0, 10) : '') + ')';
    if (cut.kind === 'date') return 'since about ' + String(cut.date).slice(0, 10) + ' (by date)';
    return 'no past release';
  }

  function strip() {
    const box = el('div', 'brl-strip');
    if (DATA.branch) {
      box.appendChild(document.createTextNode('Branch '));
      box.appendChild(el('code', null, DATA.branch));
    } else box.appendChild(document.createTextNode('No branch'));
    let text = ' · ' + cutText(DATA.cut);
    const next = DATA.releases.find(r => r.status === 'next');
    if (next) {
      const ready = next.items.filter(i => i.mark !== 'skip');
      const commits = new Set();
      ready.forEach(i => {
        if (i.kind === 'commit') commits.add(i.ref.slice('commit:'.length));
        (i.commits || []).forEach(c => commits.add(c));
      });
      text += ' · ' + plural(ready.filter(i => i.kind === 'board').length, 'item') + ', ' + plural(commits.size, 'commit') + ' ready';
    }
    if (DATA.commitsLeft) text += ' · ' + plural(DATA.commitsLeft, 'more commit') + ' not shown';
    box.appendChild(document.createTextNode(text));
    return box;
  }

  function problems(redraw) {
    const box = el('div', 'brl-problems');
    const b = toggle('', 'ui-link brl-problems-toggle', redraw);
    b.appendChild(el('span', null, plural(DATA.problems.length, 'problem')));
    box.appendChild(b);
    if (opened.has('')) {
      const ul = el('ul');
      DATA.problems.forEach(p => ul.appendChild(el('li', null, p)));
      box.appendChild(ul);
    }
    return box;
  }

  function drawReleases(container, data, opts) {
    actions = opts;
    const redraw = () => {
      const old = container.children[0];
      const top = old ? old.scrollTop : 0;
      container.textContent = '';
      const box = el('div', 'brl');
      box.setAttribute('aria-label', 'Releases');
      box.appendChild(strip());
      if (markError) {
        const error = el('div', 'brl-mark-error', markError);
        error.setAttribute('role', 'alert');
        box.appendChild(error);
      }
      if (data.problems.length) box.appendChild(problems(redraw));
      data.releases.forEach(r => box.appendChild(releaseRow(r, redraw)));
      if (!data.releases.length) box.appendChild(el('div', 'bd-empty', 'No releases yet.'));
      container.appendChild(box);
      box.scrollTop = top;
    };
    redraw();
  }

  // One read per page: the drawer draws again when it ends, if the reader is still on this view.
  function loadOnce() {
    if (loading) return;
    loading = true;
    Promise.resolve().then(LOAD)
      .then(data => { DATA = data; }, err => { failed = (err && err.message) || String(err); })
      .then(() => { if (B.view() === 'releases' && B.drawer) B.drawer.render(); });
  }

  B.views.releases = function (container) {
    if (!DATA) {
      // Lite: nothing was read yet (undefined), the repo has nothing to show (null), or the read failed.
      container.textContent = '';
      const text = failed ? 'Releases not loaded: ' + failed
        : DATA === null ? 'No releases: this repo has no release notes file, releases board or version tag.' : 'Loading releases…';
      container.appendChild(el('div', 'bd-empty', text));
      if (DATA === undefined && !failed) loadOnce();
      return;
    }
    drawReleases(container, DATA, {
      select: (id, ev) => {
        B.select(id);
        if (window.C4PM_SIDE && ev) window.C4PM_SIDE.reveal(ev);   // lite and phone: show the item's panel, as the List view does
      },
      openUrl: url => {
        const host = window.C4PM_HOST;
        if (!(host && host.openUrl && host.openUrl(url))) window.open(url, '_blank', 'noopener,noreferrer');
      },
    });
  };
})();
