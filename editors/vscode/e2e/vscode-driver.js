'use strict';
// Drives one real VS Code window over the DevTools protocol (no macOS permission needed): launch with its own profile,
// command palette, quick input, webviews, screenshots, close. Used by run.js. Plain Node 20, no dependency.
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { Cdp, killTree } = require('../../../scripts/cdp-page.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** A target that is going away may never answer: give up after ms. */
const within = (ms, promise) => {
  let t;
  return Promise.race([promise, new Promise((_, no) => { t = setTimeout(() => no(new Error(`no answer in ${ms} ms`)), ms); })]).finally(() => clearTimeout(t));
};

/** The VS Code to test: env C4MP_VSCODE_APP, else the macOS app. `exe` is the window program, `cli` the `code` command. */
function findVsCode() {
  const app = process.env.C4MP_VSCODE_APP || '/Applications/Visual Studio Code.app';
  const exe = path.join(app, 'Contents', 'MacOS', 'Code');
  const cli = path.join(app, 'Contents', 'Resources', 'app', 'bin', 'code');
  return fs.existsSync(cli) ? { exe: fs.existsSync(exe) ? exe : path.join(app, 'Contents', 'MacOS', 'Electron'), cli } : null;
}

function getJson(port, route) {
  return new Promise((resolve, reject) => {
    http.get({ agent: false, host: '127.0.0.1', port, path: route }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

/** Polls fn until it gives a truthy value; a throw counts as "not yet". */
async function until(what, fn, ms = 20000) {
  const end = Date.now() + ms;
  let last = '';
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { last = ` (${e.message})`; }
    if (Date.now() > end) throw new Error(`not seen in ${ms / 1000} s: ${what}${last}`);
    await sleep(150);
  }
}

const KEYS = { Enter: 13, Escape: 27, F1: 112, F8: 119, ArrowRight: 39 };
const META = 4;

class VsCode {
  /** opts: exe, userDir, extDir, folder, port (DevTools), env, logFile */
  static async launch(opts) {
    const args = [
      ...(opts.folder ? [opts.folder] : []),   // first: an unknown flag before it would take it as its value
      // --shared-data-dir: without it VS Code also writes ~/.vscode-shared (the Open Recent list), whatever the user data folder is
      `--user-data-dir=${opts.userDir}`, `--shared-data-dir=${opts.userDir}-shared`, `--extensions-dir=${opts.extDir}`, `--remote-debugging-port=${opts.port}`,
      '--new-window', '--skip-welcome', '--skip-release-notes', '--disable-telemetry', '--disable-updates', '--disable-workspace-trust',
      '--use-inmemory-secretstorage', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    ];
    const log = fs.openSync(opts.logFile, 'a');
    const proc = spawn(opts.exe, args, { env: { ...opts.env, VSCODE_CLI: '1' }, stdio: ['ignore', log, log], detached: true });
    fs.closeSync(log);
    const vs = new VsCode();
    vs.proc = proc;
    vs.port = opts.port;
    vs.conns = new Map();
    vs.onExit = () => killTree(proc);
    process.on('exit', vs.onExit);
    try {
      const page = await until('the workbench page', async () => (await getJson(opts.port, '/json/list')).find((t) => t.type === 'page' && /workbench/.test(t.url)), 60000);
      vs.page = await Cdp.connect(page.webSocketDebuggerUrl);
      await vs.page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await until('the status bar', () => vs.eval(`!!document.querySelector('.part.statusbar .statusbar-item')`), 60000);
      await sleep(1500);
      return vs;
    } catch (e) {
      await vs.close();
      throw e;
    }
  }

  async evalOn(cdp, expr) {
    const r = await within(15000, cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }));
    if (r.exceptionDetails) throw new Error(((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text).slice(0, 300));
    return r.result.value;
  }
  /** Value of a JS expression in the workbench window. */
  eval(expr) { return this.evalOn(this.page, expr); }

  async shot(file) {
    const r = await this.page.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  }

  async key(key, modifiers = 0) {
    const base = { key, code: key, windowsVirtualKeyCode: KEYS[key] || key.toUpperCase().charCodeAt(0), modifiers };
    if (!KEYS[key]) base.code = 'Key' + key.toUpperCase();
    await this.page.send('Input.dispatchKeyEvent', { type: key === 'Enter' ? 'keyDown' : 'rawKeyDown', ...base, ...(key === 'Enter' ? { text: '\r' } : {}) });
    await this.page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  /** A real mouse click at window coordinates (it reaches webviews too). alt: Alt held; button 'right' opens the context menu. */
  async click(x, y, { alt = false, button = 'left' } = {}) {
    const m = { x, y, modifiers: alt ? 1 : 0, button, clickCount: 1 };
    await this.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers: m.modifiers });
    await this.page.send('Input.dispatchMouseEvent', { type: 'mousePressed', buttons: button === 'left' ? 1 : 2, ...m });
    await this.page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', buttons: 0, ...m });
  }
  /** Real click on the first element of the workbench the JS expression gives. */
  async clickOn(what, elExpr, opts) {
    const r = await until(what, () => this.eval(`(()=>{const e=${elExpr};if(!e)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return r.width?{x:r.x+r.width/2,y:r.y+r.height/2}:null})()`));
    await this.click(r.x, r.y, opts);
  }

  // ---- quick input (palette, pick lists, input boxes)
  quick() {
    return this.eval(`(()=>{const w=document.querySelector('.quick-input-widget');if(!w||w.style.display==='none'||!w.offsetHeight)return null;
      const t=w.querySelector('.quick-input-title');const i=w.querySelector('.quick-input-box input, .quick-input-box textarea');const m=w.querySelector('.quick-input-message');
      return {title:t?t.textContent:'',value:i?i.value:'',placeholder:i?(i.placeholder||i.getAttribute('aria-label')||''):'',message:m?m.textContent:'',
        rows:[...w.querySelectorAll('.quick-input-list .monaco-list-row')].map(r=>(r.querySelector('.label-name')||r).textContent.trim())}})()`);
  }
  waitQuick(what, test, ms) { return until(`quick input: ${what}`, async () => { const q = await this.quick(); return q && test(q) ? q : null; }, ms); }
  async type(text) {
    await this.eval(`(()=>{const i=document.querySelector('.quick-input-widget .quick-input-box input, .quick-input-widget .quick-input-box textarea');i.focus();i.select();})()`);
    await this.page.send('Input.insertText', { text });
  }
  async escape() { await this.key('Escape'); await sleep(250); }
  /** Opens the palette with `text` typed and gives the rows. */
  async palette(text) {
    for (let i = 0; i < 4; i++) {   // a view that takes the focus while it loads closes the palette
      await this.escape();
      await this.key('F1');
      await this.waitQuick('the palette', (q) => q.value.startsWith('>'));
      await this.type('>' + text);
      await sleep(700);
      const q = await this.quick();
      if (q) return q.rows;
    }
    throw new Error(`the palette closes by itself (${text})`);
  }
  /** Runs one palette command by its exact title. */
  async command(title) {
    await this.palette(title);
    await this.pick(title);
  }
  /** Clicks the first line of the active editor that holds `has`, goes to its end and types `text`, then saves. */
  async typeAfter(has, text) {
    await this.clickOn(`line ${has}`, `[...document.querySelectorAll('.editor-group-container.active .view-line')].find(l=>l.textContent.replace(/\\u00a0/g,' ').includes(${JSON.stringify(has)}))`);
    await this.key('ArrowRight', META);
    await this.page.send('Input.insertText', { text });
    await this.command('File: Save');
    await sleep(500);
  }
  /** Opens a file of the workspace through Quick Open and waits for its tab. */
  async openFile(name) {
    await this.escape();
    await this.key('F1');
    await this.waitQuick('the palette', (q) => q.value.startsWith('>'));
    await this.type(name);
    await this.waitQuick(`file ${name}`, (q) => q.rows.length > 0 && q.rows[0].includes(path.basename(name)));
    await this.key('Enter');
    await until(`tab ${name}`, async () => (await this.activeTab()).includes(path.basename(name)));
  }
  /** Picks the row with this label in an open pick list. */
  async pick(label) {
    await this.waitQuick(`row ${label}`, (q) => q.rows.includes(label));
    await this.clickOn(`row ${label}`, `[...document.querySelectorAll('.quick-input-list .monaco-list-row')].find(r=>(r.querySelector('.label-name')||r).textContent.trim()===${JSON.stringify(label)})`);
    await sleep(300);
  }

  // ---- what the workbench shows
  activeTab() { return this.eval(`(()=>{const g=document.querySelector('.editor-group-container.active .tab.active')||document.querySelector('.tab.active');return g?(g.getAttribute('aria-label')||g.textContent):''})()`); }
  /** One text per open editor column: the active tab of each. */
  columns() { return this.eval(`[...document.querySelectorAll('.editor-group-container')].map(g=>{const t=g.querySelector('.tab.active');return t?t.textContent.trim():''})`); }
  /** "Ln 5, Col 1" of the status bar. */
  cursor() { return this.eval(`(document.querySelector('[id="status.editor.selection"]')||{}).textContent||''`); }
  statusItem() { return this.eval(`(()=>{const e=[...document.querySelectorAll('.statusbar-item')].find(x=>/tgsoon2002\\.c4mp/.test(x.id));return e?e.textContent.trim():''})()`); }
  toasts() { return this.eval(`[...document.querySelectorAll('.notifications-toasts .notification-list-item')].map(n=>({text:(n.querySelector('.notification-list-item-message')||n).textContent.trim(),buttons:[...n.querySelectorAll('.notification-list-item-buttons-container .monaco-button')].map(b=>b.textContent.trim())}))`); }
  async waitToast(what, re, ms) { return until(`message ${what}`, async () => (await this.toasts()).find((t) => re.test(t.text)), ms); }
  async clearToasts() { await this.eval(`document.querySelectorAll('.notifications-toasts .codicon-notifications-clear, .notifications-toasts .codicon-close').forEach(b=>b.click())`); await sleep(300); }
  toastButton(label) { return this.clickOn(`button ${label}`, `[...document.querySelectorAll('.notifications-toasts .monaco-button')].find(b=>b.textContent.trim()===${JSON.stringify(label)})`); }
  dialog() { return this.eval(`(()=>{const d=document.querySelector('.monaco-dialog-box');return d?{text:d.textContent,buttons:[...d.querySelectorAll('.monaco-button')].map(b=>b.textContent.trim())}:null})()`); }
  dialogButton(label) { return this.clickOn(`dialog button ${label}`, `[...document.querySelectorAll('.monaco-dialog-box .monaco-button')].find(b=>b.textContent.trim()===${JSON.stringify(label)})`); }
  menuRows() { return this.eval(`(()=>{const hosts=[document,...[...document.querySelectorAll('.shadow-root-host')].map(h=>h.shadowRoot).filter(Boolean)];return hosts.flatMap(h=>[...h.querySelectorAll('.monaco-menu .action-label')].map(a=>a.textContent.trim())).filter(Boolean)})()`); }
  async menuPick(label) {
    const p = await until(`menu row ${label}`, () => this.eval(`(()=>{const hosts=[document,...[...document.querySelectorAll('.shadow-root-host')].map(h=>h.shadowRoot).filter(Boolean)];
      const a=hosts.flatMap(h=>[...h.querySelectorAll('.monaco-menu .action-label')]).find(x=>x.textContent.trim()===${JSON.stringify(label)});if(!a)return null;const r=a.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`));
    await sleep(300);   // the menu ignores a click right after it opens
    await this.click(p.x, p.y);
  }

  // ---- webviews (their own DevTools targets; the extension's html sits in the inner #active-frame)
  async targets() { return (await getJson(this.port, '/json/list')).filter((t) => t.type === 'iframe' || t.type === 'webview'); }
  async conn(t) {
    const known = this.conns.get(t.id);
    if (known) return known;
    const c = await Cdp.connect(t.webSocketDebuggerUrl);
    this.conns.set(t.id, c);
    return c;
  }
  /** Evaluates `expr` with `w` (the webview window) and `d` (its document) in scope. */
  evalView(view, expr) {
    return this.evalOn(view.cdp, `(()=>{const f=document.getElementById('active-frame');if(!f||!f.contentDocument)return null;const w=f.contentWindow,d=f.contentDocument;return (${expr});})()`);
  }
  /** The webview whose page makes `test` (an expression over w, d) true. */
  view(what, test, ms = 20000) {
    return until(`webview ${what}`, async () => {
      for (const t of await this.targets()) {
        if (!t.url.startsWith('vscode-webview://')) continue;
        try {
          const v = { cdp: await within(2000, this.conn(t)), id: (/[?&]id=([^&]+)/.exec(t.url) || [])[1], url: t.url };
          if (await within(3000, this.evalView(v, test))) return v;
        } catch (e) { this.conns.delete(t.id); /* a page that is loading or gone */ }
      }
      return null;
    }, ms);
  }
  /** Where the webview sits in the window. */
  viewRect(view) {
    return this.eval(`(()=>{const f=[...document.querySelectorAll('iframe.webview')].find(x=>x.src.includes(${JSON.stringify(view.id)})||x.name===${JSON.stringify(view.id)});if(!f)return null;const r=f.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()`);
  }
  /** Real click on an element (expression over w, d) of a webview. */
  async clickIn(view, what, elExpr, opts) {
    const r = await until(what, () => this.evalView(view, `(()=>{const e=${elExpr};if(!e)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return r.width?{x:r.x+Math.min(r.width/2,60),y:r.y+r.height/2}:null})()`));
    const o = await this.viewRect(view);
    if (!o) throw new Error(`webview of ${what} is not on screen`);
    await this.click(o.x + r.x, o.y + r.y, opts);
  }
  /** The live page inside the map webview (its own target on 127.0.0.1). */
  async frame(prefix, ms = 20000) {
    const t = await until(`frame ${prefix}`, async () => (await this.targets()).find((x) => x.url.startsWith(prefix)), ms);
    return { cdp: await this.conn(t), url: t.url };
  }

  /** Closes the window the way a person does, then ends the app (our own pid only). */
  async closeWindow() {
    await this.command('Close Window');
    await until('no window', async () => !(await getJson(this.port, '/json/list')).some((t) => t.type === 'page'), 15000).catch((e) => { if (!/ECONNREFUSED/.test(e.message)) throw e; });
  }
  async close() {
    for (const c of this.conns.values()) c.end();
    if (this.page) this.page.end();
    process.removeListener('exit', this.onExit);
    if (this.proc.exitCode === null && this.proc.signalCode === null) {
      try { process.kill(this.proc.pid, 'SIGTERM'); } catch (e) { /* gone */ }
      await until('the app to end', () => this.proc.exitCode !== null || this.proc.signalCode !== null, 6000).catch(() => undefined);
    }
    killTree(this.proc);
  }
}

/** Process ids listening on a port; [] when free. */
function listeners(port) {
  try {
    return execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map(Number);
  } catch (e) { return []; }
}

module.exports = { VsCode, findVsCode, until, sleep, listeners };
