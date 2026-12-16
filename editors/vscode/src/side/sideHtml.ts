// HTML for the side views: You, Settings and tools, My board. Pure: no `vscode` import.
// Every text goes through esc(); no inline handlers (a nonce script reads data-c4mp attributes); theme variables only.
import type { NoProject, ProjectFolder } from '../projectFolder';
import type { ProblemsLevel } from '../settings';
import type { BoardChips, BoardItem } from './boardData';
import { MAX_ROWS, visibleRows } from './archSection';
import type { TreeRow } from './archSection';
import { CHECKS_HINT, SEV_NAME, fileLabel } from './checksSection';
import { fileModel } from './fileSection';
import { visible } from '../problemsLevel';
import type { Level, Sev } from '../problemsLevel';
import type { ProblemItem } from '../problemsStore';
import type { OutlineJson } from './fileSection';

export function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const CSS = `
body{font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);color:var(--vscode-foreground);padding:6px 10px;margin:0}
.row{display:flex;align-items:center;gap:6px;padding:3px 0}
.row.item{cursor:pointer;border-radius:3px;padding:3px 4px}
.row.item:hover{background:var(--vscode-list-hoverBackground)}
.grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dim{color:var(--vscode-descriptionForeground)}
.avatar{width:22px;height:22px;border-radius:50%;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);display:inline-flex;align-items:center;justify-content:center;font-weight:600}
button{background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);border:1px solid var(--vscode-button-border,transparent);border-radius:3px;padding:2px 8px;cursor:pointer;font:inherit}
button:hover{background:var(--vscode-button-secondaryHoverBackground)}
button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
button[aria-pressed="true"]{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
a.link{color:var(--vscode-textLink-foreground);cursor:pointer;text-decoration:underline}
.badge{background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);border-radius:8px;padding:0 6px;font-size:90%}
.err{color:var(--vscode-errorForeground)}
.hidden{display:none}
.indent{padding-left:16px}
.twisty{width:12px;display:inline-block;text-align:center;cursor:pointer}
.d1{padding-left:12px}.d2{padding-left:24px}.d3{padding-left:36px}.d4{padding-left:48px}.d5{padding-left:60px}.d6{padding-left:72px}.d7{padding-left:84px}.d8{padding-left:96px}
.dot{width:8px;height:8px;border-radius:50%;display:inline-block;background:var(--vscode-descriptionForeground)}
.dot.in-progress{background:var(--vscode-charts-yellow)}
input{background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border,transparent);padding:2px 4px;width:7em}
input[type="checkbox"]{width:auto;vertical-align:middle}
`;

const SCRIPT = `
const vs = acquireVsCodeApi();
function args(el){ try { return JSON.parse(el.getAttribute('data-args') || '{}'); } catch (e) { return {}; } }
document.addEventListener('click', function (ev) {
  var el = ev.target.closest ? ev.target.closest('[data-c4mp]') : null;
  if (!el) return;
  var kind = el.getAttribute('data-c4mp');
  if (kind === 'portOpen') { document.getElementById('port-edit').classList.remove('hidden'); return; }
  if (kind === 'portCancel') { document.getElementById('port-edit').classList.add('hidden'); document.getElementById('port-err').textContent = ''; return; }
  if (kind === 'setPort') {
    var t = document.getElementById('port-input').value.trim();
    var n = Number(t);
    if (!/^[0-9]+$/.test(t) || n < 1024 || n > 65535) { document.getElementById('port-err').textContent = 'Use a port between 1024 and 65535.'; return; }
    vs.postMessage({ c4mp: 'setPort', port: n });
    return;
  }
  var m = args(el); m.c4mp = kind; m.alt = !!ev.altKey; vs.postMessage(m);
});
document.addEventListener('contextmenu', function (ev) {
  var el = ev.target.closest ? ev.target.closest('[data-row]') : null;
  if (el) vs.postMessage({ c4mp: 'ctx', id: el.getAttribute('data-row') });
});
`;

/** The page: CSP with a nonce on the style and script tags only. */
export function htmlShell(body: string, nonce: string): string {
  const n = esc(nonce);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${n}'; script-src 'nonce-${n}'">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${n}">${CSS}</style></head><body>${body}<script nonce="${n}">${SCRIPT}</script></body></html>`;
}

/** A button or link that posts a message: `{ c4mp: kind, ...args }`. */
function btn(label: string, kind: string, args: Record<string, unknown> = {}, cls = '', pressed?: boolean): string {
  const p = pressed === undefined ? '' : ` aria-pressed="${pressed ? 'true' : 'false'}"`;
  return `<button class="${cls}" data-c4mp="${esc(kind)}" data-args="${esc(JSON.stringify(args))}"${p}>${esc(label)}</button>`;
}
const cmdBtn = (label: string, id: string, cls = ''): string => btn(label, 'command', { id }, cls);

export function renderYou(state: { me: string | null; source: string }): string {
  if (state.me === null) {
    return `<div class="row"><span class="avatar">?</span><span class="grow">You: not set</span>${btn('Set your name...', 'changeMe')}</div>`;
  }
  const from = state.source === 'git' ? 'from git user.name' : state.source === 'none' ? '' : 'from c4mp settings';
  const initial = [...state.me.trim()][0]?.toUpperCase() ?? '?';
  return `<div class="row"><span class="avatar">${esc(initial)}</span><span class="grow">You: ${esc(state.me)} <span class="dim">${esc(from)}</span></span>${btn('Change...', 'changeMe')}</div>`;
}

export interface ServeViewState {
  running: boolean;
  port: number | null;
  owned: boolean;
  embedded: boolean;
  /** A remote window: live serve is off (E12b). */
  remote?: boolean;
}

export interface SettingsViewState {
  project: ProjectFolder | NoProject;
  serve: ServeViewState;
  theme: 'auto' | 'light' | 'dark';
  level: ProblemsLevel;
  versions: { c4mp: string | null; ext: string };
  /** The one message shown when c4mp is missing or too old (S1 text). */
  notice?: string;
  /** c4mp.autoStart (b1286). */
  autoStart: boolean;
  /** The engine is not started in this window: only what works without it is shown. */
  off?: boolean;
}

/** What every section shows while the engine is off: one line and a Start button (b1286). */
export function renderOff(): string {
  return `<div class="row"><span class="grow">C4MP is off in this window.</span>${cmdBtn('Start', 'c4mp.start', 'primary')}</div>`;
}

export function renderSettings(s: SettingsViewState): string {
  // data-args holds the value a click asks for; the page is drawn again from the saved setting
  const start = `<div class="row"><label title="Start the C4MP engine when a project with a plan is opened"><input type="checkbox" data-c4mp="autoStart" data-args="${esc(JSON.stringify({ on: !s.autoStart }))}"${s.autoStart ? ' checked' : ''}> Start by itself</label></div>`;
  if (s.off) return renderOff() + start;
  const out: string[] = [];
  if (s.notice) out.push(`<div class="row err">${esc(s.notice)}</div>`);
  if (s.project.repo === null) {
    out.push(`<div class="row dim">${esc(s.project.message)}</div>`);
    out.push(`<div class="row">${cmdBtn('Pick .c4mp folder...', 'c4mp.setProjectFolder')} ${cmdBtn('Create plan here (c4mp init)', 'c4mp.init')}</div>`);
  } else {
    out.push(`<div class="row"><b>Project folder</b></div><div class="row"><span class="grow dim" title="${esc(s.project.repo)}">${esc(s.project.repo)}</span>${cmdBtn('Change...', 'c4mp.setProjectFolder')}</div>`);
    const sv = s.serve;
    if (sv.remote) {
      out.push(`<div class="row"><b>Live serve</b> <span class="badge">Live serve needs a local window</span></div>`);
      out.push(`<div class="row">${cmdBtn('Open map', 'c4mp.openMap')}</div>`);
    } else {
      const state = sv.running ? `Running${sv.port !== null ? ` on :${sv.port}` : ''}${sv.owned ? '' : ' (started elsewhere)'}` : 'Stopped';
      out.push(`<div class="row"><b>Live serve</b> <span class="badge">${esc(state)}</span></div>`);
      out.push(
        `<div class="row">${cmdBtn('Open map', 'c4mp.openMap')} ${cmdBtn('Copy link', 'c4mp.serve.copyLink')} ${sv.running ? cmdBtn('Stop', 'c4mp.serve.stop') : cmdBtn('Start', 'c4mp.serve.start', 'primary')} ${btn('Change port...', 'portOpen')}</div>`,
      );
      out.push(
        `<div class="row hidden" id="port-edit"><input id="port-input" type="number" min="1024" max="65535" value="${esc(String(sv.port ?? ''))}" aria-label="Port"> ${btn('Apply', 'setPort', {}, 'primary')} <a class="link" data-c4mp="portCancel">Cancel</a></div><div class="row err" id="port-err"></div>`,
      );
    }
  }
  out.push(start);
  const themes: ('auto' | 'light' | 'dark')[] = ['auto', 'light', 'dark'];
  out.push(`<div class="row"><b>Theme</b> ${themes.map((t) => btn(t[0].toUpperCase() + t.slice(1), 'theme', { value: t }, '', s.theme === t)).join(' ')}</div>`);
  const levels: ProblemsLevel[] = ['critical', 'warning', 'info'];
  out.push(`<div class="row"><b>Problems level</b> ${levels.map((l) => btn(l[0].toUpperCase() + l.slice(1), 'level', { value: l }, '', s.level === l)).join(' ')}</div>`);
  out.push(`<div class="row">${cmdBtn('Report a problem', 'c4mp.report')} <span class="badge">Phase 33, planned</span></div>`);
  out.push(`<div class="row dim">c4mp ${esc(s.versions.c4mp ?? 'not found')} - extension ${esc(s.versions.ext)} ${btn('Check for updates', 'releasePage')}</div>`);
  return out.join('');
}

export interface BoardView {
  /** No project: the board is not read. */
  noProject?: boolean;
  /** The c4mp-missing / too-old message; the board is not read. */
  notice?: string;
  /** `Board could not be read: ...` text (the first stderr line). */
  error?: string;
  /** Owners seen on the boards (for the hint under the chips). */
  owners?: string[];
}

const STATUS_LABEL: Record<string, string> = { planned: 'Planned', 'in-progress': 'In progress' };

export function renderBoard(rows: BoardItem[], chips: BoardChips, me: string | null, view: BoardView = {}): string {
  if (view.notice) return `<div class="row err">${esc(view.notice)}</div>`;
  if (view.noProject) return `<div class="row dim">No board yet. Pick a .c4mp folder in Settings and tools.</div>`;
  if (view.error) return `<div class="row err">Board could not be read: ${esc(view.error)}</div><div class="row">${btn('Show log', 'showLog')}</div>`;
  const out: string[] = [];
  out.push(
    `<div class="row">${btn('Mine', 'chip', { who: 'mine' }, '', chips.who === 'mine')} ${btn('All', 'chip', { who: 'all' }, '', chips.who === 'all')} ${btn('In progress', 'chip', { status: 'in-progress' }, '', chips.status['in-progress'])} ${btn('Planned', 'chip', { status: 'planned' }, '', chips.status.planned)} <span class="grow"></span>${btn('+ New item', 'newItem', {}, 'primary')}</div>`,
  );
  const owners = view.owners ?? [];
  if (me !== null && owners.length > 0 && !owners.some((o) => o.trim().toLowerCase() === me.trim().toLowerCase())) {
    out.push(`<div class="row dim">No item is owned by "${esc(me)}". Owners here: ${esc(owners.join(', '))}. <a class="link" data-c4mp="changeMe" data-args="{}">Change who you are</a></div>`);
  }
  if (rows.length === 0) out.push(`<div class="row dim">No items match. Try "All".</div>`);
  for (const it of rows) {
    const ctx = esc(JSON.stringify({ webviewSection: 'c4mp-item', id: it.id, preventDefaultContextMenuItems: true }));
    out.push(
      `<div class="row item" data-c4mp="item" data-args="${esc(JSON.stringify({ id: it.id }))}" data-row="${esc(it.id)}" data-vscode-context="${ctx}" title="${esc(STATUS_LABEL[it.status] ?? it.status)}"><span class="dot ${esc(it.status)}"></span><span class="dim">${esc(it.id)}</span><span class="grow">${esc(it.title)}</span><span class="dim">${esc(it.owner ?? 'unassigned')}</span></div>`,
    );
  }
  return out.join('');
}

/** This file: path, owner c-item, functions with line and linked items. `message` replaces everything (no file, not in the project, error). */
export function renderFile(outline: OutlineJson | null, items: BoardItem[], message?: string): string {
  if (outline === null || message) return `<div class="row dim">${esc(message ?? 'Open a file of this project.')}</div>`;
  const m = fileModel(outline, items);
  const out: string[] = [`<div class="row"><b class="grow" title="${esc(m.path)}">${esc(m.path)}</b>${btn('Show plan for this file', 'planForFile', { file: m.path })}</div>`];
  if (m.owner === null) out.push(`<div class="row dim">No c-item owns this file. Run Check Project to see unowned code.</div>`);
  else out.push(`<div class="row item" data-c4mp="reveal" data-args="${esc(JSON.stringify({ id: m.owner.id }))}" title="${esc(m.owner.id)}"><span class="dim">owner</span><span class="grow">${esc(m.owner.title)}</span></div>`);
  for (const f of m.functions) {
    out.push(`<div class="row item" data-c4mp="openAt" data-args="${esc(JSON.stringify({ file: m.path, line: f.line }))}"><span class="grow">${esc(f.name)}</span><span class="dim">line ${f.line}</span></div>`);
    for (const it of f.items) {
      out.push(`<div class="row item indent" data-c4mp="item" data-args="${esc(JSON.stringify({ id: it.id }))}"><span class="dot ${esc(it.status)}"></span><span class="dim">${esc(it.id)}</span><span class="grow">${esc(it.title)}</span></div>`);
    }
  }
  if (m.functions.length === 0) out.push(`<div class="row dim">No functions in this file.</div>`);
  return out.join('');
}

/** Architecture: the plan tree rows; a row shows when every ancestor is open. Click reveals in the map, Alt+click opens the file. */
export function renderArch(rows: TreeRow[], open: Set<string>, message?: string): string {
  if (message) return `<div class="row dim">${esc(message)}</div>`;
  if (rows.length === 0) return `<div class="row dim">No plan yet.</div>`;
  const shown = visibleRows(rows, open);
  const out: string[] = [];
  for (const r of shown.slice(0, MAX_ROWS)) {
    const twisty = r.hasChildren ? `<span class="twisty" data-c4mp="archToggle" data-args="${esc(JSON.stringify({ id: r.id }))}">${open.has(r.id) ? 'v' : '>'}</span>` : `<span class="twisty"></span>`;
    const dot = r.status !== null ? `<span class="dot ${esc(r.status)}" title="${esc(r.status)}"></span>` : '';
    out.push(`<div class="row item d${Math.min(r.depth, 8)}" data-c4mp="arch" data-args="${esc(JSON.stringify({ id: r.id }))}" title="${esc(r.id)}">${twisty}${dot}<span class="grow">${esc(r.label)}</span><span class="dim">${esc(r.kind)}</span></div>`);
  }
  if (shown.length > MAX_ROWS) out.push(`<div class="row dim">... ${shown.length - MAX_ROWS} more (use the map)</div>`);
  return out.join('');
}

/** Plan checks: severity buttons with counts (they also set the level), the hint, then the findings visible at `level`. */
export function renderChecks(items: ProblemItem[], level: Level): string {
  const count = (s: Sev): number => items.filter((i) => i.severity === s).length;
  const names: [Sev, Level][] = [[1, 'critical'], [2, 'warning'], [3, 'info']];
  const out: string[] = [
    `<div class="row">${names.map(([s, l]) => btn(`${l[0].toUpperCase()}${l.slice(1)} ${count(s)}`, 'level', { value: l }, '', level === l)).join(' ')}</div>`,
    `<div class="row dim">${esc(CHECKS_HINT)}</div>`,
  ];
  const shown = items.filter((i) => visible(i.severity, level));
  if (shown.length === 0) out.push(`<div class="row dim">No findings at this level.</div>`);
  for (const it of shown) {
    const args = { uri: it.uri, line: it.line, character: it.character, endLine: it.endLine, endCharacter: it.endCharacter };
    out.push(
      `<div class="row item" data-c4mp="problem" data-args="${esc(JSON.stringify(args))}" title="${esc(it.message)}"><span class="badge">${esc(SEV_NAME[it.severity])}</span><span class="grow">${esc(it.message)}</span><span class="dim">${esc(fileLabel(it.uri, it.line))}</span></div>`,
    );
  }
  return out.join('');
}
