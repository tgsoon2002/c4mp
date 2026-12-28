// report.js: View page "Report a problem" (P33, b774). Loaded after host.js so the error ring starts early.
// installErrorCapture keeps the last 20 window errors (message + file name only). addReportRow draws the settings row.
// The person reads the text in the popup, then Copy or Download .txt. No network, no link.
(function () {
  'use strict';

  const RING = 20;
  const errors = [];
  let installed = false;

  function fileNameOf(p) {
    const s = String(p || '').replace(/\\/g, '/').split(/[?#]/)[0];
    const parts = s.split('/');
    return parts[parts.length - 1] || '';
  }

  // Strip file URLs, home paths and Windows drive paths; keep the file name. Also drop any scheme:// URL
  // without writing those scheme strings in this file (the page URL rule).
  function clean(s) {
    let t = String(s == null ? '' : s);
    t = t.replace(/[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s]*/g, function (m) { return fileNameOf(m); });
    t = t.replace(/\/(?:Users|home|root|var|tmp|private|opt|mnt|Volumes|etc|srv)\/[^\s]*/g, function (m) { return fileNameOf(m); });
    t = t.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, '<email>');
    t = t.replace(/[A-Za-z]:\\[^\s]*/g, function (m) { return fileNameOf(m); });
    return t;
  }

  function pushError(message, source) {
    errors.push({
      message: clean(message),
      file: fileNameOf(clean(source) || source),
      time: Date.now(),
    });
    while (errors.length > RING) errors.shift();
  }

  function installErrorCapture() {
    if (installed) return;
    installed = true;
    if (typeof window.addEventListener !== 'function') return;
    window.addEventListener('error', function (e) {
      const msg = e && e.message != null ? e.message : String(e || '');
      const src = e && e.filename ? e.filename : '';
      pushError(msg, src);
    });
    window.addEventListener('unhandledrejection', function (e) {
      const r = e && e.reason;
      const msg = r && r.message != null ? r.message : String(r == null ? '' : r);
      pushError(msg, '');
    });
  }

  function shortBrowser(ua) {
    const raw = clean(ua);
    if (!raw) return '(unknown)';
    const tokens = raw.match(/[A-Za-z][A-Za-z0-9._-]*\/[0-9][^\s]*/g);
    return tokens && tokens.length ? tokens.join(' ') : raw.slice(0, 80);
  }

  function countNodes(n) {
    if (!n) return 0;
    let c = 1;
    (n.subregions || []).forEach(function (ch) { c += countNodes(ch); });
    (n.children || []).forEach(function (ch) { c += countNodes(ch); });
    return c;
  }

  function countPage(D) {
    const elements = countNodes(D && D.root);
    const relations = D && Array.isArray(D.relations) ? D.relations.length : 0;
    let boardItems = 0;
    const boards = D && D.board && Array.isArray(D.board.boards) ? D.board.boards : [];
    boards.forEach(function (b) { boardItems += (b && Array.isArray(b.items) ? b.items.length : 0); });
    return { elements: elements, relations: relations, boardItems: boardItems };
  }

  function pageVersion() {
    const D = window.C4PM_DATA;
    if (!D || typeof D.toolVersion !== 'string' || !D.toolVersion) return '(unknown)';
    const at = D.toolVersion.indexOf('@');
    return at >= 0 ? D.toolVersion.slice(at + 1) : D.toolVersion;
  }

  function selectedId() {
    if (window.C4PM_MAP && typeof window.C4PM_MAP.selectedId === 'function') return window.C4PM_MAP.selectedId() || '';
    if (window.C4PM_STATE && window.C4PM_STATE.map) return window.C4PM_STATE.map.selectedId || '';
    return '';
  }

  function collectInfo() {
    const D = window.C4PM_DATA || {};
    const ua = (typeof navigator !== 'undefined' && navigator && navigator.userAgent) ? navigator.userAgent : '';
    const view = window.C4PM_MODE && typeof window.C4PM_MODE.get === 'function' ? window.C4PM_MODE.get() : '';
    return {
      version: pageVersion(),
      browser: shortBrowser(ua),
      view: view || '(unknown)',
      selected: selectedId(),
      counts: countPage(D),
      errors: errors.map(function (e) { return e.file ? (e.message + ' (' + e.file + ')') : e.message; }),
    };
  }

  function buildPageReportText(info) {
    const i = info || {};
    const version = i.version || '(unknown)';
    const counts = i.counts || {};
    const lines = [];
    lines.push('c4mp ' + version);
    lines.push('Report a problem');
    lines.push('browser: ' + clean(i.browser || '(unknown)'));
    lines.push('view: ' + clean(i.view || '(unknown)'));
    lines.push('selected: ' + (i.selected ? clean(String(i.selected)) : '(none)'));
    lines.push('counts: ' + (counts.elements || 0) + ' elements, ' + (counts.relations || 0) + ' relations, ' + (counts.boardItems || 0) + ' board items');
    lines.push('errors:');
    const errs = Array.isArray(i.errors) ? i.errors : [];
    if (errs.length === 0) lines.push('(none)');
    else errs.forEach(function (e) { lines.push(clean(String(e))); });
    lines.push('To open a prefilled GitHub issue, run: c4mp bug-report --issue');
    return lines.join('\n');
  }

  function copyText(text, btn) {
    const done = function () { if (btn) btn.textContent = 'Copied'; };
    const failed = function () { if (btn) btn.textContent = 'Copy failed'; };
    const fallback = function () {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        if (typeof ta.select === 'function') ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok === false) throw new Error('copy refused');
        done();
      } catch (err) { failed(); }
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
      else fallback();
    } catch (err) { fallback(); }
  }

  function addReportRow(pop) {
    if (!pop) return;
    const row = document.createElement('div');
    row.className = 'set-report';
    const lab = document.createElement('div');
    lab.className = 'set-l';
    lab.textContent = 'Report a problem';
    row.appendChild(lab);
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.textContent = 'Report a problem';
    row.appendChild(openBtn);
    const box = document.createElement('div');
    box.className = 'set-report-box';
    box.hidden = true;
    const ta = document.createElement('textarea');
    ta.readOnly = true;
    ta.setAttribute('readonly', 'readonly');
    ta.setAttribute('aria-label', 'Report a problem');
    box.appendChild(ta);
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = 'Copy';
    box.appendChild(copyBtn);
    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.textContent = 'Download .txt';
    box.appendChild(dlBtn);
    row.appendChild(box);
    pop.appendChild(row);

    function currentText() {
      const text = buildPageReportText(collectInfo());
      ta.value = text;
      return text;
    }

    openBtn.addEventListener('click', function () {
      box.hidden = !box.hidden;
      if (!box.hidden) currentText();
    });
    copyBtn.addEventListener('click', function () { copyText(currentText(), copyBtn); });
    dlBtn.addEventListener('click', function () {
      const text = currentText();
      const C = window.C4PM_CONTROLS;
      if (C && typeof C.downloadText === 'function') C.downloadText('c4mp-report.txt', text, 'text/plain');
    });
  }

  window.C4PM_REPORT = { installErrorCapture: installErrorCapture, buildPageReportText: buildPageReportText, addReportRow: addReportRow };
  installErrorCapture();
})();
