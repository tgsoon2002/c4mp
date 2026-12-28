import { spawn } from 'child_process';
import { loadQueryContext } from '../src/query/context';
import { searchContent } from '../src/query/search';
import { QueryError } from '../src/query/errors';
import { REGEX_BUDGET_MS, REGEX_CANCELLED_MESSAGE, REGEX_MAX_RUNNING, REGEX_MAX_WAITING, regexBudgetMs, regexBusyMessage, regexSlots, regexTooSlowMessage, startRegexMatcher } from '../src/query/regexBudget';
import { CLI_JS, PROJECT_ROOT, SPAWN_TIMEOUT_MS, runCli } from './helpers/runCli';
import { tmpDir, makeTree } from './helpers/tmp';

// b734: a catastrophic regex ((a+)+$ on a long line of a's) fails within its time budget on the library, the CLI and
// MCP, instead of hanging; the MCP server keeps answering other requests meanwhile and after.

const EVIL = '(a+)+$';
const LONG_LINE = 'a'.repeat(40) + 'b'; // 2^40 backtracking steps for EVIL: never ends without the budget
let repo: string;

beforeAll(() => {
  repo = makeTree(tmpDir('c4mp-redos-'), {
    'evil.txt': `first line\n${LONG_LINE}\nlast aaa line\n`,
    'ok.ts': 'export function hello() {\n  return "aaa";\n}\n',
  });
});

jest.setTimeout(SPAWN_TIMEOUT_MS);

describe('regex budget (library)', () => {
  it('budget: C4MP_REGEX_BUDGET_MS when a whole number >= 1, else 5000', () => {
    expect(REGEX_BUDGET_MS).toBe(5000);
    expect(regexBudgetMs({})).toBe(5000);
    expect(regexBudgetMs({ C4MP_REGEX_BUDGET_MS: '250' })).toBe(250);
    for (const bad of ['0', '-5', '1.5', 'abc', '']) expect(regexBudgetMs({ C4MP_REGEX_BUDGET_MS: bad })).toBe(5000);
  });

  it('a catastrophic pattern fails with the budget error within the budget; the event loop stays free meanwhile', async () => {
    const start = Date.now();
    let ticks = 0;
    const tick = setInterval(() => ticks++, 20);
    try {
      await expect(searchContent(loadQueryContext(repo), { query: EVIL, regex: true, regexBudgetMs: 300 })).rejects.toThrow(
        new QueryError('invalid', regexTooSlowMessage(300)),
      );
    } finally {
      clearInterval(tick);
    }
    const took = Date.now() - start;
    expect(took).toBeGreaterThanOrEqual(300);
    expect(took).toBeLessThan(5000);
    expect(ticks).toBeGreaterThan(3); // timers ran while the regex was stuck in the worker
    expect(regexTooSlowMessage(300)).toBe('regex took too long (over 300 ms); simplify it');
  });

  it('normal regex results are unchanged: same hits as the literal search, case flags kept', async () => {
    const ctx = loadQueryContext(repo);
    const re = await searchContent(ctx, { query: 'a{3}', regex: true });
    const lit = await searchContent(ctx, { query: 'aaa' });
    expect(re.results).toEqual(lit.results);
    expect(re.results.map((h) => `${h.file}:${h.line}`)).toEqual(['evil.txt:2', 'evil.txt:3', 'ok.ts:2']);
    expect((await searchContent(ctx, { query: 'HELLO', regex: true })).total).toBe(1);
    expect((await searchContent(ctx, { query: 'HELLO', regex: true, caseSensitive: true })).total).toBe(0);
  });

  it('matcher: answers per text, then refuses after a timeout and after close', async () => {
    const m = startRegexMatcher('b$', '', 1000);
    expect(await m.matchLines(['ab\nb\nc', '', 'x\r\nb'])).toEqual([[0, 1], [], [1]]);
    m.close();
    await expect(m.matchLines(['b'])).rejects.toThrow(/closed/);
    const slow = startRegexMatcher(EVIL, '', 200);
    await expect(slow.matchLines([LONG_LINE])).rejects.toThrow(regexTooSlowMessage(200));
    await expect(slow.matchLines(['a'])).rejects.toThrow(regexTooSlowMessage(200));
  });
});

describe('b1179/b1180: cancelling a regex search, and at most 2 regex workers', () => {
  const nextTurn = (): Promise<void> => new Promise((r) => setImmediate(r));

  it('an aborted signal stops a stuck regex search at once and frees its worker place', async () => {
    const ac = new AbortController();
    const start = Date.now();
    const p = searchContent(loadQueryContext(repo), { query: EVIL, regex: true, regexBudgetMs: 20000, signal: ac.signal });
    setTimeout(() => ac.abort(), 200);
    await expect(p).rejects.toThrow(new QueryError('invalid', REGEX_CANCELLED_MESSAGE));
    expect(Date.now() - start).toBeLessThan(5000); // was: ran to the 20 s budget
    expect(regexSlots()).toEqual({ running: 0, waiting: 0 });
    // an already aborted signal starts no worker
    await expect(searchContent(loadQueryContext(repo), { query: 'a', regex: true, signal: ac.signal })).rejects.toThrow(REGEX_CANCELLED_MESSAGE);
    expect(() => startRegexMatcher('a', '', 1000, ac.signal)).toThrow(REGEX_CANCELLED_MESSAGE);
  });

  it('2 run, 8 wait in line, one more fails at once; cancelling empties both', async () => {
    expect([REGEX_MAX_RUNNING, REGEX_MAX_WAITING]).toEqual([2, 8]);
    const ctx = loadQueryContext(repo);
    const ac = new AbortController();
    const calls = Array.from({ length: REGEX_MAX_RUNNING + REGEX_MAX_WAITING }, () =>
      searchContent(ctx, { query: EVIL, regex: true, regexBudgetMs: 20000, signal: ac.signal }));
    const settled = calls.map((c) => c.then(() => 'ok', (e: Error) => e.message));
    await nextTurn();
    expect(regexSlots()).toEqual({ running: 2, waiting: 8 });
    await expect(searchContent(ctx, { query: EVIL, regex: true })).rejects.toThrow(new QueryError('invalid', regexBusyMessage()));
    expect(regexBusyMessage()).toBe('too many regex searches at once (2 running, 8 waiting); try again when one ends');
    ac.abort();
    expect(await Promise.all(settled)).toEqual(Array(10).fill(REGEX_CANCELLED_MESSAGE));
    expect(regexSlots()).toEqual({ running: 0, waiting: 0 });
  });

  it('a waiting search starts when a running one ends, and finds its hits', async () => {
    const ctx = loadQueryContext(repo);
    const slow = [1, 2].map(() => searchContent(ctx, { query: EVIL, regex: true, regexBudgetMs: 300 }).catch((e: Error) => e.message));
    const ok = searchContent(ctx, { query: 'a{3}', regex: true });
    await nextTurn();
    expect(regexSlots()).toEqual({ running: 2, waiting: 1 });
    expect(await Promise.all(slow)).toEqual([regexTooSlowMessage(300), regexTooSlowMessage(300)]);
    expect((await ok).total).toBe(3);
    expect(regexSlots()).toEqual({ running: 0, waiting: 0 });
  });
});

describe('regex budget (CLI)', () => {
  it('search --regex (a+)+$ exits 1 with the budget error within the budget', () => {
    const start = Date.now();
    const r = runCli(['search', EVIL, '--regex', '--repo', repo], { env: { ...process.env, C4MP_REGEX_BUDGET_MS: '500' } });
    const took = Date.now() - start;
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('regex took too long (over 500 ms); simplify it');
    expect(took).toBeLessThan(30000); // was: never returned (killed at 30 s)
  });
});

describe('regex budget (MCP)', () => {
  const req = (id: number, method: string, params?: unknown): string => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';

  it('a bad regex search does not hold up ping or tools/list, answers with the budget error, and the next call is answered', async () => {
    const child = spawn(process.execPath, [CLI_JS, 'mcp', '--repo', repo], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, C4MP_REGEX_BUDGET_MS: '1500' },
    });
    const answers: { id: number; at: number; msg: any }[] = [];
    let buf = '';
    let sentAt = 0;
    const waitFor = (id: number): Promise<any> =>
      new Promise((resolve, reject) => {
        const check = (): void => {
          const a = answers.find((x) => x.id === id);
          if (a) resolve(a);
          else if (child.exitCode !== null) reject(new Error(`exited before answering ${id}`));
          else setTimeout(check, 10);
        };
        check();
      });
    child.stdout.on('data', (d) => {
      buf += d;
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const msg = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        answers.push({ id: msg.id, at: Date.now() - sentAt, msg });
      }
    });
    const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));

    child.stdin.write(req(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } }));
    await waitFor(1); // start-up (scan) done
    sentAt = Date.now();
    child.stdin.write(
      req(2, 'tools/call', { name: 'search', arguments: { query: EVIL, regex: true } }) + req(3, 'ping') + req(4, 'tools/list'),
    );
    const search = await waitFor(2);
    const ping = await waitFor(3);
    const list = await waitFor(4);
    expect(ping.msg.result).toEqual({});
    expect(list.msg.result.tools.map((t: { name: string }) => t.name)).toContain('search');
    expect(ping.at).toBeLessThan(search.at); // answered while the regex was still running
    expect(list.at).toBeLessThan(search.at);
    expect(search.msg.result.isError).toBe(true);
    expect(JSON.parse(search.msg.result.content[0].text)).toEqual({ error: { code: 'invalid', message: 'regex took too long (over 1500 ms); simplify it' }, version: expect.any(String) });   // b775
    expect(search.at).toBeGreaterThanOrEqual(1500);

    // after the bad regex: a normal regex search is answered with its hits
    child.stdin.write(req(5, 'tools/call', { name: 'search', arguments: { query: 'a{3}', regex: true } }));
    const next = await waitFor(5);
    expect(next.msg.result.isError).toBeUndefined();
    expect(JSON.parse(next.msg.result.content[0].text).total).toBe(3);

    // stdin closed: the server exits on its own (was: needed SIGKILL)
    child.stdin.end();
    expect(await exited).toBe(0);
  });

  it('b1179: notifications/cancelled stops the regex search at once; it gets no answer and the next search runs', async () => {
    const child = spawn(process.execPath, [CLI_JS, 'mcp', '--repo', repo], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, C4MP_REGEX_BUDGET_MS: '30000' },
    });
    const answers: { id: number; msg: any }[] = [];
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const msg = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        answers.push({ id: msg.id, msg });
      }
    });
    const waitFor = (id: number): Promise<any> =>
      new Promise((resolve, reject) => {
        const check = (): void => {
          const a = answers.find((x) => x.id === id);
          if (a) resolve(a.msg);
          else if (child.exitCode !== null) reject(new Error(`exited before answering ${id}`));
          else setTimeout(check, 10);
        };
        check();
      });
    const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
    const note = (method: string, params: unknown): string => JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n';

    child.stdin.write(req(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } }));
    await waitFor(1);
    const start = Date.now();
    // 3 stuck searches: 2 run, 1 waits for a worker; cancel all three
    child.stdin.write([2, 3, 4].map((id) => req(id, 'tools/call', { name: 'search', arguments: { query: EVIL, regex: true } })).join(''));
    child.stdin.write(req(5, 'ping'));
    await waitFor(5);
    child.stdin.write([2, 3, 4].map((id) => note('notifications/cancelled', { requestId: id, reason: 'test' })).join(''));
    child.stdin.write(req(6, 'tools/call', { name: 'search', arguments: { query: 'a{3}', regex: true } }));
    const next = await waitFor(6);
    expect(JSON.parse(next.result.content[0].text).total).toBe(3);
    expect(Date.now() - start).toBeLessThan(15000); // was: the 2 stuck searches held both workers for the 30 s budget
    child.stdin.end();
    expect(await exited).toBe(0);
    expect(answers.map((a) => a.id)).toEqual([1, 5, 6]); // the cancelled requests are never answered
  });
});
