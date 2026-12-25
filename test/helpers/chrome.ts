import * as fs from 'fs';
import { execFileSync } from 'child_process';

// Shared headless-Chrome runner for the real-browser tests.
//
// Why a wrapper: execFileSync's timeout error is created with `err.error = err` (circular), and
// jest-worker JSON.stringify()s a failing suite's error, so a timeout under load surfaced as
// "Converting circular structure to JSON" instead of a readable failure. runChrome rethrows a
// plain Error (no cause, no extra props) so failures stay failures with a clear message.

// b924: one finder (scripts/find-browser.js, also used by scripts/cdp-page.js). These tests use --dump-dom / --screenshot /
// --virtual-time-budget, proven only on env CHROME, Chrome, Chrome for Testing, Chromium and the Playwright shell (dumpDom: true):
// on a Mac with only Brave or Edge they skip. cdp-page.js asks for any kind.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { findBrowser } = require('../../scripts/find-browser.js') as { findBrowser(o?: { dumpDom?: boolean }): string | null };   // no option = any kind
/** Path of the browser, or '' when none is installed (so fs.existsSync(CHROME) stays false). */
export const CHROME: string = findBrowser({ dumpDom: true }) ?? '';
export const chromeInstalled = CHROME !== '' && fs.existsSync(CHROME);
/** Any Chrome-like browser (Brave and Edge too) for the tests that only use the DevTools protocol (cdp-page, serve-chrome, media scripts). */
export const CDP_CHROME: string = findBrowser() ?? '';
export const cdpChromeInstalled = CDP_CHROME !== '' && fs.existsSync(CDP_CHROME);

export interface RunChromeOpts {
  /** Binary to run (default: CHROME). Mainly for the helper's own unit test. */
  bin?: string;
  /** Per-attempt timeout in ms (default 60000). */
  timeout?: number;
  /** Retry once when the first attempt hit the timeout (default true). Other errors never retry. */
  retryOnTimeout?: boolean;
}

function attempt(bin: string, args: string[], timeout: number): string {
  return execFileSync(bin, args, {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], timeout, killSignal: 'SIGKILL',
  });
}

export interface RunChromeDomOpts extends RunChromeOpts {
  /** Text the dumped DOM must contain (default: the measurement element the tests write, `<pre id="__m">`). */
  marker?: string;
  /** Extra attempts when the marker is missing (default 2). */
  retries?: number;
}

/**
 * b1323: `--dump-dom` of a page whose script writes its result into `<pre id="__m">` after a timer. Under load Chrome can
 * dump the DOM before that script ran (the marker is missing: a random case failed with "measurement element not found").
 * The run is synchronous (execFileSync), so it cannot wait on the page; instead, while the marker is missing, run again
 * with `--virtual-time-budget` doubled each time (more virtual time before the dump). Returns the first DOM holding the
 * marker, or the last DOM so the caller's own "not found" error still reports a real failure (a page that never writes it).
 */
export function runChromeDom(args: string[], opts: RunChromeDomOpts = {}): string {
  const marker = opts.marker ?? '<pre id="__m">';
  const retries = opts.retries ?? 2;
  let dom = '';
  for (let n = 0; n <= retries; n++) {
    const scaled = args.map(a => {
      const m = /^--virtual-time-budget=(\d+)$/.exec(a);
      return m ? `--virtual-time-budget=${Number(m[1]) * 2 ** n}` : a;
    });
    try {
      dom = runChrome(scaled, opts);
    } catch (e: any) {
      // b1327: Chrome itself died under load (non-zero exit such as 2, or a signal): same retry cap as a missing marker.
      // A timeout is already retried once inside runChrome; anything else is not a Chrome crash and fails at once.
      const crash = /^chrome failed: (exit \d+|SIG[A-Z0-9]+)/.exec(String(e?.message ?? ''));
      if (!crash || n >= retries) throw e;
      // eslint-disable-next-line no-console
      console.warn(`chrome crashed (${crash[1]}; machine loaded?); retrying`);
      continue;
    }
    if (dom.includes(marker)) return dom;
    if (n < retries) {
      // eslint-disable-next-line no-console
      console.warn(`chrome dumped the DOM without ${marker} (machine loaded?); retrying with a larger time budget`);
    }
  }
  return dom;
}

export function runChrome(args: string[], opts: RunChromeOpts = {}): string {
  const bin = opts.bin ?? CHROME;
  const timeout = opts.timeout ?? 60000;
  const retry = opts.retryOnTimeout ?? true;
  const started = Date.now();
  for (let n = 1; ; n++) {
    try {
      return attempt(bin, args, timeout);
    } catch (e: any) {
      const code = e?.code ?? e?.signal ?? (e?.status != null ? `exit ${e.status}` : 'unknown');
      if (code === 'ETIMEDOUT' && retry && n === 1) {
        // eslint-disable-next-line no-console
        console.warn(`chrome timed out after ${timeout}ms (machine loaded?); retrying once`);
        continue;
      }
      const stderr = String(e?.stderr ?? '').split('\n').slice(0, 5).join(' | ').trim();
      const detail = code === 'ETIMEDOUT' ? `timeout (ETIMEDOUT)` : String(code);
      throw new Error(`chrome failed: ${detail} after ${Date.now() - started}ms (${n} attempt${n > 1 ? 's' : ''}): ${stderr || e?.message || 'no output'}`);
    }
  }
}
