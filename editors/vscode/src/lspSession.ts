// One `c4mp lsp` child process and the LSP client over its stdio. Pure of `vscode` (jest runs it against the real server).
import { spawn as nodeSpawn } from 'child_process';
import type { ChildProcess } from 'child_process';
import { createLspClient } from '../../../src/lsp/client';
import type { LspClient } from '../../../src/lsp/client';
import { checkVersion, MIN_C4MP } from './c4mpBinary';
import type { C4mpCommand } from './c4mpBinary';
import type { SpawnFn } from './runC4mp';
import type { DiagnosticItem } from './problemsStore';

export type { DiagnosticItem } from './problemsStore';

export interface CheckCounts {
  total: number;
  critical: number;
  warning: number;
  info: number;
  ms: number;
}

export interface LspSessionOptions {
  cmd: C4mpCommand;
  repo: string;
  extraArgs: string[];
  spawn?: SpawnFn;
  onDiagnostics(uri: string, items: DiagnosticItem[]): void;
  onLog(line: string): void;
  onExit(code: number | null, willRestart: boolean): void;
  /** Test hooks: the time-out of `initialize` (default 20 000 ms), the clock, the time-out of `check()` (default 60 000 ms). */
  initTimeoutMs?: number;
  now?: () => number;
  checkTimeoutMs?: number;
  restartDelaysMs?: number[];
}

export interface LspSession {
  didSave(uri: string): void;
  check(): Promise<CheckCounts>;
  stop(): Promise<void>;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** publishDiagnostics params -> items, or null when any part of the shape is wrong. */
export function toDiagnosticItems(params: unknown): { uri: string; items: DiagnosticItem[] } | null {
  if (!isObj(params) || typeof params.uri !== 'string' || params.uri === '' || !Array.isArray(params.diagnostics)) return null;
  const items: DiagnosticItem[] = [];
  for (const d of params.diagnostics as unknown[]) {
    if (!isObj(d) || !isObj(d.range) || !isObj(d.range.start) || !isObj(d.range.end)) return null;
    const { start, end } = d.range;
    if (!num(start.line) || !num(start.character) || !num(end.line) || !num(end.character)) return null;
    if (d.severity !== 1 && d.severity !== 2 && d.severity !== 3) return null;
    if (typeof d.message !== 'string') return null;
    const data = isObj(d.data) ? d.data : {};
    items.push({
      line: start.line,
      character: start.character,
      endLine: end.line,
      endCharacter: end.character,
      severity: d.severity,
      code: typeof d.code === 'string' || typeof d.code === 'number' ? String(d.code) : '',
      message: d.message,
      id: typeof data.id === 'string' ? data.id : '',
    });
  }
  return { uri: params.uri, items };
}

export const RESTART_WINDOW_MS = 300_000;
export const RESTART_MAX = 3;
const DELAYS = [1000, 3000, 10000];

/** `history` = times of the earlier unexpected exits. Max 3 restarts in 5 minutes; delays 1 s, 3 s, 10 s. */
export function restartPolicy(history: number[], now: number, delays: number[] = DELAYS): { restart: boolean; delayMs: number } {
  const recent = history.filter((t) => now - t < RESTART_WINDOW_MS).length;
  if (recent >= RESTART_MAX) return { restart: false, delayMs: 0 };
  return { restart: true, delayMs: delays[recent] ?? delays[delays.length - 1] };
}

function toCounts(v: unknown): CheckCounts {
  if (!isObj(v) || !num(v.total) || !num(v.critical) || !num(v.warning) || !num(v.info) || !num(v.ms)) throw new Error('c4mp.check answered with unexpected counts');
  return { total: v.total, critical: v.critical, warning: v.warning, info: v.info, ms: v.ms };
}

interface Live {
  child: ChildProcess;
  client: LspClient;
  ready: boolean;
  exited: Promise<number | null>;
}

export function startLspSession(opts: LspSessionOptions): LspSession {
  const now = opts.now ?? Date.now;
  const spawnFn: SpawnFn = opts.spawn ?? ((c, a, o) => nodeSpawn(c, a, { cwd: o.cwd, env: o.env, shell: false, stdio: ['pipe', 'pipe', 'pipe'] }));
  const args = [...opts.cmd.args, 'lsp', '--repo', opts.repo, '--min-severity', 'info', ...opts.extraArgs];
  let stopping = false;
  let live: Live | null = null;
  const deaths: number[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let readyP: Promise<boolean> = Promise.resolve(false);

  function launch(): Promise<boolean> {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.C4MP_DEBUG;
    const child = spawnFn(opts.cmd.command, args, { cwd: opts.repo, env });
    const client = createLspClient(child.stdout!, child.stdin!, {
      onNotification(method, params) {
        if (method === 'textDocument/publishDiagnostics') {
          const r = toDiagnosticItems(params);
          if (r) opts.onDiagnostics(r.uri, r.items);
          else opts.onLog('c4mp lsp: dropped a publishDiagnostics with a bad shape');
        } else if (method === 'window/logMessage' && isObj(params) && typeof params.message === 'string') opts.onLog(params.message);
      },
      onError: (e) => opts.onLog(`c4mp lsp: ${e.message}`),
    });
    const me: Live = { child, client, ready: false, exited: new Promise((res) => child.once('close', (code) => res(code))) };
    live = me;
    child.stdin?.on('error', () => undefined);
    child.stderr?.on('data', (b: Buffer) => {
      for (const l of b.toString('utf8').split(/\r?\n/)) if (l !== '') opts.onLog(l);
    });
    child.on('error', (e) => opts.onLog(`c4mp lsp: ${e.message}`));
    void me.exited.then((code) => {
      client.close();
      if (stopping || live !== me || !me.ready) return;   // before initialize completes, begin() owns the retry
      const t = now();
      const policy = restartPolicy(deaths, t, opts.restartDelaysMs);
      deaths.push(t);
      opts.onExit(code, policy.restart);
      if (policy.restart) {
        timer = setTimeout(() => {
          timer = null;
          if (!stopping) readyP = begin();
        }, policy.delayMs);
      }
    });
    return client
      .request('initialize', { processId: process.pid, rootUri: null, capabilities: {} }, opts.initTimeoutMs ?? 20000)
      .then((res) => {
        const info = isObj(res) && isObj(res.serverInfo) ? res.serverInfo : {};
        const v = checkVersion(typeof info.version === 'string' ? info.version : '', MIN_C4MP);
        if (!v.ok) opts.onLog(`c4mp ${v.version ?? '?'} is older than the ${MIN_C4MP} this extension needs; the language server may miss features.`);
        client.notify('initialized', {});
        me.ready = true;
        return true;
      })
      .catch((e: unknown) => {
        opts.onLog(`c4mp lsp: initialize failed: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      });
  }

  /** Kills the current child without the restart logic. */
  async function kill(): Promise<void> {
    const l = live;
    live = null;
    if (!l) return;
    l.client.close();
    l.child.kill();
    await l.exited;
  }

  async function begin(): Promise<boolean> {
    if (await launch()) return true;
    await kill();
    if (stopping) return false;
    opts.onLog('c4mp lsp: retrying once');
    if (await launch()) return true;
    await kill();
    opts.onLog('C4MP language server did not start. Show log');
    return false;
  }

  readyP = begin();

  return {
    didSave(uri) {
      if (live?.ready) live.client.notify('textDocument/didSave', { textDocument: { uri } });
    },
    async check() {
      if (!(await readyP) || !live) throw new Error('The C4MP language server is not running.');
      return toCounts(await live.client.request('workspace/executeCommand', { command: 'c4mp.check' }, opts.checkTimeoutMs ?? 60000));
    },
    async stop() {
      stopping = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await readyP.catch(() => false);
      const l = live;
      if (!l) return;
      const forced = setTimeout(() => l.child.kill(), 2000);
      try {
        if (l.ready) {
          await l.client.request('shutdown', null, 2000);
          l.client.notify('exit', null);
        } else l.child.kill();
      } catch {
        l.child.kill();
      }
      await l.exited;
      clearTimeout(forced);
      live = null;
    },
  };
}
