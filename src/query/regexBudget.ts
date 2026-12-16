import { Worker } from 'worker_threads';
import { QueryError } from './errors';

/**
 * b734: a user- or AI-supplied regex runs in a worker thread with a time budget, so a catastrophic pattern
 * (`(a+)+$` on a long line of `a`s) can never hang the CLI or block the MCP server's event loop. JavaScript has no way
 * to stop a RegExp from inside its own thread; terminating the worker does stop it.
 *
 * The budget is per batch of text handed to matchLines (search sends at most REGEX_BATCH_BYTES at a time), so a big
 * repo searched with a normal pattern never runs out of it, while one bad line fails the call within the budget.
 */
export const REGEX_BUDGET_MS = 5000;
/** Environment variable that replaces REGEX_BUDGET_MS (a whole number of ms, at least 1); anything else is ignored. */
export const REGEX_BUDGET_ENV = 'C4MP_REGEX_BUDGET_MS';

/** The budget in force: C4MP_REGEX_BUDGET_MS when it is a whole number >= 1, else REGEX_BUDGET_MS. */
export function regexBudgetMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[REGEX_BUDGET_ENV];
  const n = raw !== undefined && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  return Number.isSafeInteger(n) && n >= 1 ? n : REGEX_BUDGET_MS;
}
/** Most text (UTF-16 code units) sent to the worker in one batch. */
export const REGEX_BATCH_BYTES = 8 * 1024 * 1024;

/** The message of the refusal: stable, the guide quotes it. */
export function regexTooSlowMessage(budgetMs: number): string {
  return `regex took too long (over ${budgetMs} ms); simplify it`;
}

// Plain JS run with eval: no module to resolve, so the same code works from dist, ts-node and jest. Each message is an
// array of texts (lines already normalized to \n or \r\n); the answer is, per text, the 0-based indexes of the lines
// the pattern matches (same split as search.ts).
const WORKER_SOURCE = `
const { parentPort, workerData } = require('worker_threads');
const re = new RegExp(workerData.source, workerData.flags);
parentPort.on('message', (texts) => {
  const out = [];
  for (const text of texts) {
    const lines = text.split(/\\r?\\n/);
    const hits = [];
    for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) hits.push(i);
    out.push(hits);
  }
  parentPort.postMessage(out);
});
`;

export interface RegexMatcher {
  /** Per text, the indexes of the matching lines. Rejects with QueryError invalid when the batch runs over the budget. */
  matchLines(texts: string[]): Promise<number[][]>;
  /** Stops the worker; safe to call more than once. */
  close(): void;
}

/** b1179: the refusal of a regex search whose request was cancelled (an MCP client sends notifications/cancelled). */
export const REGEX_CANCELLED_MESSAGE = 'search cancelled';

/** b1180: most regex searches matching at once in one process (one worker each). */
export const REGEX_MAX_RUNNING = 2;
/** b1180: most regex searches waiting for a free worker; one more fails at once (regexBusyMessage). */
export const REGEX_MAX_WAITING = 8;

/** b1180: the refusal when REGEX_MAX_RUNNING searches run and REGEX_MAX_WAITING wait. */
export function regexBusyMessage(): string {
  return `too many regex searches at once (${REGEX_MAX_RUNNING} running, ${REGEX_MAX_WAITING} waiting); try again when one ends`;
}

let regexRunning = 0;
const regexWaiting: { start: () => void; cancel: () => void }[] = [];

/** b1180: regex searches running and waiting now (tests). */
export function regexSlots(): { running: number; waiting: number } {
  return { running: regexRunning, waiting: regexWaiting.length };
}

/**
 * b1180: a place for one regex search (its worker). Resolves with the release function (idempotent) when fewer than
 * REGEX_MAX_RUNNING run; else waits in line, first come first served. Rejects with QueryError invalid when
 * REGEX_MAX_WAITING already wait (regexBusyMessage), and (b1179) when `signal` aborts before the place is given
 * (REGEX_CANCELLED_MESSAGE; the search leaves the line).
 */
export function acquireRegexSlot(signal?: AbortSignal): Promise<() => void> {
  const cancelled = (): QueryError => new QueryError('invalid', REGEX_CANCELLED_MESSAGE);
  if (signal?.aborted) return Promise.reject(cancelled());
  const releaser = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      regexRunning--;
      const next = regexWaiting.shift();
      if (next) next.start();
    };
  };
  if (regexRunning < REGEX_MAX_RUNNING) {
    regexRunning++;
    return Promise.resolve(releaser());
  }
  if (regexWaiting.length >= REGEX_MAX_WAITING) return Promise.reject(new QueryError('invalid', regexBusyMessage()));
  return new Promise<() => void>((resolve, reject) => {
    const entry = {
      start: (): void => {
        signal?.removeEventListener('abort', entry.cancel);
        regexRunning++;
        resolve(releaser());
      },
      cancel: (): void => {
        const i = regexWaiting.indexOf(entry);
        if (i >= 0) regexWaiting.splice(i, 1);
        reject(cancelled());
      },
    };
    regexWaiting.push(entry);
    signal?.addEventListener('abort', entry.cancel, { once: true });
  });
}

/**
 * Starts the worker for one search. `flags` must not hold g or y (test() would keep state between lines). The pattern
 * must already compile (the caller reports a bad regex itself). The worker is unref'd: an idle matcher never keeps the
 * process alive, only a pending matchLines does. b1179: aborting `signal` terminates the worker and fails the matcher
 * (QueryError invalid REGEX_CANCELLED_MESSAGE); an already aborted signal throws it before any worker starts.
 */
export function startRegexMatcher(source: string, flags: string, budgetMs: number = regexBudgetMs(), signal?: AbortSignal): RegexMatcher {
  if (signal?.aborted) throw new QueryError('invalid', REGEX_CANCELLED_MESSAGE);
  let worker: Worker | null = new Worker(WORKER_SOURCE, { eval: true, workerData: { source, flags } });
  worker.unref();
  let failure: Error | null = null;
  let pending: { resolve: (v: number[][]) => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | null = null;

  const settle = (fn: (p: NonNullable<typeof pending>) => void): void => {
    const p = pending;
    pending = null;
    if (!p) return;
    clearTimeout(p.timer);
    worker?.unref();
    fn(p);
  };
  const close = (): void => {
    const w = worker;
    worker = null;
    signal?.removeEventListener('abort', onAbort);
    if (w) void w.terminate();
  };
  const fail = (e: Error): void => {
    failure = failure ?? e;
    close();
    settle((p) => p.reject(e));
  };
  // b1179: a cancelled request stops its worker at once (a running match included) instead of at the budget's end.
  function onAbort(): void {
    fail(new QueryError('invalid', REGEX_CANCELLED_MESSAGE));
  }
  signal?.addEventListener('abort', onAbort, { once: true });
  worker.on('message', (out: number[][]) => settle((p) => p.resolve(out)));
  worker.on('error', (e) => fail(e));
  worker.on('exit', (code) => {
    if (worker) fail(new Error(`regex worker stopped (exit code ${code})`));
  });

  return {
    matchLines(texts: string[]): Promise<number[][]> {
      if (failure) return Promise.reject(failure);
      if (!worker) return Promise.reject(new Error('regex matcher is closed'));
      if (pending) return Promise.reject(new Error('regex matcher is busy'));
      const w = worker;
      return new Promise<number[][]>((resolve, reject) => {
        const timer = setTimeout(() => fail(new QueryError('invalid', regexTooSlowMessage(budgetMs))), budgetMs);
        pending = { resolve, reject, timer };
        w.ref();
        w.postMessage(texts);
      });
    },
    close,
  };
}
