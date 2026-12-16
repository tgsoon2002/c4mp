// Runs the c4mp program as a child process. No shell; args are an array. Pure of `vscode`.
import { spawn as nodeSpawn } from 'child_process';
import type { ChildProcess } from 'child_process';
import type { C4mpCommand } from './c4mpBinary';

export type SpawnFn = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcess;

export interface RunOptions {
  cwd: string;
  timeoutMs: number;
  spawn?: SpawnFn;
  signal?: AbortSignal;
  /** The c4mp.extraArgs setting (--lang, --ignore ...), appended after args. The caller leaves it out for commands that do not scan. */
  extraArgs?: string[];
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

const MAX_STDOUT = 16 * 1024 * 1024;

export function runC4mp(cmd: C4mpCommand, args: string[], opts: RunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.C4MP_DEBUG;
    const spawnFn: SpawnFn = opts.spawn ?? ((c, a, o) => nodeSpawn(c, a, { cwd: o.cwd, env: o.env, shell: false }));
    const child = spawnFn(cmd.command, [...cmd.args, ...args, ...(opts.extraArgs ?? [])], { cwd: opts.cwd, env });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(() => reject(new Error(`c4mp ${args[0] ?? ''} timed out after ${Math.round(opts.timeoutMs / 1000)} s`)));
    }, opts.timeoutMs);
    const onAbort = (): void => {
      child.kill();
      finish(() => reject(new Error(`c4mp ${args[0] ?? ''} was cancelled`)));
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort);
    }
    child.stdout?.on('data', (b: Buffer) => {
      size += b.length;
      if (size > MAX_STDOUT) {
        child.kill();
        finish(() => reject(new Error('output too large')));
        return;
      }
      out.push(b);
    });
    child.stderr?.on('data', (b: Buffer) => err.push(b));
    child.on('error', (e) => finish(() => reject(e)));
    child.on('close', (code) =>
      finish(() => resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') })),
    );
  });
}

/** Lines c4mp writes to stderr beside its answer: noteOnce (src/env.ts), log tags, a skipped language ("the next release" is 0.12.0's wording). They never say why a run failed. */
const NOTICE = /^(note|warning): |^\[|moves to a language pack in (?:a later|the next) release|is now .* command keeps working|^c4mp .*: language '.*' skipped: /;

/**
 * The one line that says why a c4mp run failed: the error line of stderr, else the first stderr line that is no notice,
 * else the first stdout line (`plan show` and others write their reason there), else the notice, else `fallback`.
 */
export function failureLine(r: { stdout?: string; stderr: string }, fallback = 'c4mp failed'): string {
  const lines = (s: string): string[] => s.split(/\r?\n/).filter((l) => l.trim() !== '');
  const err = lines(r.stderr);
  return err.find((l) => /^\s*\w*error: /i.test(l)) ?? err.find((l) => !NOTICE.test(l.trim())) ?? lines(r.stdout ?? '')[0] ?? err[0] ?? fallback;
}

const MAX_LOGGED_STDOUT = 4000;

/** What the output log shows of a failed run: stderr, and stdout too when the reason is there (cut when very long). Never empty. */
export function failureLog(r: { stdout: string; stderr: string }): string {
  const why = failureLine(r);
  if (r.stderr.includes(why)) return r.stderr.trim();
  return [r.stderr.trim(), r.stdout.trim().slice(0, MAX_LOGGED_STDOUT)].filter((s) => s !== '').join('\n') || why;
}
