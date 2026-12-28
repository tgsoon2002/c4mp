// host.js: the viewer host bridge (Phase 17, E9 S1): is this page inside VS Code, and the one door for messages to it.
// Loaded FIRST (src/page/html.ts VIEWER_SCRIPTS): settings.js and the panel scripts read window.C4PM_HOST.
// kind 'vscode-frame' (live serve, ?host=vscode, framed), 'vscode-static' (webview: acquireVsCodeApi exists), 'browser' (otherwise).
// The postMessage target '*' is deliberate: the receiver is the extension's wrapper and checks event.source; the page cannot know
// the webview origin. Nothing secret is sent (a path inside the repo and a number, or a link to open). Who may send to the page: fromHost.
(function () {
  'use strict';

  function detectHost(win) {
    let search = '';
    try { search = (win.location && typeof win.location.search === 'string') ? win.location.search : ''; } catch (e) { search = ''; }
    const framed = !!win.parent && win.parent !== win;
    if (framed && /(^|[?&])host=vscode(&|$)/.test(search)) return { kind: 'vscode-frame', canOpenWindows: false };
    if (typeof win.acquireVsCodeApi === 'function') return { kind: 'vscode-static', canOpenWindows: false };
    return { kind: 'browser', canOpenWindows: true };
  }

  const found = detectHost(window);
  let api = null;   // the webview api: acquireVsCodeApi may be called ONCE per page
  if (found.kind === 'vscode-static') {
    try { api = window.acquireVsCodeApi(); } catch (e) { api = null; }
  }
  const handlers = {};   // type -> [fn]

  function post(msg) {
    if (!msg || typeof msg !== 'object') return false;
    if (found.kind === 'vscode-frame') { window.parent.postMessage(msg, '*'); return true; }
    if (found.kind === 'vscode-static' && api) { api.postMessage(msg); return true; }
    return false;
  }

  function openSource(file, line) {
    if (typeof file !== 'string' || !file) return false;
    if (typeof line !== 'number' || !Number.isInteger(line) || line < 1) return false;
    return post({ c4mp: 'open', file, line });
  }

  // R10 (b1409): a release or target link. In VS Code the extension opens it (it takes https only); a browser opens a new tab.
  function openUrl(url) {
    if (typeof url !== 'string' || !url) return false;
    if (found.kind !== 'browser') return post({ c4mp: 'openUrl', url });
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
  }

  function on(type, fn) {
    if (typeof type !== 'string' || typeof fn !== 'function') return;
    (handlers[type] || (handlers[type] = [])).push(fn);
  }

  // E9 S4: the owners (ViewNode ids) of a repo-relative file: ViewModel.files[].owners (filePanel.js findViewFile). [] when not scanned.
  function ownersOfFile(path) {
    const P = window.C4PM_PANEL_PARTS;
    const vf = P && P.vm && typeof P.vm.findViewFile === 'function' ? P.vm.findViewFile(path) : null;
    return vf && Array.isArray(vf.owners) ? vf.owners.slice() : [];
  }

  // E9 S4: a c-item id or fqn (uid / planId) -> the id the current map tree has, else null.
  function resolveNodeId(id) {
    const M = window.C4PM_MAP;
    if (!M || typeof id !== 'string' || !id) return null;
    if (M.nodeById(id)) return id;
    let found = null;
    (function walk(n) {
      if (found || !n) return;
      if ((n.uid === id || n.planId === id) && M.nodeById(n.id)) { found = n.id; return; }
      (n.children || []).forEach(walk);
    })(window.C4PM_DATA && window.C4PM_DATA.root);
    return found;
  }

  // E9 S4: the inbound messages (accepted only from the host window: see the message listener) and the one outbound 'ready'.
  function wireInbound() {
    on('here', function (msg) {
      const M = window.C4PM_MAP;
      if (!M || typeof M.setHere !== 'function') return;
      const ids = typeof msg.file === 'string' && msg.file ? ownersOfFile(msg.file) : [];
      M.setHere(ids.length ? ids : null);
    });
    on('reveal', function (msg) {
      const M = window.C4PM_MAP;
      const id = resolveNodeId(msg.id);
      if (!M || !id) { post({ c4mp: 'revealFailed', id: msg.id }); return; }
      M.flyTo(id);
      M.select(id);
    });
    on('setting', function (msg) {
      if (msg.key !== 'theme') return;   // the only key a message may set (K b1137)
      const S = window.C4PM_SETTINGS;
      if (!S || !S.DEF.theme.opts.some(function (o) { return o[0] === msg.value; })) return;
      S.set('theme', msg.value, { persist: false });
    });
    // One 'ready' per page load, after every script has run. Snapshot: 'load' is still to come. Live page: viewer.js comes after
    // api/boot (serve-boot.js), so 'load' may be over (b1285); then the next timer, which runs after the whole viewer.js.
    let sent = false;
    const ready = function () { if (!sent) { sent = true; post({ c4mp: 'ready' }); } };
    if (document.readyState === 'complete') setTimeout(ready, 0);
    else window.addEventListener('load', ready);
  }

  // b1280: who may send. Live page: only window.parent. Snapshot webview: the sender is VS Code's outer frame, but VS Code replaces
  // window.parent by the page itself, so the page cannot name it; that frame has the page's own origin (vscode-webview://<id>, one
  // per webview). A page of any other origin is refused, and 'null' (a sandboxed frame) never counts as an own origin.
  function fromHost(event) {
    if (found.kind !== 'vscode-static') return event.source === window.parent;
    const own = window.origin;
    return typeof own === 'string' && own !== '' && own !== 'null' && event.origin === own;
  }

  if (found.kind !== 'browser' && typeof window.addEventListener === 'function') {
    window.addEventListener('message', function (event) {
      const msg = event && event.data;
      if (!msg || typeof msg.c4mp !== 'string') return;
      if (!fromHost(event)) return;
      (handlers[msg.c4mp] || []).slice().forEach(fn => fn(msg));
    });
  }

  window.C4PM_HOST = { kind: found.kind, canOpenWindows: found.canOpenWindows, openSource, openUrl, post, on };
  if (found.kind !== 'browser') wireInbound();   // E9 S4: here / reveal / setting in, ready out
})();
