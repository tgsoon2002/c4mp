import * as fs from 'fs';
import * as path from 'path';
import { acquireFileLock, LockBusyError } from './fileLock';
import { readEnv } from '../env';
import { CMD_NAME } from '../constants';

/**
 * b714, b715, b1111: the ONE write lock of a project. Every write of the project's plan files and board file runs while
 * holding `<projectDir>/write.lock` (next to plan/ and board/; it exists only while a write runs, and one left by a
 * killed writer is taken over and removed by the next write): the CLI from before its action reads anything until after it wrote (bin/cli.ts, write commands only), the guarded
 * writers (commitPlanEdit, applyBoardWrite, plan generate, plan ids/remove, sim writes) around their check-then-write,
 * the serve write routes and the MCP write tools around one request. So a second writer waits, then reads what the
 * first one wrote, instead of losing it or interleaving with it. Read-only commands never take it.
 *
 * The lock file holds `<pid> <time ms>` (withFileLock / acquireFileLock): a lock whose pid is dead is taken over at once,
 * one older than 30 min too. Re-entrant inside one process (a count per lock file): the guarded writer inside a CLI
 * command that already holds it does not wait for itself. A project folder that does not exist yet is
 * made first and locked the same way (b1178: else two first writes of a new repo both ran unlocked and one was lost).
 */

export const WRITE_LOCK_NAME = 'write.lock';

/** Default bounded wait (seconds); C4MP_WRITE_WAIT=<seconds> changes it. */
export const DEFAULT_WRITE_WAIT_S = 60;

/** The write lock stayed held by another live c4mp for the whole wait. `code` is 'EWRITEBUSY'. */
export class WriteLockBusyError extends Error {
  readonly code = 'EWRITEBUSY';
  constructor(
    readonly lockFile: string,
    readonly holderPid: number | null,
    readonly waitedMs: number,
  ) {
    super(
      `another ${CMD_NAME} write is running (${holderPid === null ? 'unknown holder' : `pid ${holderPid}`}); ` +
        `gave up after ${Math.round(waitedMs / 1000)}s, nothing was written. Run the command again when it is done ` +
        `(if no ${CMD_NAME} is running, remove ${lockFile})`,
    );
    this.name = 'WriteLockBusyError';
  }
}

export interface WriteLockOptions {
  /** Bounded wait in ms; default C4MP_WRITE_WAIT seconds, else 60 s. */
  waitMs?: number;
  /** Where the "waiting..." line goes; default stderr. */
  onWait?: (line: string) => void;
}

/** Lock files this process holds, with how many nested takers hold each. */
const held = new Map<string, { depth: number; release: () => void }>();

/** `<projectDir>/write.lock`. */
export function writeLockFileOf(projectDir: string): string {
  return path.join(projectDir, WRITE_LOCK_NAME);
}

/** The bounded wait: C4MP_WRITE_WAIT (seconds, a number >= 0), else DEFAULT_WRITE_WAIT_S. */
export function writeWaitMs(): number {
  const raw = readEnv('WRITE_WAIT');
  const s = raw === undefined ? NaN : Number(raw);
  return (Number.isFinite(s) && s >= 0 ? s : DEFAULT_WRITE_WAIT_S) * 1000;
}

/** The line printed once while waiting: `another c4mp write is running (pid N, since T); waiting...`. */
export function waitingLine(holder: { pid: number; time: number } | null): string {
  const who = holder === null ? 'unknown holder' : `pid ${holder.pid}, since ${new Date(holder.time).toISOString()}`;
  return `another ${CMD_NAME} write is running (${who}); waiting...`;
}

/**
 * Take the write lock of `projectDir` and return its release (call it once; later calls do nothing). Waits up to the
 * bounded wait while another live process holds it (one waiting line), then throws WriteLockBusyError. Already held by
 * this process: counted, returns at once.
 */
export function acquireProjectWriteLock(projectDir: string, opts: WriteLockOptions = {}): () => void {
  const lockFile = writeLockFileOf(path.resolve(projectDir));
  const mine = held.get(lockFile);
  if (mine) {
    mine.depth++;
    return releaseOnce(lockFile);
  }
  const onWait = opts.onWait ?? ((line: string) => { process.stderr.write(line + '\n'); });
  let release: () => void;
  try {
    // b1178: the very first write of a new project makes its folder here, so it is locked like every later write
    // (else two first writes both run unlocked and one is lost). mkdir -p of the same folder by two writers is safe.
    fs.mkdirSync(projectDir, { recursive: true });
    release = acquireFileLock(lockFile, { waitMs: opts.waitMs ?? writeWaitMs(), pollMs: 25, onWait: holder => onWait(waitingLine(holder)) });
  } catch (err) {
    if (err instanceof LockBusyError) throw new WriteLockBusyError(lockFile, err.holderPid, waitedOf(err));
    // A project folder c4mp may not write (read-only, no permission): no other c4mp can write there either, so go
    // on unlocked and let the write itself report the file it cannot write (b723 messages stay as they are).
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return () => undefined;
    throw err;
  }
  held.set(lockFile, { depth: 1, release });
  return releaseOnce(lockFile);
}

/** Run `fn` holding the write lock of `projectDir` (null: no project, run without). Returns what `fn` returns. */
export function withProjectWriteLock<T>(projectDir: string | null | undefined, fn: () => T, opts: WriteLockOptions = {}): T {
  if (!projectDir) return fn();
  const release = acquireProjectWriteLock(projectDir, opts);
  try {
    return fn();
  } finally {
    release();
  }
}

/** Release every write lock this process holds (process exit). */
export function releaseAllWriteLocks(): void {
  for (const [file, h] of [...held]) {
    held.delete(file);
    h.release();
  }
}

/** Whether this process holds the write lock of `projectDir` (tests). */
export function holdsProjectWriteLock(projectDir: string): boolean {
  return held.has(writeLockFileOf(path.resolve(projectDir)));
}

function releaseOnce(lockFile: string): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const h = held.get(lockFile);
    if (!h) return;
    h.depth--;
    if (h.depth > 0) return;
    held.delete(lockFile);
    h.release();
  };
}

/** How long LockBusyError waited (its message says it; the class keeps no field for it). */
function waitedOf(err: LockBusyError): number {
  const m = /waited (\d+) ms/.exec(err.message);
  return m ? Number(m[1]) : 0;
}

/**
 * The serve write routes (b714): wait for the write lock without blocking the server (its page reads, rebuilds and
 * other requests go on): try at once, then every 50 ms until the bounded wait, then WriteLockBusyError. Resolves to the
 * release; the caller runs its synchronous write and releases without an await in between.
 */
export async function acquireProjectWriteLockAsync(projectDir: string, opts: { waitMs?: number } = {}): Promise<() => void> {
  const waitMs = opts.waitMs ?? writeWaitMs();
  const start = Date.now();
  for (;;) {
    try {
      return acquireProjectWriteLock(projectDir, { waitMs: 0, onWait: () => undefined });
    } catch (err) {
      if (!(err instanceof WriteLockBusyError)) throw err;
      const waited = Date.now() - start;
      if (waited >= waitMs) throw new WriteLockBusyError(err.lockFile, err.holderPid, waited);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
}
