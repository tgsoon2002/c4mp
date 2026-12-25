import * as os from 'os';
import * as path from 'path';
import { runChrome, runChromeDom } from './helpers/chrome';
import { SPAWN_TIMEOUT_MS } from './helpers/runCli';

// execFileSync's timeout error is circular (err.error === err); runChrome must hide that.

const SLEEP = ['-e', 'setTimeout(()=>{},5000)'];

describe('runChrome', () => {
  it('timeout: plain, serializable Error naming the timeout; retried once', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    let err: any;
    try {
      runChrome(SLEEP, { bin: process.execPath, timeout: 100 });
    } catch (e) {
      err = e;
    }
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/chrome failed: timeout \(ETIMEDOUT\)/);
    expect(err.message).toMatch(/2 attempts/);
    expect(err.cause).toBeUndefined();
    expect(err.error).toBeUndefined();
    expect(() => JSON.stringify(err)).not.toThrow();
    expect(() => structuredClone(err)).not.toThrow();
  });

  it('timeout without retry: single attempt, no warning', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => runChrome(SLEEP, { bin: process.execPath, timeout: 100, retryOnTimeout: false })).toThrow(/1 attempt\)/);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('non-timeout failure: not retried, plain Error with exit status', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    let err: any;
    try {
      // a long timeout: a node child held at start (macOS stall) must still end with exit 3, not ETIMEDOUT
      runChrome(['-e', 'process.exit(3)'], { bin: process.execPath, timeout: SPAWN_TIMEOUT_MS });
    } catch (e) {
      err = e;
    }
    expect(err.message).toMatch(/chrome failed: exit 3 after \d+ms \(1 attempt\)/);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('success returns stdout', () => {
    expect(runChrome(['-e', 'process.stdout.write("ok")'], { bin: process.execPath })).toBe('ok');
  });
});

describe('runChromeDom (b1323)', () => {
  // A stand-in browser that "dumps" the marker only once the virtual time budget reached 40.
  const LATE = ['-e', 'const b = Number(process.argv.find(a => a.startsWith("--virtual-time-budget="))?.split("=")[1] ?? 0); process.stdout.write(b >= 40 ? "<pre id=\\"__m\\">x</pre>" : "<html></html>")', '--'];

  it('marker missing: retries with the budget doubled until the DOM holds it', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const dom = runChromeDom([...LATE, '--virtual-time-budget=10'], { bin: process.execPath });
    expect(dom).toContain('<pre id="__m">');
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  // b1327: a stand-in that exits 2 on its first runs (a counter file), then dumps the marker.
  const flaky = (failures: number, code: number) => {
    const f = path.join(os.tmpdir(), `c4mp-flaky-${process.pid}-${Math.random().toString(36).slice(2)}`);
    return [
      '-e', `const fs = require("fs"); const f = ${JSON.stringify(f)}; const n = fs.existsSync(f) ? Number(fs.readFileSync(f, "utf8")) : 0; fs.writeFileSync(f, String(n + 1)); if (n < ${failures}) process.exit(${code}); process.stdout.write("<pre id=\\"__m\\">x</pre>")`, '--',
    ];
  };

  it('Chrome exit 2 (crash under load): retries with a warning, then returns the DOM', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(runChromeDom(flaky(2, 2), { bin: process.execPath })).toContain('<pre id="__m">');
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0][0])).toContain('exit 2');
    warn.mockRestore();
  });

  it('Chrome keeps crashing: fails after the 2 retries (3 runs), with the exit code in the error', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => runChromeDom(flaky(9, 2), { bin: process.execPath })).toThrow(/chrome failed: exit 2/);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('marker never written: returns the last DOM after the retries (caller reports not found)', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(runChromeDom([...LATE, '--virtual-time-budget=1'], { bin: process.execPath })).toBe('<html></html>');
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
