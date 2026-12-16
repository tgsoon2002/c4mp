'use strict';
// The manual check of Phase 17 (Document/Roadmap/Phase17/K_MANUAL_CHECK.md) run by a program in a REAL VS Code.
// Opt-in: does nothing without C4MP_VSCODE_E2E=1. macOS, VS Code installed, Project/dist built.
//   C4MP_RELEASE_DIR=<dir> bash scripts/make-vsix.sh
//   C4MP_VSCODE_E2E=1 C4MP_VSCODE_E2E_VSIX=<file.vsix> node editors/vscode/e2e/run.js [group ...]
// Env: C4MP_VSCODE_E2E_DIR (work folder, default a new temp folder; kept), C4MP_VSCODE_E2E_PORT (first of 4 ports, default 45810),
//      C4MP_VSCODE_APP (the VS Code app). Groups: see GROUPS at the end; default all, in order.
// It never touches your VS Code: own --user-data-dir, --shared-data-dir and --extensions-dir, own C4MP_USER_DIR, temp copies of a fixture.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync, spawnSync } = require('child_process');
const { VsCode, findVsCode, until, sleep, listeners } = require('./vscode-driver.js');

if (process.env.C4MP_VSCODE_E2E !== '1') {
  console.log('skipped: set C4MP_VSCODE_E2E=1 to run the extension in a real VS Code');
  process.exit(0);
}
const PROJECT = path.resolve(__dirname, '..', '..', '..');
const CLI = path.join(PROJECT, 'dist', 'bin', 'cli.js');
const VSIX = process.env.C4MP_VSCODE_E2E_VSIX;
const CODE = findVsCode();
if (!CODE || !VSIX || !fs.existsSync(VSIX) || !fs.existsSync(CLI)) {
  console.error('needs: VS Code, C4MP_VSCODE_E2E_VSIX=<file.vsix> and a built dist/');
  process.exit(2);
}
const DIR = fs.realpathSync(process.env.C4MP_VSCODE_E2E_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-vscode-e2e-')));
const BASE = Number(process.env.C4MP_VSCODE_E2E_PORT || 45810);
const [DEVTOOLS, KEPT, OTHER, FREE] = [BASE, BASE + 1, BASE + 2, BASE + 3];
const p = (...s) => path.join(DIR, ...s);
const USER = p('c4mp-user');
const SHIM = p('c4mp-shim.js');
const STARTS = p('starts.log');
const starts = () => (fs.existsSync(STARTS) ? fs.readFileSync(STARTS, 'utf8').split('\n').filter(Boolean) : []);
const CALLS = p('calls.log');
const BREAK = p('break-view');
const SLOW = p('slow-version');
const ENV = { ...process.env, C4MP_USER_DIR: USER, C4PM_USER_DIR: USER };
for (const k of Object.keys(ENV)) if (/^(VSCODE_|ELECTRON_|C4MP_VSCODE_)/.test(k)) delete ENV[k];
const q = JSON.stringify;

// ---- results
const results = [];
let vs = null;
async function step(id, name, fn) {
  const t = Date.now();
  let row;
  try {
    row = { id, name, result: 'PASS', detail: String((await fn()) || '') };
  } catch (e) {
    row = { id, name, result: 'FAIL', detail: e.message };
  }
  if (vs) {
    row.shot = p('shots', `${id}.png`);
    await vs.shot(row.shot).catch(() => { row.shot = undefined; });
    if (row.result === 'FAIL') { await vs.escape().catch(() => undefined); }
  }
  results.push(row);
  console.log(`${row.result} ${id} ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)${row.detail ? ': ' + row.detail : ''}`);
}
function ok(cond, text) { if (!cond) throw new Error(text); }
const same = (a, b, what) => ok(q(a) === q(b), `${what}: got ${q(a)}, want ${q(b)}`);

// ---- fixtures
const c4mp = (repo, ...args) => execFileSync('node', [CLI, ...args, '--repo', repo], { cwd: repo, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const setMe = (name) => execFileSync('node', [CLI, 'config', 'set', 'me', name], { cwd: DIR, env: ENV, stdio: 'ignore' });
const git = (repo, ...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** A git repo copied from the sample fixture. plan: a generated plan, two boards and known findings; claim: one function link (claim mode). */
function makeRepo(dir, { plan = true, claim = false } = {}) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  fs.cpSync(path.join(PROJECT, 'test', 'fixtures', 'sample'), dir, { recursive: true, filter: (s) => !/\/(node_modules|dist)(\/|$)/.test(s.slice(PROJECT.length)) });
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.name', 'Nobody Here');
  git(dir, 'config', 'user.email', 'nobody@example.invalid');
  if (plan) {
    c4mp(dir, 'init');
    c4mp(dir, 'plan', 'generate');
    c4mp(dir, 'plan', 'add', 'component', 'Ghost', '--parent', 'api', '--yes');   // no code link
    const api = path.join(dir, '.c4mp/projects/sample-shop/plan/api.c4');   // a warning: done without owner (plan set refuses it)
    fs.writeFileSync(api, fs.readFileSync(api, 'utf8').replace(/(api\/src\/models\/\n\s*metadata \{\n)/, "$1        status 'done'\n"));
    if (claim) c4mp(dir, 'plan', 'link', 'sample_shop.api.models', 'api/src/models/order.ts#makeOrder', '--yes');
    fs.mkdirSync(path.join(dir, 'api/src/extra'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'api/src/extra/orphan.ts'), 'export function orphan() {\n  return 1;\n}\n');   // a critical: unplanned code
    const add = (...a) => c4mp(dir, 'board', 'add', ...a, '--yes');
    add('--board', 'main', '--title', 'Ann works on services', '--kind', 'task', '--status', 'in-progress', '--owner', 'Ann');
    add('--board', 'main', '--title', 'Bob plans the rest', '--kind', 'feature', '--status', 'planned', '--owner', 'Bob');
    add('--board', 'later', '--title', 'Nobody owns this', '--kind', 'bug');
    c4mp(dir, 'board', 'link', 'b1', 'sample_shop.api.services', '--yes');
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'fixture');
  return dir;
}
const boardFile = (repo) => path.join(repo, '.c4mp/projects/sample-shop/board/board.json');
/** Every item of every board: id -> JSON text. */
function boardItems(repo) {
  const out = {};
  for (const b of JSON.parse(c4mp(repo, 'board', 'list', '--json')).boards) for (const i of b.items) out[i.id] = q({ ...i, board: b.id });
  return out;
}
/** Ids whose item differs between two boardItems() maps. */
const changedIds = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((i) => a[i] !== b[i]).sort();

function prepare() {
  for (const d of ['shots', 'logs', 'out']) fs.mkdirSync(p(d), { recursive: true });
  // The shim runs the built CLI in this process. A serve call without --port gets the test port, so the port c4mp keeps for a
  // repo (4170-4269) is never used or asked. It logs every start (STARTS) and every ended call with its time (CALLS), fails `view` while BREAK exists,
  // and answers --version (the first refresh of a window) after 12 s while SLOW exists (the extension gives up after 15 s).
  fs.writeFileSync(SHIM, `'use strict';
const fs = require('fs'), t = Date.now(), a = process.argv.slice(2);
fs.appendFileSync(${q(STARTS)}, a.join(' ') + '\\n');
process.on('exit', (c) => fs.appendFileSync(${q(CALLS)}, JSON.stringify({ a, ms: Date.now() - t, code: c }) + '\\n'));
if (a[0] === '--version' && fs.existsSync(${q(SLOW)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 12000);
if (a[0] === 'view' && fs.existsSync(${q(BREAK)})) { console.error('error: broken on purpose'); process.exit(1); }
if (a[0] === 'serve' && !a.some((x) => ['--port', '--list', '--stop'].includes(x))) process.argv.push('--port', '${KEPT}');
process.argv[1] = ${q(CLI)};
require('module').runMain();
`);
}

function profile(name, extra = {}) {
  const userDir = p('profiles', name);
  fs.mkdirSync(path.join(userDir, 'User'), { recursive: true });
  fs.writeFileSync(path.join(userDir, 'User', 'settings.json'), JSON.stringify({
    'c4mp.path': SHIM,
    'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false, 'extensions.ignoreRecommendations': true,
    'workbench.enableExperiments': false, 'workbench.startupEditor': 'none', 'workbench.secondarySideBar.defaultVisibility': 'hidden', 'chat.disableAIFeatures': true,
    'window.menuStyle': 'custom', 'window.dialogStyle': 'custom', 'files.simpleDialog.enable': true, 'window.restoreWindows': 'none', 'window.newWindowDimensions': 'maximized',
    'security.workspace.trust.enabled': false, 'git.openRepositoryInParentFolders': 'never', 'npm.autoDetect': 'off', 'typescript.disableAutomaticTypeAcquisition': true,
    ...extra,
  }, null, 2));
  // Reload Map has no button and is not in the palette; a key reaches it.
  fs.writeFileSync(path.join(userDir, 'User', 'keybindings.json'), q([{ key: 'f8', command: 'c4mp.reloadMap' }]));
  return userDir;
}
async function open(name, folder, extra) {
  same(listeners(DEVTOOLS), [], `port ${DEVTOOLS} in use`);
  vs = await VsCode.launch({ exe: CODE.exe, userDir: profile(name, extra), extDir: p('ext'), folder, port: DEVTOOLS, env: ENV, logFile: p('logs', `${name}.log`) });
}
async function shut() { if (vs) { const v = vs; vs = null; await v.close(); } }
const codeCli = (...args) => {
  const r = spawnSync(CODE.cli, ['--user-data-dir', p('profiles', 'cli'), '--shared-data-dir', p('profiles', 'cli-shared'), '--extensions-dir', p('ext'), ...args], { env: ENV, encoding: 'utf8' });
  return { code: r.status, text: (r.stdout + r.stderr).trim() };
};
/** The text of the C4MP output channel of the last window of a profile. */
function outputLog(name) {
  const files = fs.readdirSync(p('profiles', name, 'logs'), { recursive: true }).filter((f) => /-C4MP\.log$/.test(f)).sort();
  return files.length ? fs.readFileSync(p('profiles', name, 'logs', files[files.length - 1]), 'utf8') : '';
}

// ---- the extension's views
const VIEWS = {
  you: `d.querySelector('.avatar')`,
  settings: `d.body.textContent.includes('Problems level')`,
  board: `[...d.querySelectorAll('button')].some(b=>b.textContent==='+ New item')`,
  checks: `d.body.textContent.includes('Plan vs code:')`,
  file: `d.querySelector('[data-c4mp=planForFile]')||d.body.textContent.includes('Open a file of this project')`,
  arch: `d.querySelector('[data-c4mp=arch]')`,
};
const view = (n, ms) => vs.view(n, `!!(${VIEWS[n]})`, ms);
const text = (v) => vs.evalView(v, `[...d.body.childNodes].filter(x=>x.nodeName!=='SCRIPT').map(x=>x.textContent).join(' | ')`);
const btn = (label) => `[...d.querySelectorAll('button')].find(b=>b.textContent===${q(label)})`;
const rowWith = (kind, label) => `[...d.querySelectorAll('[data-c4mp=${kind}]')].find(r=>r.textContent.includes(${q(label)}))`;
async function showSide() {
  if (await vs.eval(`!!document.querySelector('.pane-header[aria-label^="Settings and tools"]')`)) return;
  await vs.clickOn('the C4MP icon', `document.querySelector('.activitybar .action-label[aria-label^="C4MP"]')`);
  await until('the C4MP side bar', () => vs.eval(`!!document.querySelector('.pane-header[aria-label^="Settings and tools"]')`));
}
/** Opens one collapsed section and closes the named others (the side bar is short). */
async function section(title, openIt = true) {
  const h = `[...document.querySelectorAll('.pane-header')].find(x=>(x.getAttribute('aria-label')||'').startsWith(${q(title)}))`;
  if ((await vs.eval(`${h}.getAttribute('aria-expanded')`)) !== String(openIt)) { await vs.clickOn(`section ${title}`, h); await sleep(500); }
}
const MAP = `d.getElementById('c4mp-banner')`;
const mapView = (ms = 60000) => vs.view('map', `!!${MAP}`, ms);
const banner = async (v) => vs.evalView(v, `${MAP}.firstChild.textContent`);
/** Window coordinates of a map box, by title. `host` evaluates in the page that holds the map; `off` is where that page starts. */
const boxExpr = (title) => `(()=>{let hit=null;(function walk(n){if(hit||!n)return;if((n.name||n.title||n.label)===${q(title)}){hit=n;return;}(n.children||[]).forEach(walk);})(W.C4PM_DATA.root);
  if(!hit)return null;W.C4PM_MAP.flyTo(hit.id);return {id:hit.id,file:hit.file||null};})()`;
const rectExpr = (id) => `(()=>{const n=W.C4PM_MAP.nodeById(${q(id)});const R=W.C4PM_CAM.scr(n);const c=W.document.querySelector('canvas').getBoundingClientRect();return {x:c.x+R.x,y:c.y+R.y,w:R.w,h:R.h,hit:(W.C4PM_CAM.hitTest(R.x+R.w/2,R.y+R.h/2)||{}).id}})()`;
async function mapBox(ev, off, title) {
  const n = await ev(boxExpr(title));
  ok(n, `no box '${title}' on the map`);
  await sleep(1800);   // the fly
  const r = await ev(rectExpr(n.id));
  return { ...n, x: off.x + r.x + r.w / 2, y: off.y + r.y + r.h / 2, iconX: off.x + r.x + r.w, top: off.y + r.y, r };
}
const staticEval = (v) => (e) => vs.evalView(v, e.replace(/\bW\./g, 'w.'));
const liveEval = (f) => (e) => vs.evalOn(f.cdp, e.replace(/\bW\./g, 'window.'));
const inCode = (what, file, ln) => until(`${what}: ${file} at line ${ln}`, async () => (await vs.columns()).some((c) => c.startsWith(path.basename(file))) && (await vs.cursor()).startsWith(`Ln ${ln},`), 10000);

/** Waits for the read-only plan text; throws at once when c4mp says the file has no owner. */
const planTab = () => until('the plan tab', async () => {
  if ((await vs.toasts()).some((x) => /no component owns|c4mp failed/.test(x.text))) return 'refused';
  return vs.eval(`/is owned by/.test([...document.querySelectorAll('.editor-group-container.active .view-line')].map(l=>l.textContent.replace(/\\u00a0/g,' ')).join(' '))`);
}, 10000).then(async (r) => {
  if (r === 'refused') { const t = await vs.toasts(); await vs.clearToasts(); throw new Error(`said: ${t[0].text}`); }
});

const planCalls = (file) => fs.readFileSync(CALLS, 'utf8').split('\n').filter((l) => l.startsWith(`{"a":["plan","show",${q(file)}`)).length;
/** Clicks "Show plan for this file" until c4mp was asked: a section that just opened still moves, so a click can miss. */
async function showPlan(file) {
  const before = planCalls(file);
  for (let i = 0; i < 3; i++) {
    const f = await vs.view(`This file: ${file}`, `d.body.textContent.includes(${q(file)})&&!!${btn('Show plan for this file')}`);
    await vs.clickIn(f, 'Show plan', btn('Show plan for this file'));
    if (await until('plan show', () => planCalls(file) > before, 4000).catch(() => false)) return;
  }
  throw new Error('c4mp plan show was never called');
}

// ---- terminal serves started by this script
const started = [];
function terminalServe(repo, ...extra) {
  const child = spawn('node', [CLI, 'serve', '--repo', repo, '--no-open', '--port', String(KEPT), ...extra], { cwd: repo, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  started.push(child);
  return until('the terminal serve', () => listeners(KEPT).includes(child.pid), 60000).then(() => child);
}
async function endServe(child) {
  if (child.exitCode === null) child.kill('SIGINT');
  await until('the terminal serve to end', () => child.exitCode !== null || child.signalCode !== null, 8000);
}

// =============================================================== groups
async function install() {
  await step('01-install', 'code --install-extension', () => {
    const r = codeCli('--install-extension', VSIX);
    ok(r.code === 0, r.text);
    const l = codeCli('--list-extensions', '--show-versions').text;
    ok(/tgsoon2002\.c4mp@/.test(l), l);
    return l.split('\n').find((x) => x.includes('c4mp'));
  });
}

async function first() {
  const bare = makeRepo(p('work', 'bare', 'sample-shop'), { plan: false });
  const main = makeRepo(p('work', 'picked', 'sample-shop'));
  await open('first', bare);
  await step('01-icon', 'the C4MP icon is in the activity bar', async () => { await showSide(); return 'icon found and clicked'; });
  await step('02-no-plan', 'a folder with no .c4mp', async () => {
    const s = await text(await view('settings'));
    ok(s.includes('Pick .c4mp folder...') && s.includes('Create plan here (c4mp init)'), s);
    const b = await vs.view('board without a plan', `d.body.textContent.includes('No board yet')`);
    await section('Plan checks');
    const c = await vs.view('checks without a plan', `d.body.textContent.includes('No project yet')`);
    const said = `${(await text(b)).trim()} / ${(await text(c)).trim()}`;
    await section('Plan checks', false);   // a closed section does not answer any more
    return said;
  });
  await step('03-palette', 'exactly ten C4MP commands', async () => {
    const want = ['Init Plan Here', 'Start Live Serve', 'Stop Live Serve', 'Copy Serve Link', 'Open Map', 'Export Map...', 'Check Project', 'Set Project Folder...', 'Report a Problem...', 'Show Version'].map((t) => 'C4MP: ' + t).sort();
    // the list draws only the rows on screen, so ask for each declared title; VS Code itself adds one "Focus on ... View" per view
    const declared = JSON.parse(fs.readFileSync(path.join(PROJECT, 'editors/vscode/package.json'), 'utf8')).contributes.commands.map((c) => c.title);
    const got = [];
    for (const t of declared) if ((await vs.palette(t)).includes(t)) got.push(t);
    got.sort();
    await vs.escape();
    same(got, want, 'palette');
    return `${got.length} commands`;
  });
  await step('03-version', 'Show Version', async () => {
    await vs.command('C4MP: Show Version');
    const t = (await vs.waitToast('version', /^c4mp \d/)).text;
    await vs.clearToasts();
    return t;
  });
  await step('04-pick-folder', 'Set Project Folder: pick the .c4mp folder itself', async () => {
    await vs.command('C4MP: Set Project Folder...');
    await vs.pick('Browse...');
    await vs.waitQuick('the folder dialog', (x) => x.value.startsWith('/'));
    await vs.type(path.join(main, '.c4mp'));
    await sleep(800);
    await vs.key('Enter');
    await sleep(800);
    if (await vs.quick()) await vs.key('Enter');
    await vs.view('settings with the picked folder', `d.body.textContent.includes(${q(main)})`);
    return fs.readFileSync(path.join(bare, '.vscode/settings.json'), 'utf8').replace(/\s+/g, ' ');
  });
  await step('03-init', 'Init Plan Here creates .c4mp', async () => {
    await vs.escape();
    fs.rmSync(path.join(bare, '.vscode'), { recursive: true, force: true });   // forget the picked folder
    await vs.view('settings without a plan', `d.body.textContent.includes('Create plan here')`);
    await vs.command('C4MP: Init Plan Here');
    const d = await until('the question', () => vs.dialog());
    ok(d.text.includes(bare), d.text);
    ok(!fs.existsSync(path.join(bare, '.c4mp')), '.c4mp made before the answer');
    await vs.dialogButton('Create');
    await vs.waitToast('created', /^Created \.c4mp in/);
    ok(fs.existsSync(path.join(bare, '.c4mp', 'config.json')), 'no .c4mp/config.json');
    await vs.view('settings with the project', `d.body.textContent.includes('Live serve')`);
    return git(bare, 'status', '--short').trim().replace(/\n/g, ', ');
  });
  await shut();
}

async function nofolder() {
  await open('nofolder', null);
  await step('02-no-folder', 'a window with no folder: Set Project Folder and Init Plan Here say why not', async () => {
    await showSide();
    const said = [];
    for (const title of ['C4MP: Set Project Folder...', 'C4MP: Init Plan Here']) {
      await vs.command(title);
      const t = (await vs.waitToast(title, /./)).text;
      const d = await vs.dialog();
      ok(!d && !(await vs.quick()), `it asks, or shows a raw error: ${d && d.text}`);
      ok(/^Open a folder first/.test(t), t);
      said.push(t);
      await vs.clearToasts();
    }
    return said[0];
  });
  await step('10-no-folder', 'a window with no folder: a Problems level button says why not', async () => {
    await vs.clickIn(await view('settings'), 'Info', btn('Info'));
    const t = (await vs.waitToast('the level message', /./)).text;
    ok(/^Open a folder first/.test(t), t);
    await vs.clearToasts();
    return t;
  });
  await shut();
}

async function early() {
  const main = makeRepo(p('work', 'early', 'sample-shop'));
  fs.mkdirSync(USER, { recursive: true });
  setMe('Ann');
  fs.writeFileSync(SLOW, '');
  try {
    await open('early', main);
    await step('01-early', 'a command run before the first refresh has ended waits for it', async () => {
      await vs.command('C4MP: Check Project');
      const t = Date.now();
      const said = (await vs.waitToast('any answer', /./, 60000)).text;
      ok(/findings? at/.test(said), `it says "${said}"`);
      ok(Date.now() - t > 1000, 'the first refresh had ended already: the step proves nothing');
      return `answer ${((Date.now() - t) / 1000).toFixed(1)} s after the command: ${said}`;
    });
  } finally { fs.rmSync(SLOW, { force: true }); }
  await shut();
}

/** The activation event VS Code started the extension with, from the extension host log of a profile; '' when not started. */
function startedBy(name) {
  const logs = p('profiles', name, 'logs');
  const text = fs.readdirSync(logs, { recursive: true }).filter((f) => /exthost\.log$/.test(f)).sort().map((f) => fs.readFileSync(path.join(logs, f), 'utf8')).join('\n');
  return (/_doActivateExtension tgsoon2002\.c4mp,.*activationEvent: '([^']*)'/.exec(text) || ['', ''])[1];
}
/** The Shop fixture holds .c4pm/projects/ and no config.json. */
async function noconfig() {
  const shop = p('work', 'noconfig', 'sim-demo-shop');
  fs.rmSync(shop, { recursive: true, force: true });
  fs.cpSync(path.join(PROJECT, 'test', 'fixtures', 'sim-demo-shop'), shop, { recursive: true });
  ok(!fs.existsSync(path.join(shop, '.c4pm', 'config.json')), 'the fixture has a config.json: the step proves nothing');
  git(shop, 'init', '-q');
  await open('noconfig', shop);
  await step('01-no-config', 'a plan folder without config.json starts the extension by itself', async () => {
    await until('the C4MP status bar item, with nothing clicked', async () => /serve off/.test(await vs.statusItem()), 15000);
    const why = startedBy('noconfig');
    ok(why.startsWith('workspaceContains:'), `started by '${why}'`);   // 'onView:...' = only because its side view was shown
    return `${await vs.statusItem()}; started by ${why}`;
  });
  await shut();
}

/** c4mp.autoStart (b1286): off runs no c4mp program at all (the shim logs every start). */
async function autostart() {
  const main = makeRepo(p('work', 'autostart', 'sample-shop'), { claim: true });
  fs.rmSync(USER, { recursive: true, force: true });   // no name yet: "Who are you?" would be asked
  const userSettings = () => JSON.parse(fs.readFileSync(p('profiles', 'autostart', 'User', 'settings.json'), 'utf8'))['c4mp.autoStart'];
  const offLine = `d.body.textContent.includes('C4MP is off in this window.')`;
  const box = `d.querySelector('input[data-c4mp=autoStart]')`;
  const off = () => until('C4MP: off', async () => /C4MP: off/.test(await vs.statusItem()), 15000);
  const on = () => until('serve off', async () => /serve off/.test(await vs.statusItem()), 30000);
  const answerWho = async () => {
    await vs.waitQuick('Who are you?', (y) => y.title === 'Who are you?', 30000);
    await vs.type('Ann');
    await sleep(300);
    await vs.key('Enter');
    await until('config get me', () => /"Ann"/.test(c4mp(main, 'config', 'get', 'me', '--json')));
  };
  let from = starts().length;
  const since = () => starts().slice(from);
  await open('autostart', main, { 'c4mp.autoStart': false });
  await step('26-off', 'auto start off: no c4mp program runs, also with the side bar and a code file open', async () => {
    await off();
    ok(startedBy('autostart').startsWith('workspaceContains:'), startedBy('autostart'));
    await showSide();
    await vs.view('the board section', `${offLine}&&!${box}`);
    const s = await vs.view('Settings and tools', `${offLine}&&!!${box}`);
    ok(!(await vs.evalView(s, `${box}.checked`)), 'the checkbox is on');
    await vs.openFile('orderService.ts');
    await sleep(6000);
    same(since(), [], 'c4mp calls');
    ok((await vs.quick()) === null, 'a question is open');
    same(await vs.eval(`[...document.querySelectorAll('.codelens-decoration')].filter(x=>x.textContent.includes('C4MP')).length`), 0, 'code lines');
    return `${await vs.statusItem()}; c4mp calls: ${since().length}`;
  });
  await step('26-start', 'the Start button starts this window only; the setting stays off', async () => {
    const b = await vs.view('the board section', `${offLine}&&!${box}`);
    await vs.clickIn(b, 'Start', btn('Start'));
    await answerWho();
    await on();
    await view('board');
    await until('the language server', () => since().some((l) => l.startsWith('lsp ')));
    same(userSettings(), false, 'setting');
    return `${await vs.statusItem()}; calls: ${[...new Set(since().map((l) => l.split(' ')[0]))].join(', ')}`;
  });
  await step('26-switch', 'Start by itself: on, then off; off ends the language server at once and nothing runs any more', async () => {
    const s = await vs.view('Settings and tools', `!!${box}&&!${box}.checked`);
    await vs.clickIn(s, 'Start by itself', box);
    await until('the setting on', () => userSettings() === true);
    await sleep(1500);
    const ended = () => fs.readFileSync(CALLS, 'utf8').split('\n').filter((l) => l.includes('"lsp"')).length;
    const before = ended();
    await vs.clickIn(await vs.view('the checked box', `!!${box}&&${box}.checked`), 'Start by itself', box);
    const t = Date.now();
    await off();
    await until('the end of the language server', () => ended() > before, 10000);
    const took = Date.now() - t;
    same(userSettings(), false, 'setting');
    await sleep(1000);
    from = starts().length;
    fs.utimesSync(boardFile(main), new Date(), new Date());
    await sleep(4000);
    same(since(), [], 'c4mp calls after the switch');
    return `language server ended ${(took / 1000).toFixed(1)} s after the click; ${await vs.statusItem()}`;
  });
  await step('26-command', 'a C4MP command while off starts the engine, then does its work', async () => {
    await vs.clearToasts();
    await vs.command('C4MP: Check Project');
    const t = Date.now();
    const said = (await vs.waitToast('the answer', /findings? at/, 30000)).text;
    const took = Date.now() - t;
    ok(took < 15000, `it took ${took} ms: the command waited for the time limit`);
    await on();
    same(userSettings(), false, 'setting');
    return `${(took / 1000).toFixed(1)} s: ${said}`;
  });
  await step('26-status', 'on at once by the setting; off; a click on the status bar item starts it', async () => {
    const write = (v) => { const f = p('profiles', 'autostart', 'User', 'settings.json'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), 'c4mp.autoStart': v }, null, 2)); };
    write(true);
    await sleep(1500);
    write(false);
    await off();
    write(true);
    await on();
    write(false);
    await off();
    await vs.clickOn('the status bar item', `[...document.querySelectorAll('.statusbar-item a')].find(a=>a.textContent.includes('C4MP: off'))`);
    await on();
    return vs.statusItem();
  });
  await shut();
}

let repo = null;
async function side() {
  repo = makeRepo(p('work', 'side', 'sample-shop'), { claim: true });
  fs.rmSync(USER, { recursive: true, force: true });
  await open('side', repo);
  await step('01-activate', 'a folder with a plan starts the extension by itself (status bar, Problems, CodeLens)', async () => {
    await until('the C4MP status bar item, with nothing clicked', async () => /serve off/.test(await vs.statusItem()), 15000);
    return vs.statusItem();
  });
  await showSide();
  await step('05-who', '"Who are you?" asks once, typed name is saved', async () => {
    const x = await vs.waitQuick('Who are you?', (y) => y.title === 'Who are you?', 30000);
    ok(x.rows.includes('Ann') && x.rows.includes('Bob'), q(x.rows));
    await sleep(2500);
    ok((await vs.quick()) !== null, 'the picker closed by itself (focus moved), and it asks only once per window');
    await vs.type('Ann');
    await sleep(300);
    await vs.key('Enter');
    const me = await until('config get me', () => { const j = JSON.parse(c4mp(repo, 'config', 'get', 'me', '--json').replace(/^[^{]*/, '')); return j.me === 'Ann' ? j : null; });
    return `rows ${q(x.rows)}; config get me: ${q(me)}`;
  });
  if (!fs.existsSync(path.join(USER, 'me.json'))) {   // the picker was lost: go on as Ann
    setMe('Ann');
    fs.utimesSync(boardFile(repo), new Date(), new Date());
  }
  await step('04-board', 'strip, My board (mine), All', async () => {
    const you = await vs.view('You: Ann', `d.body.textContent.includes('You: Ann')`);
    const b = await view('board');
    const mine = await text(b);
    ok(mine.includes('Ann works on services') && !mine.includes('Bob plans'), mine);
    await vs.clickIn(b, 'All', btn('All'));
    await vs.view('board with all', `d.body.textContent.includes('Bob plans the rest')&&d.body.textContent.includes('Nobody owns this')`);
    return (await text(you)).trim();
  });
  await step('06-new-item', '+ New item writes only the new item', async () => {
    const before = boardItems(repo);
    const b = await view('board');
    await vs.clickIn(b, '+ New item', btn('+ New item'));
    await vs.waitQuick('title', (x) => x.title === 'New item');
    await vs.type('Made in VS Code "quoted" #1');
    await vs.key('Enter');
    const kinds = (await vs.waitQuick('kind', (x) => x.title === 'New item: kind')).rows;
    same(kinds, ['Task', 'Bug', 'Feature', 'Issue'], 'kinds');
    await vs.pick('Bug');
    await vs.waitQuick('status', (x) => x.title === 'New item: status');
    await vs.pick('In progress');
    await vs.waitQuick('board', (x) => x.title === 'New item: board');
    await vs.pick('main');
    await vs.view('the new row', `d.body.textContent.includes('Made in VS Code')`);
    const after = boardItems(repo);
    const ch = changedIds(before, after);
    same(ch.length, 1, 'changed items');
    const it = JSON.parse(after[ch[0]]);
    same([it.title, it.kind, it.status, it.owner, it.board], ['Made in VS Code "quoted" #1', 'bug', 'in-progress', 'Ann', 'main'], 'item');
    const d = git(repo, 'diff', '--numstat').trim();
    return `new ${ch[0]}; git diff --numstat: ${d}`;
  });
  await step('06-cancel', 'Esc in New item writes nothing', async () => {
    const before = fs.readFileSync(boardFile(repo), 'utf8');
    await vs.clickIn(await view('board'), '+ New item', btn('+ New item'));
    await vs.waitQuick('title', (x) => x.title === 'New item');
    await vs.type('never');
    await vs.key('Enter');
    await vs.waitQuick('kind', (x) => x.title === 'New item: kind');
    await vs.escape();
    await sleep(800);
    ok(fs.readFileSync(boardFile(repo), 'utf8') === before, 'board.json changed');
    ok(!(await vs.quick()), 'a pick list is still open');
  });
  await step('07-move', 'right-click: only that item changes', async () => {
    const said = [];
    for (const [label, want] of [['In progress', 'in-progress'], ['Planned', 'planned'], ['Done', 'done']]) {
      const before = boardItems(repo);
      await vs.clickIn(await view('board'), 'row b2', rowWith('item', 'Bob plans'), { button: 'right' });
      const rows = await until('the menu', async () => { const m = await vs.menuRows(); return m.length ? m : null; });
      same(rows, ['Planned', 'In progress', 'Done'], 'menu');
      await vs.menuPick(label);
      await until(`b2 ${want}`, () => JSON.parse(boardItems(repo).b2).status === want);
      const after = boardItems(repo);
      same(changedIds(before, after), ['b2'], 'changed items');
      const [x, y] = [JSON.parse(before.b2), JSON.parse(after.b2)];
      said.push(`${want}: fields ${Object.keys({ ...x, ...y }).filter((k) => q(x[k]) !== q(y[k])).join('+')}`);
      await sleep(900);
    }
    await vs.view('the board without b2', `${VIEWS.board}&&!d.body.textContent.includes('Bob plans')`);
    return said.join('; ');
  });
  await step('07-open', 'click a row: a read-only tab', async () => {
    await vs.clickIn(await view('board'), 'row b1', rowWith('item', 'Ann works'));
    const tab = await until('the item tab', async () => { const t = await vs.activeTab(); return /b1/.test(t) ? t : null; });
    const body = await until('its text', () => vs.eval(`(()=>{const t=[...document.querySelectorAll('.editor-group-container.active .view-line')].map(l=>l.textContent.replace(/\\u00a0/g,' ')).join('\\n');return t.includes('Ann works')?t:null})()`));
    await vs.eval(`document.querySelector('.editor-group-container.active .view-lines').scrollTop`);
    await vs.clickOn('the editor', `document.querySelector('.editor-group-container.active .view-line')`);
    await vs.page.send('Input.insertText', { text: 'zzz' });
    await sleep(400);
    const after = await vs.eval(`document.querySelector('.editor-group-container.active .view-lines').textContent`);
    ok(!after.includes('zzz'), 'the tab can be edited');
    return `${tab}: ${body.split('\n')[0]}`;
  });
  await step('10-levels', 'Problems panel and the level buttons', async () => {
    await vs.command('Problems: Focus on Problems View');
    const rows = () => vs.eval(`[...document.querySelectorAll('.markers-panel .monaco-list-row')].map(r=>r.textContent.trim())`);
    const has = (re, want) => until(`${re} ${want ? 'shown' : 'hidden'}`, async () => (await rows()).some((r) => re.test(r)) === want, 30000);
    await has(/no component claims api\/src\/extra/, true);
    await has(/done but has no owner/, true);
    const s = await view('settings');
    await vs.clickIn(s, 'Critical', btn('Critical'));
    await has(/done but has no owner/, false);
    const crit = (await rows()).length;
    await vs.clickIn(await view('settings'), 'Info', btn('Info'));
    await has(/done but has no owner/, true);
    const info = (await rows()).length;
    await vs.clickIn(await view('settings'), 'Warning', btn('Warning'));
    await sleep(800);
    return `rows: critical ${crit}, warning ${(await rows()).length}, info ${info}; workspace setting ${fs.readFileSync(path.join(repo, '.vscode/settings.json'), 'utf8').replace(/\s+/g, ' ')}`;
  });
  await step('11-check', 'Check Project, save a .c4 file, status bar click', async () => {
    await vs.command('C4MP: Check Project');
    const t = (await vs.waitToast('check', /findings? at warning and up/, 60000)).text;
    await vs.clearToasts();
    const bar = await vs.statusItem();
    ok(/2$/.test(bar), bar);
    // fix the warning on disk through the editor: type an owner, save
    const f = path.join(repo, '.c4mp/projects/sample-shop/plan/api.c4');
    await vs.openFile('api.c4');
    await vs.typeAfter("status 'done'", "\nowner 'Ann'");
    ok(/owner 'Ann'/.test(fs.readFileSync(f, 'utf8')), 'the file was not saved');
    await until('one problem in the status bar', async () => /1$/.test(await vs.statusItem()), 30000);
    await vs.clickOn('the status bar item', `[...document.querySelectorAll('.statusbar-item')].find(x=>/tgsoon2002\\.c4mp/.test(x.id))`);
    const c = await view('checks');
    const ct = await text(c);
    return `${t}; bar '${bar}' -> '${await vs.statusItem()}'; Plan checks: ${ct.slice(0, 60)}`;
  });
  await step('08-finding', 'click a finding: jumps to the line', async () => {
    const c = await view('checks');
    await vs.clickIn(c, 'a finding', rowWith('problem', 'no component claims'));
    await until('orphan.ts with the function selected', async () => (await vs.columns()).some((x) => x.startsWith('orphan.ts')) && /selected/.test(await vs.cursor()));
    return `${await vs.activeTab()} ${await vs.cursor()}`;
  });
  await step('08-unowned-row', 'This file says "No c-item owns this file" for an unowned file', async () => {
    await section('My board', false);
    await section('Plan checks', false);
    await section('This file');
    const said = await text(await vs.view('This file: orphan', `d.body.textContent.includes('orphan.ts')`));
    ok(said.includes('No c-item owns this file'), said);
  });
  await step('08-unowned', 'Show plan for an unowned file says so', async () => {
    await showPlan('api/src/extra/orphan.ts');
    const t = (await vs.waitToast('any answer', /./)).text;
    await vs.clearToasts();
    ok(/no component owns/.test(t), `it only says "${t}"`);
    return t;
  });
  await step('08-owned', 'This file, plan for an owned file', async () => {
    await vs.openFile('orderService.ts');
    const f = await vs.view('This file: orderService', `d.body.textContent.includes('orderService.ts')&&d.body.textContent.includes('owner')`);
    const said = await text(f);
    await vs.clickIn(f, 'OrderService.find', rowWith('openAt', 'OrderService.find'));
    await inCode('function row', 'orderService.ts', 14);
    await showPlan('api/src/services/orderService.ts');
    await planTab();
    return said.slice(0, 120);
  });
  await step('08-plan-tab', 'the plan tab is named "Plan: ..." and is plain text', async () => {
    const tab = await vs.activeTab();
    await sleep(4000);   // the TypeScript server needs a moment
    const marks = await vs.eval(`document.querySelectorAll('.editor-group-container.active .squiggly-error').length`);
    const lang = await vs.eval(`(document.querySelector('[id="status.editor.mode"]')||{}).textContent||''`);
    ok(/Plan: orderService\.ts/.test(tab) && lang === 'Plain Text' && marks === 0, `tab '${tab}', language '${lang}', ${marks} red underlines on the plan text`);
  });
  await vs.command('View: Close All Editors');   // else Quick Open may pick the plan tab, which has the file's name
  await step('13-lens', 'CodeLens above functions, click opens the item', async () => {
    await vs.openFile('orderService.ts');
    const lenses = () => vs.eval(`[...document.querySelectorAll('.editor-group-container.active .codelens-decoration')].map(x=>x.textContent.trim())`);
    const l = await until('lenses', async () => { const x = (await lenses()).filter((y) => y.startsWith('C4MP:')); return x.length ? x : null; }, 30000);
    ok(l.some((x) => /^C4MP: Services · b1 · 1 caller/.test(x)), q(l));
    await vs.clickOn('the lens', `[...document.querySelectorAll('.editor-group-container.active .codelens-decoration a')].find(a=>a.textContent.includes('b1'))`);
    await until('the item tab', async () => /b1/.test(await vs.activeTab()));
    const sf = path.join(repo, '.vscode/settings.json');
    const old = fs.readFileSync(sf, 'utf8');
    fs.writeFileSync(sf, q({ ...JSON.parse(old), 'c4mp.codeLens.enabled': false }));
    await vs.openFile('orderService.ts');
    await until('no lenses', async () => (await lenses()).filter((x) => x.startsWith('C4MP')).length === 0);
    fs.writeFileSync(sf, old);
    return q(l);
  });
  const archServices = async () => {
    await section('Architecture');
    const a = await view('arch');
    if (!(await vs.evalView(a, `!!${rowWith('arch', 'Services')}`))) await vs.clickIn(a, 'open Api', `${rowWith('arch', 'Api')}.querySelector('.twisty')`);
    return vs.view('arch with Services', `!!${rowWith('arch', 'Services')}`);
  };
  await step('09-reveal', 'Architecture: a row click selects the box on the static map', async () => {
    await section('This file', false);
    await vs.command('C4MP: Open Map');
    const m = await mapView();
    const a = await archServices();
    let sel = null;
    let clicks = 0;
    while (!sel && clicks < 3) {
      clicks++;
      await sleep(700);
      await vs.clickIn(a, 'Services', `${rowWith('arch', 'Services')}.querySelector('.grow')`);
      sel = await until('the box selected on the map', () => vs.evalView(m, `w.C4PM_MAP.selectedId()`), 4000).catch(() => null);
    }
    ok(sel, `no box is selected after ${clicks} clicks; status bar: ${await vs.eval(`document.querySelector('.part.statusbar').textContent`)}; map host ${await vs.evalView(m, `w.C4PM_HOST.kind`)}; ids ${await vs.evalView(m, `JSON.stringify([!!w.C4PM_MAP.nodeById('sample_shop.api.services'),w.C4PM_MAP.here()])`)}`);
    return q(sel);
  });
  await step('09-alt-click', 'Architecture: Alt+click opens the code, or says there is no link', async () => {
    const a = await archServices();
    await vs.clickIn(a, 'Ghost', `${rowWith('arch', 'Ghost')}.querySelector('.grow')`, { alt: true });
    const none = (await vs.waitToast('no link', /no code link/)).text;
    await vs.clearToasts();
    await vs.clickIn(a, 'Root files', `${rowWith('arch', 'Root files')}.querySelector('.grow')`, { alt: true });
    await until('server.ts', async () => (await vs.columns()).some((c) => c.startsWith('server.ts')));
    return `Ghost: ${none}; Root files: server.ts`;
  });
  await step('09-reveal-live', 'Architecture: a row click selects the box on the live map', async () => {
    await vs.command('C4MP: Open Map');   // the opened file may have covered it: a hidden map does not draw
    await vs.command('C4MP: Start Live Serve');
    const f = await vs.frame(`http://127.0.0.1:${KEPT}/`, 60000);
    await until('the live map drawn', () => vs.evalOn(f.cdp, `!!(window.C4PM_STATE&&C4PM_STATE.map&&C4PM_STATE.map.cw)`), 60000);
    await vs.clickIn(await archServices(), 'Services', `${rowWith('arch', 'Services')}.querySelector('.grow')`);
    const sel = await until('the box selected on the live map', () => vs.evalOn(f.cdp, 'C4PM_MAP.selectedId()'), 8000);
    await vs.command('C4MP: Stop Live Serve');
    await until('the port free', () => listeners(KEPT).length === 0);
    return q(sel);
  });
  await shut();
}

async function map() {
  repo = makeRepo(p('work', 'map', 'sample-shop'), { claim: true });
  fs.mkdirSync(USER, { recursive: true });
  setMe('Ann');
  await open('map', repo);
  const settings = path.join(USER, 'settings.json');
  const settingsBefore = fs.existsSync(settings) ? fs.readFileSync(settings, 'utf8') : null;
  let m = null;
  await step('14-static', 'Open Map with no serve: banner and map', async () => {
    await showSide();
    await vs.command('C4MP: Open Map');
    m = await mapView();
    same(await banner(m), 'Serve is stopped. Showing the last snapshot.', 'banner');
    await until('the map drawn', () => vs.evalView(m, `!!(w.C4PM_STATE&&w.C4PM_STATE.map&&w.C4PM_STATE.map.cw)`));
    return vs.evalView(m, `'host '+w.C4PM_HOST.kind`);
  });
  await step('14-top-bar', 'the static banner leaves the top bar of the map free', async () => {
    const look = () => vs.evalView(m, `(()=>{const b=${MAP}.getBoundingClientRect();const under=[...d.querySelectorAll('button,input')].filter(e=>e.offsetParent&&!e.closest('#c4mp-banner')).filter(e=>{const x=e.getBoundingClientRect();return x.width&&x.top<b.bottom&&x.bottom>b.top;}).map(e=>e.textContent.trim()||e.placeholder||e.title);
      const r=d.getElementById('root').getBoundingClientRect();return {h:b.height,under,gap:r.top-b.bottom,over:r.bottom-w.innerHeight}})()`);
    const free = (r) => ok(r.under.length === 0 && Math.abs(r.gap) < 1 && Math.abs(r.over) < 1, `the ${r.h} px banner covers ${q(r.under)}; ${q(r)}`);
    const one = await look();
    free(one);
    await vs.evalView(m, `(${MAP}.style.width='120px',1)`);   // a narrow tab: the text wraps
    try {
      const wrapped = await look();
      ok(wrapped.h > one.h * 1.8, `the banner did not wrap: ${q(wrapped)}`);
      free(wrapped);
      return `banner ${one.h} px, wrapped ${wrapped.h} px: nothing under it, the page ends at the window edge`;
    } finally { await vs.evalView(m, `(${MAP}.style.width='',1)`); }
  });
  const boxTests = async (ev, off) => {
    const done = [];
    let b = await mapBox(ev, off, 'start');
    ok(b.file && b.r.hit === b.id, `box 'start' not on screen: ${q(b)}`);
    await vs.click(b.x, b.y, { alt: true });
    await inCode('Alt+click', 'server.ts', 5);
    const cols = await vs.columns();
    ok(cols.length === 2 && cols[0].startsWith('C4MP Map') && cols[1].startsWith('server.ts'), q(cols));
    done.push(`Alt+click: ${q(cols)} ${await vs.cursor()}`);
    return done;
  };
  await step('15-open', 'Alt+click a box opens the file beside, at the line', async () => {
    const off = await vs.viewRect(m);
    return (await boxTests(staticEval(m), off)).join('; ');
  });
  await step('15-icon', 'the open icon does the same', async () => {
    const ev = staticEval(m);
    await vs.openFile('App.tsx');
    const off = await vs.viewRect(m);
    const b = await mapBox(ev, off, 'start');
    const c = await ev(`(()=>{const n=W.C4PM_MAP.nodeById(${q(b.id)}),R=W.C4PM_CAM.scr(n),B=W.C4PM_RENDER.beans;for(let y=R.y;y<R.y+R.h;y+=3)for(let x=R.x+R.w;x>R.x;x-=3)if(B.openIconHit(n,R,{x:x-4,y:y+4}))return {x:x-7,y:y+7};return null})()`);
    ok(c, 'no open icon on the box');
    const cv = await ev(`(()=>{const r=W.document.querySelector('canvas').getBoundingClientRect();return {x:r.x,y:r.y}})()`);
    await vs.click(off.x + cv.x + c.x, off.y + cv.y + c.y);
    await inCode('open icon', 'server.ts', 5);
    return vs.cursor();
  });
  await step('15-panel', 'the plan panel link does the same', async () => {
    const ev = staticEval(m);
    await vs.openFile('App.tsx');
    const b = await mapBox(ev, await vs.viewRect(m), 'start');
    await ev(`(()=>{W.C4PM_MAP.select(${q(b.id)});return 1})()`);
    const a = `[...d.querySelectorAll('a')].find(a=>a.textContent==='Open in VS Code')`;
    // Checked before every click: VS Code follows every <a href> of a webview by itself, also after preventDefault, and a vscode://
    // address leaves the test window (a system question, perhaps your own VS Code).
    const href = await until('the panel link', () => vs.evalView(m, `(()=>{const a=${a};return a?(a.getAttribute('href')||'none'):null})()`));
    ok(href === 'none', `not clicked: the link holds the address ${href}`);
    await vs.clickIn(m, 'Open in VS Code', a);
    await inCode('panel link', 'server.ts', 5);
    const said = [`click: ${await vs.cursor()}`];
    for (const key of ['Enter', ' ']) {
      await vs.openFile('App.tsx');
      await vs.clickIn(m, 'the line above the link', `${a}.previousElementSibling`);   // a person's click gives the webview the focus
      await vs.evalView(m, `(${a}.focus(),1)`);
      ok(await vs.evalView(m, `d.activeElement===${a}&&${a}.tabIndex===0`), 'the link takes no focus');
      await vs.key(key);
      await inCode(`panel link, key '${key}'`, 'server.ts', 5);
      said.push(`key '${key}': ${await vs.cursor()}`);
    }
    ok(!(await vs.dialog()), 'a question blocks the window');
    return said.join('; ');
  });
  await step('16-here', '"you are here" follows the editor', async () => {
    const here = () => vs.evalView(m, `w.C4PM_MAP.here()`);
    await vs.openFile('App.tsx');
    const a = await until('here for App.tsx', async () => { const h = await here(); return h.length ? h : null; });
    await vs.openFile('orderService.ts');
    const b = await until('here for orderService.ts', async () => { const h = await here(); return h.length && q(h) !== q(a) ? h : null; });
    return `${q(a)} -> ${q(b)}`;
  });
  /** `background` gives the page's own background colour: what a person sees, whatever the page keeps as its setting. */
  const themeTest = async (background) => {
    const theme = async () => { const c = ((await background()).match(/\d+(\.\d+)?/g) || []).map(Number); return c.length > 2 ? (c[0] + c[1] + c[2] > 382 ? 'light' : 'dark') : ''; };
    const said = [await theme()];
    // the view is drawn again after a click: a click that comes before that is lost
    const pressed = async (t) => { await vs.view(`${t} pressed`, `(${btn(t)}||d.body).getAttribute('aria-pressed')==='true'`); await sleep(300); };
    const sf = path.join(repo, '.vscode/settings.json');
    fs.mkdirSync(path.dirname(sf), { recursive: true });
    const old = fs.existsSync(sf) ? fs.readFileSync(sf, 'utf8') : '{}';
    for (const t of ['Light', 'Dark']) {
      await vs.clickIn(await view('settings'), t, btn(t));
      await until(`map ${t}`, async () => (await theme()) === t.toLowerCase());
      await pressed(t);
      said.push(t);
    }
    await vs.clickIn(await view('settings'), 'Auto', btn('Auto'));
    await pressed('Auto');
    for (const [name, want] of [['Default Light Modern', 'light'], ['Default Dark Modern', 'dark']]) {
      fs.writeFileSync(sf, q({ ...JSON.parse(old), 'workbench.colorTheme': name }));
      await until(`map ${want} after ${name}`, async () => (await theme()) === want);
      said.push(name);
    }
    fs.writeFileSync(sf, old);
    const after = fs.existsSync(settings) ? fs.readFileSync(settings, 'utf8') : null;
    ok(after === settingsBefore, 'settings.json of c4mp changed');
    return said.join(' -> ') + '; c4mp settings.json unchanged';
  };
  await step('16-theme', 'the static map follows the side bar Theme row and the VS Code theme', () => themeTest(() => vs.evalView(m, `w.getComputedStyle(d.body).backgroundColor`)));
  await step('17-reload', 'Reload Map; a broken build shows an error with Show log', async () => {
    const pageTime = () => Math.max(...fs.readdirSync(p('profiles', 'map', 'User', 'globalStorage', 'tgsoon2002.c4mp'), { recursive: true }).filter((f) => f.endsWith('c4mpView.html')).map((f) => fs.statSync(p('profiles', 'map', 'User', 'globalStorage', 'tgsoon2002.c4mp', f)).mtimeMs));
    const t0 = pageTime();
    await vs.key('F8');
    await until('a new page file', () => pageTime() > t0, 60000);
    fs.writeFileSync(BREAK, '');
    try {
      await vs.key('F8');
      const t = await vs.waitToast('error', /The map could not be built/, 60000);
      same(t.buttons, ['Show log'], 'buttons');
      await vs.view('the error page', `d.body.textContent.includes('The map could not be built')`);
      await sleep(600);   // the message slides in: a click on the moving button misses it
      await vs.toastButton('Show log');
      const panel = () => vs.eval(`((document.querySelector('.part.panel')||{}).textContent||'').replace(/\\u00a0/g,' ')`);
      await until('the output panel', async () => /broken on purpose/.test(await panel()), 8000).catch(async (e) => {
        await vs.shot(p('shots', '17-show-log.png'));
        throw new Error(`${e.message}; panel: ${(await panel()).slice(0, 300)}; log file has it: ${/broken on purpose/.test(outputLog('map'))}`);
      });
      return t.text;
    } finally {
      fs.rmSync(BREAK, { force: true });
      await vs.key('F8');
      m = await mapView();
      await vs.clearToasts();
    }
  });
  let live = null;
  let liveAt = 0;
  await step('18-start', 'Start Live Serve: banner, status bar, live page', async () => {
    await vs.command('C4MP: Start Live Serve');
    await until('the status bar', async () => (await vs.statusItem()).includes(`serve :${KEPT}`), 60000);
    live = await vs.frame(`http://127.0.0.1:${KEPT}/`);
    await until('the live map drawn', () => vs.evalOn(live.cdp, `!!(window.C4PM_STATE&&C4PM_STATE.map&&C4PM_STATE.map.cw)`), 60000);
    m = await vs.view('the live wrapper', `!!${MAP}&&!!d.getElementById('c4mp-frame')`);
    const b = await banner(m);
    ok(b.startsWith('Live from c4mp serve'), b);
    liveAt = Date.now();
    return `${b}; bar '${await vs.statusItem()}'; host ${await vs.evalOn(live.cdp, 'C4PM_HOST.kind')}; log hides the key: ${!/#t=[A-Za-z0-9_-]{20}/.test(outputLog('map'))}`;
  });
  await step('18-open', 'live page: Alt+click opens the file beside', async () => {
    await vs.openFile('App.tsx');
    const o = await vs.viewRect(m);
    const f = await vs.evalView(m, `(()=>{const r=d.getElementById('c4mp-frame').getBoundingClientRect();return {x:r.x,y:r.y}})()`);
    const b = await mapBox(liveEval(live), { x: o.x + f.x, y: o.y + f.y }, 'start');
    await vs.click(b.x, b.y, { alt: true });
    await inCode('Alt+click live', 'server.ts', 5);
    return `${q(await vs.columns())}; here ${q(await vs.evalOn(live.cdp, 'C4PM_MAP.here()'))}`;
  });
  await step('18-theme', 'the live map follows the side bar Theme row and the VS Code theme', () => themeTest(() => vs.evalOn(live.cdp, 'getComputedStyle(document.body).backgroundColor')));
  await step('18-refresh', 'a plan title edit on the CLI refreshes the live page', async () => {
    const t = Date.now();
    c4mp(repo, 'plan', 'set', 'sample_shop.api.services', 'title=Renamed by CLI', '--yes');
    await until('the new title in the live page', async () => { live = await vs.frame(`http://127.0.0.1:${KEPT}/`, 1000); return vs.evalOn(live.cdp, `(function has(n){return !!n&&([n.name,n.title,n.label].includes('Renamed by CLI')||(n.children||[]).some(has))})(C4PM_DATA.root)`); }, 40000);
    return `${((Date.now() - t) / 1000).toFixed(1)} s`;
  });
  await step('18-ready', 'the live page says it is ready: the banner never says it did not load', async () => {
    while (Date.now() - liveAt < 17000) await sleep(500);   // the wrapper page gives up after 15 s
    const b = await banner(m);
    ok(b.startsWith('Live from c4mp serve'), b);
    return `${Math.round((Date.now() - liveAt) / 1000)} s after the start: ${b}`;
  });
  await step('19-port', 'Change port inline: 99 refused, a good port restarts there', async () => {
    let s = await view('settings');
    await vs.clickIn(s, 'Change port...', btn('Change port...'));
    await vs.evalView(s, `(d.getElementById('port-input').value='99',1)`);
    await vs.clickIn(s, 'Apply', btn('Apply'));
    same(await vs.evalView(s, `d.getElementById('port-err').textContent`), 'Use a port between 1024 and 65535.', 'message');
    await vs.evalView(s, `(d.getElementById('port-input').value='${FREE}',1)`);
    await vs.clickIn(s, 'Apply', btn('Apply'));
    await until('the new port', async () => (await vs.statusItem()).includes(`serve :${FREE}`), 60000);
    same([listeners(KEPT).length, listeners(FREE).length], [0, 1], 'listeners old/new');
    await vs.frame(`http://127.0.0.1:${FREE}/`);
    return `old port free, ${FREE} serves; setting ${fs.readFileSync(path.join(repo, '.vscode/settings.json'), 'utf8').replace(/\s+/g, ' ')}`;
  });
  await step('19-stop', 'Stop frees the port, the map goes back to the snapshot', async () => {
    await vs.command('C4MP: Stop Live Serve');
    await until('serve off', async () => (await vs.statusItem()).includes('serve off'));
    same(listeners(FREE), [], 'listeners');
    m = await vs.view('static map', `!!${MAP}&&${MAP}.textContent.includes('Serve is stopped')`, 60000);
    return vs.statusItem();
  });
  const sf = path.join(repo, '.vscode/settings.json');
  await step('20-refused', 'a terminal serve without --embed is refused', async () => {
    fs.writeFileSync(sf, '{}');
    const child = await terminalServe(repo);
    try {
      await vs.command('C4MP: Start Live Serve');
      const t = await vs.waitToast('refused', /already running for this project/, 30000);
      ok((await vs.statusItem()).includes('serve off'), await vs.statusItem());
      ok((await banner(m)).startsWith('Serve is stopped'), 'the map is not static');
      await vs.clearToasts();
      return `${t.text} ${q(t.buttons)}`;
    } finally { await endServe(child); }
  });
  await step('20-adopt', 'a terminal serve with --embed vscode is adopted and never stopped', async () => {
    const child = await terminalServe(repo, '--embed', 'vscode');
    await vs.command('C4MP: Start Live Serve');
    await until('the status bar', async () => (await vs.statusItem()).includes(`serve :${KEPT}`), 30000);
    await vs.view('started elsewhere', `d.body.textContent.includes('(started elsewhere)')`);
    await vs.frame(`http://127.0.0.1:${KEPT}/`);
    await vs.command('C4MP: Stop Live Serve');
    const t = (await vs.waitToast('stop it there', /Started in a terminal/)).text;
    same(listeners(KEPT), [child.pid], 'the terminal serve');
    await vs.clearToasts();
    await endServe(child);
    return t;
  });
  await step('21-close', 'close the window: no listener is left', async () => {
    // a new window state: our own serve again
    await shut();
    await sleep(1000);
    await open('map', repo);
    await showSide();
    await vs.command('C4MP: Start Live Serve');
    await until('the status bar', async () => (await vs.statusItem()).includes(`serve :${KEPT}`), 60000);
    const pid = listeners(KEPT);
    same(pid.length, 1, 'listeners before');
    await vs.closeWindow();
    const t = Date.now();
    await until('the port free', () => listeners(KEPT).length === 0, 10000);
    return `pid ${pid[0]} gone ${((Date.now() - t) / 1000).toFixed(1)} s after the window`;
  });
  await shut();
}

async function hash() {
  const r = makeRepo(p('work', '#hash dir', 'sample-shop'));   // a path with '#' and a space; a generated plan (folder mode)
  fs.mkdirSync(USER, { recursive: true });
  setMe('Ann');
  await open('hash', r);
  await step('12-check', "check works when the path holds '#'", async () => {
    await showSide();
    await vs.command('C4MP: Check Project');
    const t = (await vs.waitToast('check', /findings? at/, 60000)).text;
    await section('Plan checks');
    const c = await view('checks');
    await vs.clickIn(c, 'a finding', rowWith('problem', 'no .c4 element claims'));
    await inCode('finding', 'orphan.ts', 1);
    return t;
  });
  await step('12-map', "the map and Alt+click work when the path holds '#'", async () => {
    await vs.command('C4MP: Open Map');
    const m = await mapView();
    await until('the map drawn', () => vs.evalView(m, `!!(w.C4PM_STATE&&w.C4PM_STATE.map&&w.C4PM_STATE.map.cw)`));
    const b = await mapBox(staticEval(m), await vs.viewRect(m), 'start');
    await vs.click(b.x, b.y, { alt: true });
    await inCode('Alt+click', 'server.ts', 5);
    return vs.cursor();
  });
  await step('12-serve', "live serve works when the path holds '#'", async () => {
    await vs.command('C4MP: Start Live Serve');
    await until('the status bar', async () => (await vs.statusItem()).includes(`serve :${KEPT}`), 60000);
    const f = await vs.frame(`http://127.0.0.1:${KEPT}/`);
    await until('the live map drawn', () => vs.evalOn(f.cdp, `!!(window.C4PM_STATE&&C4PM_STATE.map&&C4PM_STATE.map.cw)`), 60000);
    await vs.command('C4MP: Stop Live Serve');
    await until('the port free', () => listeners(KEPT).length === 0);
  });
  await step('08-owned-folder-mode', 'plan for an owned file, generated plan (folder links)', async () => {
    await section('Plan checks', false);
    await section('My board', false);
    await vs.openFile('orderService.ts');
    await section('This file');
    await showPlan('api/src/services/orderService.ts');
    await planTab();
  });
  await step('08-owner-row-folder-mode', 'click the owner row in This file: revealed on the map, generated plan', async () => {
    await vs.command('C4MP: Open Map');
    await vs.command('C4MP: Start Live Serve');
    const live = await vs.frame(`http://127.0.0.1:${KEPT}/`, 60000);
    await until('the live map drawn', () => vs.evalOn(live.cdp, `!!(window.C4PM_STATE&&C4PM_STATE.map&&C4PM_STATE.map.cw)`), 60000);
    await vs.openFile('orderService.ts');
    const f = await vs.view('This file: orderService', `!!d.querySelector('[data-c4mp=reveal]')&&d.body.textContent.includes('orderService.ts')`);
    await vs.evalOn(live.cdp, '(C4PM_MAP.select(null),1)');
    try {
      await vs.clickIn(f, 'the owner row', `d.querySelector('[data-c4mp=reveal]')`);
      return await until('a selection on the live map', () => vs.evalOn(live.cdp, 'C4PM_MAP.selectedId()'), 5000);
    } finally { await vs.command('C4MP: Stop Live Serve'); }
  });
  await step('13-lens-folder-mode', 'CodeLens shows the item of the owner, generated plan (folder links)', async () => {
    await vs.openFile('orderService.ts');
    const l = await until('lenses', async () => { const x = await vs.eval(`[...document.querySelectorAll('.editor-group-container.active .codelens-decoration')].map(x=>x.textContent.trim())`); return x.length ? x : null; }, 30000);
    ok(l.some((x) => /· b1 ·/.test(x)), `b1 is linked to Services and in progress, lenses say ${q(l)}`);
    return q(l);
  });
  await shut();
}

async function exports_() {
  const r = makeRepo(p('work', 'export', 'sample-shop'), { claim: true });
  fs.mkdirSync(USER, { recursive: true });
  setMe('Ann');
  await open('export', r);
  await showSide();
  const run = async (label, file) => {
    await vs.command('C4MP: Export Map...');
    await vs.pick(label);
    await vs.waitQuick('the save dialog', (x) => x.value.startsWith('/'));
    if (file === null) { await vs.escape(); return; }
    await vs.type(file);
    await sleep(700);
    await vs.key('Enter');
    const t = await vs.waitToast('exported', /^Exported to/, 90000);
    same(t.buttons, ['Reveal in folder', 'Open'], 'buttons');
    await vs.clearToasts();
    ok(fs.existsSync(file), `${file} is missing`);
  };
  await step('23-html', 'Export Map: HTML', async () => {
    const f = p('out', 'map #1.html');
    await run('Static HTML page', f);
    const h = fs.readFileSync(f, 'utf8');
    ok(/^<!doctype html/i.test(h) && h.includes('C4PM_DATA'), 'not a map page');
    return `${h.length} bytes`;
  });
  await step('23-zip', 'Export Map: plan zip', async () => {
    const f = p('out', 'plan.zip');
    await run('Plan files (.c4) as zip', f);
    execFileSync('unzip', ['-tq', f]);
    return execFileSync('unzip', ['-Z1', f], { encoding: 'utf8' }).trim().replace(/\n/g, ', ');
  });
  await step('23-json', 'Export Map: board JSON', async () => {
    const f = p('out', 'board.json');
    await run('Board as JSON', f);
    return `parses, keys ${Object.keys(JSON.parse(fs.readFileSync(f, 'utf8'))).join(', ')}`;
  });
  await step('23-cancel', 'Export Map: cancel does nothing', async () => {
    const before = git(r, 'status', '--short');
    await run('Board as JSON', null);
    await sleep(1000);
    same(git(r, 'status', '--short'), before, 'git status');
    same((await vs.toasts()).length, 0, 'messages');
  });
  await step('24-report', 'Report a Problem offers the issues page', async () => {
    await vs.command('C4MP: Report a Problem...');
    const t = await vs.waitToast('report', /Report a problem needs/);
    same(t.buttons, ['Open issues page'], 'buttons');   // not clicked: it opens your browser
    await vs.clearToasts();
    return t.text;
  });
  await shut();
  await step('25-uninstall', 'uninstall leaves the repo clean', () => {
    const u = codeCli('--uninstall-extension', 'tgsoon2002.c4mp');
    ok(u.code === 0, u.text);
    ok(!/c4mp/.test(codeCli('--list-extensions').text), 'still listed');
    same(git(r, 'status', '--short').trim(), '', 'git status');
    return 'git status is clean (export, report, map and check write nothing in the repo)';
  });
}

const GROUPS = { install, first, nofolder, early, noconfig, autostart, side, map, hash, export: exports_ };
(async () => {
  prepare();
  console.log(`work folder ${DIR}; VS Code ${execFileSync(CODE.cli, ['--version'], { encoding: 'utf8', env: ENV }).split('\n')[0]}`);
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(GROUPS);
  for (const n of names) {
    fs.rmSync(p('profiles', n), { recursive: true, force: true });
    try { await GROUPS[n](); } catch (e) { results.push({ id: n, name: 'group', result: 'FAIL', detail: e.message }); console.log(`FAIL group ${n}: ${e.stack}`); } finally { await shut(); }
  }
  for (const c of started) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  fs.writeFileSync(p('results.json'), JSON.stringify(results, null, 2));
  const bad = results.filter((r) => r.result !== 'PASS');
  console.log(`${results.length - bad.length} of ${results.length} passed; ${p('results.json')}`);
  process.exit(bad.length ? 1 : 0);
})();
