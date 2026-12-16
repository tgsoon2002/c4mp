// The live serve child process (E12b): parse its output, start it, stop it, ask about a running one. Pure of `vscode`.
// The link carries a key: it is never logged (the log gets `#t=<hidden>`).
import { spawn as nodeSpawn } from 'child_process';
import * as http from 'http';
import type { ChildProcess } from 'child_process';
import type { C4mpCommand } from './c4mpBinary';
import { runC4mp } from './runC4mp';
import type { SpawnFn } from './runC4mp';

const URL_LINE = /^c4mp serve: (http:\/\/127\.0\.0\.1:(\d{2,5})\/#t=[A-Za-z0-9_-]{43})$/;
const LINK = /^http:\/\/127\.0\.0\.1:(\d{2,5})\/#t=[A-Za-z0-9_-]{43}$/;

/** The exact `c4mp serve: <url>` line only; port 1-65535; a key that is not 43 base64url characters -> null. */
export function parseServeUrl(line: string): { url: string; port: number } | null {
  const m = URL_LINE.exec(line.replace(/\r?\n$/, ''));
  if (!m) return null;
  const port = Number(m[2]);
  return port >= 1 && port <= 65535 ? { url: m[1], port } : null;
}

/** `serve --link` stdout: `<link>\nrunning|not running`, or `no link yet: run c4mp serve once`. */
export function parseServeLink(text: string): { link: string | null; running: boolean } {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  const link = lines[0];
  if (!link || !LINK.test(link)) return { link: null, running: false };
  const port = Number(LINK.exec(link)?.[1]);
  if (port < 1 || port > 65535) return { link: null, running: false };
  return { link, running: (lines[1] ?? '').startsWith('running') };
}

/** The port and key of a link, or null. */
export function splitLink(link: string): { port: number; key: string } | null {
  const m = /^http:\/\/127\.0\.0\.1:(\d{2,5})\/#t=([A-Za-z0-9_-]{43})$/.exec(link);
  return m ? { port: Number(m[1]), key: m[2] } : null;
}

/** The link without its key, for the log. */
export function hideKey(text: string): string {
  return text.replace(/#t=[A-Za-z0-9_-]+/g, '#t=<hidden>');
}

/** The `/api/status` body of a running serve: is it embedded for VS Code? Anything else (old serve, bad JSON) is false. */
export function parseServeStatus(body: string): { embedded: boolean } {
  try {
    const j = JSON.parse(body) as { embed?: unknown };
    return { embedded: j.embed === 'vscode' };
  } catch {
    return { embedded: false };
  }
}

/** What to do for a start request given what `serve --link` and `/api/status` said. */
export type AdoptDecision = { kind: 'spawn' } | { kind: 'adopt'; link: string; port: number } | { kind: 'refuse'; link: string; port: number };

export function adoptDecision(info: { link: string | null; running: boolean }, embedded: boolean): AdoptDecision {
  if (!info.running || info.link === null) return { kind: 'spawn' };
  const parts = splitLink(info.link);
  if (!parts) return { kind: 'spawn' };
  return embedded ? { kind: 'adopt', link: info.link, port: parts.port } : { kind: 'refuse', link: info.link, port: parts.port };
}

/** argv after the c4mp command for a VS Code serve. port null = the port c4mp keeps for this repo. */
export function serveArgv(repo: string, port: number | null, extraArgs: string[]): string[] {
  const a = ['serve', '--repo', repo, '--no-open', '--embed', 'vscode'];
  if (port !== null) a.push('--port', String(port));
  return [...a, ...extraArgs];
}

export type ServeStartErrorKind = 'port-in-use' | 'timeout' | 'failed';

export class ServeStartError extends Error {
  constructor(public readonly kind: ServeStartErrorKind, message: string) {
    super(message);
    this.name = 'ServeStartError';
  }
}

export interface ServeProcess {
  url: string;
  port: number;
  stop(): Promise<void>;
  onExit(fn: (code: number | null) => void): void;
}

export interface StartServeOptions {
  /** null = no --port (the kept port). */
  port: number | null;
  extraArgs: string[];
  spawn?: SpawnFn;
  timeoutMs: number;
  /** Where stderr lines and the hidden-key URL line go. */
  log?: (line: string) => void;
  /** Wait after SIGTERM before SIGKILL. Default 3000. */
  killAfterMs?: number;
}

export function startServe(cmd: C4mpCommand, repo: string, opts: StartServeOptions): Promise<ServeProcess> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.C4MP_DEBUG;
    const spawnFn: SpawnFn = opts.spawn ?? ((c, a, o) => nodeSpawn(c, a, { cwd: o.cwd, env: o.env, shell: false }));
    const child: ChildProcess = spawnFn(cmd.command, [...cmd.args, ...serveArgv(repo, opts.port, opts.extraArgs)], { cwd: repo, env });
    const log = opts.log ?? ((): void => undefined);
    const exitFns: ((code: number | null) => void)[] = [];
    let exited = false;
    let exitCode: number | null = null;
    let settled = false;
    let buf = '';
    const errLines: string[] = [];

    const waitExit = (ms: number): Promise<boolean> =>
      new Promise((res) => {
        if (exited) return res(true);
        const t = setTimeout(() => res(exited), ms);
        exitFns.push(() => {
          clearTimeout(t);
          res(true);
        });
      });
    const stop = async (): Promise<void> => {
      if (exited) return;
      child.kill('SIGTERM');
      if (await waitExit(opts.killAfterMs ?? 3000)) return;
      child.kill('SIGKILL');
      await waitExit(2000);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void stop();
      reject(new ServeStartError('timeout', 'The serve did not start in time.'));
    }, opts.timeoutMs);

    const fail = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const inUse = errLines.find((l) => /in use/i.test(l));
      const first = inUse ?? errLines.find((l) => l.trim() !== '') ?? `c4mp serve exited (exit ${String(exitCode)}) before it printed its link.`;
      reject(new ServeStartError(inUse ? 'port-in-use' : 'failed', hideKey(first)));
    };

    child.stdout?.on('data', (b: Buffer | string) => {
      if (settled) return;
      buf += b.toString();
      let nl = buf.indexOf('\n');
      while (nl >= 0 && !settled) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        const p = parseServeUrl(line);
        if (p) {
          settled = true;
          clearTimeout(timer);
          log(`c4mp serve: http://127.0.0.1:${p.port}/#t=<hidden>`);
          resolve({
            url: p.url,
            port: p.port,
            stop,
            onExit: (fn) => {
              if (exited) fn(exitCode);
              else exitFns.push(fn);
            },
          });
          return;
        }
        nl = buf.indexOf('\n');
      }
      if (buf.length > 65536) buf = '';
    });
    let errBuf = '';
    child.stderr?.on('data', (b: Buffer | string) => {
      errBuf += b.toString();
      const parts = errBuf.split(/\r?\n/);
      errBuf = parts.pop() ?? '';
      for (const l of parts) {
        if (l.trim() === '') continue;
        errLines.push(l);
        log(hideKey(l));
      }
    });
    child.on('error', (e) => {
      exited = true;
      errLines.push(e.message);
      fail();
      for (const fn of exitFns.splice(0)) fn(null);
    });
    child.on('exit', (code) => {
      exited = true;
      exitCode = code;
      if (errBuf.trim() !== '') errLines.push(errBuf);
      fail();
      for (const fn of exitFns.splice(0)) fn(code);
    });
  });
}

/** Runs `c4mp serve --link --repo <repo>` and parses it. A failing c4mp counts as nothing running. */
export async function serveLinkInfo(cmd: C4mpCommand, repo: string, run: typeof runC4mp = runC4mp): Promise<{ link: string | null; running: boolean }> {
  try {
    const r = await run(cmd, ['serve', '--link', '--repo', repo], { cwd: repo, timeoutMs: 15000 });
    return r.code === 0 ? parseServeLink(r.stdout) : { link: null, running: false };
  } catch {
    return { link: null, running: false };
  }
}

/** GET /api/status with the key (header X-C4PM-Token). Is that serve embedded for VS Code? Errors mean false. */
export function probeEmbedded(link: string, timeoutMs = 3000): Promise<boolean> {
  const parts = splitLink(link);
  if (!parts) return Promise.resolve(false);
  return new Promise((resolve) => {
    const req = http.get({ agent: false, host: '127.0.0.1', port: parts.port, path: '/api/status', headers: { 'X-C4PM-Token': parts.key }, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d: string) => (body += d));
      res.on('end', () => resolve(res.statusCode === 200 && parseServeStatus(body).embedded));
      res.on('error', () => resolve(false));
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}
