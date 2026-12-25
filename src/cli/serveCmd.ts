// Phase 30 SV7 (b794): `c4mp serve`. Builds the live model, listens on 127.0.0.1, opens the browser and keeps the page current.
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import type { Command } from 'commander';
import { createLiveModel } from '../page/liveModel';
import type { LiveBuildReport } from '../page/liveModel';
import { exportPageData } from '../page/viewExport';
import { createServeServer, serveLinkUrl } from '../serve/server';
import { newToken, EMBED_HOSTS, type EmbedHost } from '../serve/security';
import type { ServeStatus } from '../serve/api';
import { servePortFor, serveKeyFor, rememberedServeKey, rememberedServeRepos } from '../serve/identity';
import { TOOL_VERSION } from '../constants';
import { userFile, SERVE_KEYS_FILE, SETTINGS_FILE } from '../util/userFiles';
import { allowHomeForThisRun, refuseUnsafeRepo } from '../scan/project';
import { openInBrowser } from './openBrowser';
import { addExamples, addRepo, addScanOptions, choiceOption, wholeNumberOpt } from '../cliHelp';
import { cmdError, emitError } from './common';
import type { PlanEditDeps, Opts } from './common';
import type { C4pmConfig } from '../types';
import { errorText } from '../util/text';

export interface ServeRunOptions {
  /** undefined = the repo's kept port (servePortFor); 0 = any free port. */
  port?: number;
  /** b920: make a new link key for this repo (default: the remembered one). */
  newKey?: boolean;
  /** Test seam: the file the link keys are kept in; null = not remembered. Default ~/.c4mp/serve-keys.json (userFile). */
  keyFile?: string | null;
  debounceMs: number;
  open: boolean;
  from?: string | null;
  store?: string;
  sprint?: string | null;
  /** Default console.log. */
  out?: (line: string) => void;
  /** Default console.error. */
  err?: (line: string) => void;
  /** Test seam. */
  opener?: typeof openInBrowser;
  /** b818: the one editor that may frame the page (--embed vscode); absent: never framed. */
  embed?: EmbedHost;
}

export interface ServeRun {
  url: string;
  port: number;
  /** b1032: true when this repo's serve already ran on the kept port: nothing was built or started, stop() does nothing. */
  alreadyRunning?: boolean;
  stop(): Promise<void>;
  /** b1038: fulfills when the HTTP server has closed (Ctrl+C stop() or POST /api/shutdown). Absent when alreadyRunning. */
  closed?: Promise<void>;
}
/** b1037: what probeServe got: the status code and the body (empty for api/boot), or the time ran out, or nothing answered. */
export type ServeProbe = { code: number; body: string } | 'timeout' | 'error';

/** b1037: one row of `serve --list`. state: running | running, busy | not running | missing (the repo folder is gone) | another server answers ... */
export interface ServeListRow {
  repo: string;
  port: number;
  link: string;
  state: string;
  pid: number | null;
  startedAt: string | null;
  lastRequestAt: string | null;
  version: string | null;
  embed: string | null;
}

/** b1038: the result of serve --stop. */
export interface ServeStopReport {
  stopped: ServeListRow[];
  wouldStop: ServeListRow[];
  skipped: { repo: string; reason: string }[];
}

const DESC =
  'Serve the live map page on this computer (127.0.0.1) until Ctrl+C. Builds the page data, opens the browser and refreshes the page when code, plan, board or s-items change; the link carries a key. The port and the link key stay the same for a repo (--port, --new-key change them). The page saves layout, board and settings edits through the same checks as the plan and board commands; writes the page file only when you press Export';
const EXAMPLES = ['c4mp serve --repo .', 'c4mp serve --repo . --port 4174 --no-open', 'c4mp serve --repo . --from prev', 'c4mp serve --repo . --new-key', 'c4mp serve --repo . --link', 'c4mp serve --list', 'c4mp serve --list --json', 'c4mp serve --stop', 'c4mp serve --stop --yes', 'c4mp serve --stop --all --yes', 'c4mp serve --stop --idle 2 --yes'];

/** One line about a finished build, or null when the terminal needs nothing (same / skipped). */
function buildLine(r: LiveBuildReport, first: boolean): { stream: 'out' | 'err'; text: string } | null {
  if (first && r.outcome !== 'failed') return { stream: 'out', text: `built in ${r.ms} ms` };
  if (r.outcome === 'new') {
    const shown = r.files.slice(0, 3).join(', ');
    const more = r.files.length > 3 ? `, +${r.files.length - 3} more` : '';
    return { stream: 'out', text: `updated (generation ${r.generation}, ${r.ms} ms): ${shown}${more}` };
  }
  if (r.outcome === 'failed') return { stream: 'err', text: `refresh failed: ${r.error} (the page keeps the last good data)` };
  return null;
}

export async function startServe(repoRoot: string, cli: Partial<C4pmConfig>, opts: ServeRunOptions): Promise<ServeRun> {
  const out = opts.out ?? ((line: string) => console.log(line));
  const err = opts.err ?? ((line: string) => console.error(line));
  const keyFile = opts.keyFile === undefined ? userFile(SERVE_KEYS_FILE) : opts.keyFile;
  const running = await checkServePort(repoRoot, { port: opts.port, keyFile });
  if (running !== null) {
    out('c4mp serve is already running for this repo: ' + running);
    if (opts.embed) {
      // E8: the running serve knows its own mode; an old serve (no /api/status) counts as not embedded.
      const key = rememberedServeKey(repoRoot, keyFile);
      const probe = key === null ? 'error' : await probeServe(opts.port ?? servePortFor(repoRoot), key, 2000, '/api/status');
      const embedded = typeof probe === 'object' && probe.code === 200 && (JSON.parse(probe.body) as Partial<ServeStatus>).embed === opts.embed;
      if (!embedded) out('it was started without --embed, so VS Code cannot show it; stop it and start again');
    }
    const opened = opts.open ? (opts.opener ?? openInBrowser)(running) : null;
    // The browser reads the launcher file a moment after the opener returns; this process ends now, so wait before removing it.
    if (opened?.launcher) await new Promise<void>(resolve => setTimeout(resolve, 2000));
    opened?.cleanup();
    return { url: running, port: servePortFor(repoRoot), alreadyRunning: true, stop: () => Promise.resolve() };
  }
  out('building the page data ...');
  let first = true;
  const live = createLiveModel(repoRoot, cli, {
    from: opts.from,
    store: opts.store,
    sprint: opts.sprint,
    debounceMs: opts.debounceMs,
    onBuild: r => {
      const line = buildLine(r, first);
      first = false;
      if (line) (line.stream === 'out' ? out : err)(line.text);
    },
  });
  const port = opts.port ?? servePortFor(repoRoot);
  let token: string;
  try {
    token = serveKeyFor(repoRoot, { fresh: !!opts.newKey, file: keyFile });
  } catch (e) {
    token = newToken();
    err(`warning: the link key could not be remembered (${errorText(e)}); this run uses a new key`);
  }
  const server = createServeServer({
    live,
    token,
    port,
    exportPage: (dataJson, o) => exportPageData(repoRoot, cli, dataJson, o),
    repo: { root: repoRoot, cli },
    settingsFile: userFile(SETTINGS_FILE),
    version: TOOL_VERSION.split('@')[1],
    embed: opts.embed,
  });
  let listening: { url: string; port: number };
  try {
    listening = await server.listen();
  } catch (e) {
    live.stop();
    // A race: the port was free at the check and taken before listen.
    if (opts.port === undefined && e instanceof Error && e.message.endsWith('is in use')) throw new Error(keptPortMessage(port));
    throw e;
  }
  out('c4mp serve: ' + listening.url);
  out('Press Ctrl+C to stop');
  const opened = opts.open ? (opts.opener ?? openInBrowser)(listening.url) : null;
  let stopping: Promise<void> | null = null;
  return {
    url: listening.url,
    port: listening.port,
    stop(): Promise<void> {
      if (!stopping) {
        opened?.cleanup();
        stopping = server.close();
      }
      return stopping;
    },
    closed: server.closed,
  };
}

/**
 * b1037: one short GET to a serve route on 127.0.0.1:<port> with the key. The answer's status code (the body too for /api/status; api/boot's
 * body is the whole page data, so it is not read), 'timeout' when the port took the connection but did not answer in time, 'error' when no one answers.
 */
export function probeServe(port: number, key: string, timeoutMs: number, route: '/api/boot' | '/api/status'): Promise<ServeProbe> {
  return new Promise(resolve => {
    const req = http.get({ agent: false, host: '127.0.0.1', port, path: route, headers: { 'X-C4PM-Token': key }, timeout: timeoutMs }, res => {
      const code = res.statusCode ?? 0;
      if (route === '/api/boot') { res.resume(); resolve({ code, body: '' }); return; }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', d => (body += d));
      res.on('end', () => resolve({ code, body }));
      res.on('error', () => resolve('error'));
    });
    req.on('timeout', () => { req.destroy(); resolve('timeout'); });
    req.on('error', () => resolve('error'));
  });
}
/** b939: true when a c4mp serve answers api/boot on 127.0.0.1:<port> with this key (a short check: any error, a refusal or no answer within timeoutMs is false). */
export function serverAnswers(port: number, key: string, timeoutMs: number): Promise<string> {
  return probeServe(port, key, timeoutMs, '/api/boot').then(r => {
    if (r === 'timeout') return 'running, busy (rebuilding?)';   // the port accepted the connection but gave no answer in time: a serve rebuilding its page on its main thread
    if (r === 'error') return 'not running';
    return r.code === 200 ? 'running' : 'another server answers on this port (not this link\'s key)';
  });
}

/**
 * b939: the lines of `c4mp serve --link`: this repo's link (the kept port or `port`, the remembered key) and `running` / `not running`,
 * without starting a server. No remembered key: one line, nothing is made or written.
 */
export async function serveLink(repoRoot: string, opts: { port?: number; keyFile: string | null; timeoutMs?: number }): Promise<string[]> {
  const key = rememberedServeKey(repoRoot, opts.keyFile);
  if (key === null) return ['no link yet: run c4mp serve once'];
  const port = opts.port ?? servePortFor(repoRoot);
  const state = await serverAnswers(port, key, opts.timeoutMs ?? 3000);
  return [serveLinkUrl(port, key), state];
}

/** b1035: this repo's link when its serve answers on the kept port (running, also when busy rebuilding), else null. One probe, serveLink's. */
export async function runningServeLink(repoRoot: string, keyFile: string | null): Promise<string | null> {
  const [link, state] = await serveLink(repoRoot, { keyFile });
  return state !== undefined && state.startsWith('running') ? link : null;
}
/**
 * b1037: `c4mp serve --list`: one row per repo with a remembered link key (sorted by path). Each running serve is asked for /api/status
 * (pid, started, last request, version); a serve without that route (0.11.0) is asked /api/boot as before and has no such fields.
 * A repo folder that no longer exists is `missing` and is not probed. Probes run in parallel. Starts nothing, makes no key.
 */
export async function serveList(opts: { keyFile: string | null; timeoutMs?: number }): Promise<ServeListRow[]> {
  const timeoutMs = opts.timeoutMs ?? 3000;
  const rows = await Promise.all(
    rememberedServeRepos(opts.keyFile).map(async (repo): Promise<ServeListRow | null> => {
      const key = rememberedServeKey(repo, opts.keyFile);
      if (key === null) return null;
      const port = servePortFor(repo);
      const row: ServeListRow = { repo, port, link: serveLinkUrl(port, key), state: 'missing', pid: null, startedAt: null, lastRequestAt: null, version: null, embed: null };
      if (!fs.existsSync(repo)) return row;
      const probe = await probeServe(port, key, timeoutMs, '/api/status');
      if (probe === 'error') return { ...row, state: 'not running' };
      if (probe === 'timeout') return { ...row, state: 'running, busy' };
      if (probe.code !== 200) return { ...row, state: await serverAnswers(port, key, timeoutMs) };   // an old serve (404), another program (401 ...)
      const s = JSON.parse(probe.body) as Partial<ServeStatus>;
      return { ...row, state: 'running', pid: s.pid ?? null, startedAt: s.startedAt ?? null, lastRequestAt: s.lastRequestAt ?? null, version: s.version ?? null, embed: s.embed ?? null };
    }),
  );
  return rows.filter((r): r is ServeListRow => r !== null);
}

/** b1037: a duration as `Nh Mm`; under an hour `Mm`. */
export function formatIdle(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * b1037: the text of `serve --list`: `<repo>  <state>  <link>  started <local time>  idle <Nh Mm>` per row (started and idle only for a
 * running serve: `unknown` when it is busy, `unknown (old version)` when it has no /api/status), then the stop hint when any runs.
 */
export function serveListLines(rows: ServeListRow[], now: number): string[] {
  if (rows.length === 0) return ['no served repo yet: run c4mp serve once'];
  const lines = rows.map(r => {
    const base = `${r.repo}  ${r.state}  ${r.link}`;
    if (!r.state.startsWith('running')) return base;
    if (r.startedAt === null || r.lastRequestAt === null) return `${base}  started unknown${r.state === 'running' ? ' (old version)' : ''}  idle unknown`;
    return `${base}  started ${new Date(r.startedAt).toLocaleString()}  idle ${formatIdle(now - Date.parse(r.lastRequestAt))}`;
  });
  if (rows.some(r => r.state.startsWith('running'))) lines.push('stop one: Ctrl+C in its terminal');
  return lines;
}

/** b1038: pick the serves a stop closes: the named repos (null = all), running ones, idle ones for --idle. */
export function selectServesToStop(rows: ServeListRow[], opts: { repos: string[] | null; idleHours: number | null; now: number }): { stop: ServeListRow[]; skipped: { repo: string; reason: string }[] } {
  const want = opts.repos === null ? null : new Set(opts.repos.map(r => path.resolve(r)));
  const considered = want === null ? rows : rows.filter(r => want.has(path.resolve(r.repo)));
  const stop: ServeListRow[] = [];
  const skipped: { repo: string; reason: string }[] = [];
  if (want !== null) {
    for (const repo of want) {
      if (!rows.some(r => path.resolve(r.repo) === repo)) skipped.push({ repo, reason: 'not remembered' });
    }
  }
  for (const r of considered) {
    if (r.state === 'missing') { skipped.push({ repo: r.repo, reason: 'missing' }); continue; }
    if (r.state === 'not running') { skipped.push({ repo: r.repo, reason: 'not running' }); continue; }
    if (!r.state.startsWith('running')) { skipped.push({ repo: r.repo, reason: r.state }); continue; }
    if (opts.idleHours !== null) {
      if (r.lastRequestAt === null) { skipped.push({ repo: r.repo, reason: 'idle unknown (old version)' }); continue; }
      const idleMs = opts.now - Date.parse(r.lastRequestAt);
      if (!(idleMs >= opts.idleHours * 3600000)) { skipped.push({ repo: r.repo, reason: `idle ${formatIdle(Number.isFinite(idleMs) ? idleMs : 0)}` }); continue; }
    }
    stop.push(r);
  }
  return { stop, skipped };
}

/** b1038: POST /api/shutdown with the key to one serve on 127.0.0.1. */
export function requestShutdown(port: number, key: string, timeoutMs: number): Promise<ServeProbe> {
  return new Promise(resolve => {
    const req = http.request({
      agent: false,
      host: '127.0.0.1',
      port,
      method: 'POST',
      path: '/api/shutdown',
      headers: { 'X-C4PM-Token': key, Origin: `http://127.0.0.1:${port}`, Host: `127.0.0.1:${port}` },
      timeout: timeoutMs,
    }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', d => (body += d));
      res.on('end', () => resolve({ code: res.statusCode ?? 0, body }));
      res.on('error', () => resolve('error'));
    });
    req.on('timeout', () => { req.destroy(); resolve('timeout'); });
    req.on('error', () => resolve('error'));
    req.end();
  });
}

/** b1038: the process id listening on a port (lsof); used only for the old-version message. Never used to kill. */
export function pidOnPort(port: number): number | null {
  try {
    const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 2000 }).trim();
    const n = Number(out.split(/\n/)[0]);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** b1038: list, select, and (with yes) POST shutdown to each selected serve. Never stops without the remembered key. */
export async function stopServes(opts: { keyFile: string | null; repos: string[] | null; idleHours: number | null; yes: boolean; now: number; timeoutMs?: number }): Promise<ServeStopReport> {
  const timeoutMs = opts.timeoutMs ?? 3000;
  const picked = selectServesToStop(await serveList({ keyFile: opts.keyFile, timeoutMs }), { repos: opts.repos, idleHours: opts.idleHours, now: opts.now });
  if (!opts.yes) return { stopped: [], wouldStop: picked.stop, skipped: picked.skipped };
  const stopped: ServeListRow[] = [];
  const skipped = [...picked.skipped];
  for (const row of picked.stop) {
    const key = rememberedServeKey(row.repo, opts.keyFile);
    if (key === null) { skipped.push({ repo: row.repo, reason: 'no key' }); continue; }
    const probe = await requestShutdown(row.port, key, timeoutMs);
    if (probe === 'timeout') { skipped.push({ repo: row.repo, reason: 'no answer (timeout)' }); continue; }
    if (probe === 'error') { skipped.push({ repo: row.repo, reason: 'not running' }); continue; }
    if (probe.code === 200) { stopped.push(row); continue; }
    if (probe.code === 404) {
      const pid = pidOnPort(row.port);
      skipped.push({ repo: row.repo, reason: pid !== null ? `old version: Ctrl+C or kill ${pid}` : 'old version: Ctrl+C or kill' });
      continue;
    }
    skipped.push({ repo: row.repo, reason: `HTTP ${probe.code}` });
  }
  return { stopped, wouldStop: [], skipped };
}

/** b1038: the text of serve --stop. */
export function serveStopLines(report: ServeStopReport, now: number): string[] {
  void now;
  const lines: string[] = [];
  for (const r of report.wouldStop) lines.push(`would stop  ${r.repo}  ${r.link}`);
  for (const r of report.stopped) lines.push(`stopped  ${r.repo}  ${r.link}`);
  for (const s of report.skipped) lines.push(`skipped  ${s.repo}  ${s.reason}`);
  if (report.wouldStop.length > 0) lines.push('pass --yes to stop');
  if (lines.length === 0) return ['no serve to stop'];
  return lines;
}

/** b1032: the error for a busy kept port: what it is, then the ways out, one per line. */
export function keptPortMessage(port: number): string {
  return [
    `port ${port} is in use. It is the port c4mp serve keeps for this repo, and no c4mp serve of this repo answers on it. Ways out:`,
    '  c4mp serve --link        show this repo\'s link',
    '  c4mp serve --port <n>    use another port',
    '  c4mp serve --port 0      use any free port',
    `  or stop the program that uses port ${port}`,
  ].join('\n');
}

/**
 * b1032: the check before the build. Port free (or --port 0): null. The kept port (no --port) where this repo's serve answers with
 * the remembered key: its link. Anything else on the port: throws (the kept port: keptPortMessage; an own --port: `port N is in use`).
 */
export async function checkServePort(repoRoot: string, opts: { port?: number; keyFile: string | null; timeoutMs?: number }): Promise<string | null> {
  const port = opts.port ?? servePortFor(repoRoot);
  if (port === 0) return null;
  const key = rememberedServeKey(repoRoot, opts.keyFile);
  const state = await serverAnswers(port, key ?? 'no-key', opts.timeoutMs ?? 2000);
  if (state === 'not running') return null;
  if (opts.port !== undefined) throw new Error(`port ${port} is in use`);
  if (key !== null && state === 'running') return serveLinkUrl(port, key);
  throw new Error(keptPortMessage(port));
}

export function registerServeCommand(program: Command, deps: PlanEditDeps): void {
  addExamples(
    addScanOptions(
      addRepo(program.command('serve').description(DESC))
        .option(
          '--port <n>',
          'port on 127.0.0.1 (default: the same port for this repo, 4170-4269, from its path); 0 = any free port. A busy port is an error, never another port',
        )
        .option(
          '--new-key',
          'make a new link key for this repo (links printed before stop working); default: the key remembered in ~/.c4mp/serve-keys.json',
        )
        .option(
          '--link',
          'print this repo\'s link (the kept port and the remembered key) and whether a server answers on it (running / not running); starts nothing, makes no key. With --port: that port. Not with --new-key',
        )
        .option(
          '--list',
          'list every repo that has a remembered link (~/.c4mp/serve-keys.json): path, running / not running, link, when it started, how long it has been idle; starts nothing, makes no key. Not with --port or --new-key',
        )
        .option('--stop', 'stop this repo\'s serve (or --repo <path>) through the keyed shutdown route; dry run unless --yes. Not with --list, --link, --port or --new-key')
        .option('--all', 'with --stop: every running serve')
        .option('--idle <hours>', 'with --stop: only serves with no page request for this many hours')
        .option('--yes', 'with --stop: do it (without it: only print what would stop)')
        .addOption(choiceOption(
          '--embed <host>',
          'let one editor frame the page: vscode (opt-in; the page may then be framed by that editor only; default: never framed)',
          EMBED_HOSTS,
        ))
        .option('--json', 'with --list: print one JSON object { serves: [...] } instead of text')
        .option('--allow-home', 'serve a --repo that is your home folder, the file system root or a system folder (refused by default)')
        .option('--no-open', 'do not open the browser; only print the link')
        .option('--debounce <ms>', 'wait this many milliseconds after the last file change before rebuilding', '500')
        .option(
          '--from <ref>',
          'mark what changed since this stored snapshot: prev, latest, oldest, a snapshot id, a commit hash prefix or YYYY-MM-DD (default: no comparison)',
        ),
      ['lang', 'ignore', 'tests', 'store', 'sprint'],
    ),
    EXAMPLES,
  ).action(async (opts: Opts) => {
    let run: ServeRun;
    try {
      const port = wholeNumberOpt('--port', opts.port, 0);
      if (port !== undefined && port > 65535) throw new Error(`--port must be 65535 or less, got '${String(opts.port)}'`);
      const debounceMs = wholeNumberOpt('--debounce', opts.debounce, 0) ?? 500;
      const repoRoot = path.resolve(opts.repo as string);
      if (opts.json === true && opts.list !== true) throw new Error('--json is for --list only');
      if (opts.embed !== undefined && (opts.list === true || opts.link === true || opts.stop === true)) throw new Error('--embed starts a serve; it cannot be used with --list, --link or --stop');
      if (opts.stop !== true && (opts.all === true || opts.idle !== undefined || opts.yes === true)) throw new Error('--all, --idle and --yes are for --stop only');
      if (opts.stop === true && opts.list === true) throw new Error('--stop cannot be used with --list');
      if (opts.stop === true && opts.link === true) throw new Error('--stop cannot be used with --link');
      if (opts.list === true) {
        if (opts.link === true) throw new Error('--list cannot be used with --link');
        if (opts.newKey === true) throw new Error('--list cannot be used with --new-key (it starts nothing and makes no key)');
        if (port !== undefined) throw new Error('--list cannot be used with --port (every repo is listed with its own kept port)');
        const rows = await serveList({ keyFile: userFile(SERVE_KEYS_FILE) });
        if (opts.json === true) console.log(JSON.stringify({ serves: rows }, null, 2));
        else for (const line of serveListLines(rows, Date.now())) console.log(line);
        return;
      }
      if (opts.link === true) {
        if (opts.newKey === true) throw new Error('--link cannot be used with --new-key (a new key would break the links already printed)');
        for (const line of await serveLink(repoRoot, { port, keyFile: userFile(SERVE_KEYS_FILE) })) console.log(line);
        return;
      }
      if (opts.stop === true) {
        if (opts.list === true) throw new Error('--stop cannot be used with --list');
        if (opts.link === true) throw new Error('--stop cannot be used with --link');
        if (opts.newKey === true) throw new Error('--stop cannot be used with --new-key (it starts nothing and makes no key)');
        if (port !== undefined) throw new Error('--stop cannot be used with --port (each serve is stopped on its own kept port)');
        const idleHours = wholeNumberOpt('--idle', opts.idle, 1) ?? null;
        const repos = opts.all === true || idleHours !== null ? null : [repoRoot];
        const report = await stopServes({
          keyFile: userFile(SERVE_KEYS_FILE),
          repos,
          idleHours,
          yes: opts.yes === true,
          now: Date.now(),
        });
        for (const line of serveStopLines(report, Date.now())) console.log(line);
        return;
      }
      if (opts.allowHome === true) allowHomeForThisRun();
      refuseUnsafeRepo(repoRoot);   // b1351: before the port check and the build, not after "building the page data ..."
      run = await startServe(repoRoot, deps.buildCliConfig(opts), {
        port,
        embed: opts.embed as EmbedHost | undefined,
        newKey: opts.newKey === true,
        debounceMs,
        open: opts.open !== false,
        from: opts.from as string | null | undefined,
        store: opts.store as string | undefined,
        sprint: opts.sprint as string | null | undefined,
      });
    } catch (e) {
      process.exitCode = emitError(opts, 'serve', cmdError('invalid', errorText(e)));
      return;
    }
    if (run.alreadyRunning) return;   // b1032: this repo's serve runs already; nothing of ours to stop, exit 0
    let stopping = false;
    const onStop = async (): Promise<void> => {
      if (stopping) process.exit(130);
      stopping = true;
      console.log('stopping');
      await run.stop();
      process.exitCode = 0;
      setTimeout(() => process.exit(0), 2000).unref();
    };
    process.on('SIGINT', onStop);   // on, not once: a second Ctrl+C while stopping exits 130
    process.once('SIGTERM', onStop);
    void run.closed?.then(() => { if (!stopping) void onStop(); });   // b1038: POST /api/shutdown closes the server; same onStop as Ctrl+C
  });
}
