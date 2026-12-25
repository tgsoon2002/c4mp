import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { pathToFileURL } from 'url';
import { createCheckRunner, type CheckRun, type CheckRunnerOptions, type RunCheckFn } from '../src/lsp/checker';
import { createLspClient } from '../src/lsp/client';
import type { LspDiagnostic } from '../src/lsp/diagnostics';
import { createLspServer, type LspLogType, type LspPublisher } from '../src/lsp/server';
import type { CheckResult } from '../src/query/check';
import type { Plan, PlanElement, PlanFinding, Severity, Snapshot } from '../src/types';
import { repoCacheDir } from '../src/util/userCache';
import { runCli, SPAWN_TIMEOUT_MS } from './helpers/runCli';

// Phase 17 E6 (b816): the check runner of c4mp lsp. Unit part: a fake runCheck (a plan built here, so the real
// locateFindings places every finding at its element line), a fake fingerprint, the E4 `watch: null` or a fake
// watcher, fake timers. Integration part: the E5 server and the E2 client in-process on a tmp copy of
// test/fixtures/sim-demo-shop, compared with `c4mp check --format json` on the same copy.

const C4 = '../.c4mp/projects/p/plan/p.c4';
const C4B = '../.c4mp/projects/p/plan/q.c4';

/** One finding of the fake check: an element at `file:line`, so locateFindings gives that line. */
interface Fake {
  severity: Severity;
  id: string;
  file?: string;
  line: number;
  rule?: string;
}

const resultOf = (fakes: Fake[]): CheckResult => {
  const elements: PlanElement[] = fakes.map((f) => ({
    id: f.id, kind: 'component', title: f.id, description: null, technology: null, links: [], metadata: {}, parent: null,
    source: { file: f.file ?? C4, line: f.line },
  }));
  const plan: Plan = { files: [C4, C4B], elements, relations: [], issues: [] };
  const findings: PlanFinding[] = fakes.map((f) => ({ severity: f.severity, rule: f.rule ?? 'planned-not-built', id: f.id, message: `m ${f.id}` }));
  return { config: {} as CheckResult['config'], plan, snapshot: { files: [] } as unknown as Snapshot, findings, repoName: 'r', project: null };
};

function harness(extra: Partial<CheckRunnerOptions> = {}, watcher = false) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-lsp-checker-')));
  const h = {
    root,
    fp: 'fp1',
    fakes: [] as Fake[],
    throwWith: null as string | null,
    calls: [] as { sprint?: string; minSeverity?: Severity; parseCacheDir?: string | null }[],
    sent: [] as { uri: string; diagnostics: LspDiagnostic[] }[],
    logs: [] as { message: string; type?: LspLogType }[],
    runs: [] as CheckRun[],
    onChange: null as null | ((files: string[]) => void),
    watchStops: 0,
  };
  const fakeRunCheck: RunCheckFn = (_root, _cli, o) => {
    h.calls.push(o);
    if (h.throwWith !== null) throw new Error(h.throwWith);
    return resultOf(h.fakes);
  };
  const publish: LspPublisher = {
    diagnostics: (uri, diagnostics) => void h.sent.push({ uri, diagnostics: [...diagnostics] as LspDiagnostic[] }),
    log: (message, type) => void h.logs.push({ message, type }),
  };
  const runner = createCheckRunner(root, {}, publish, {
    debounceMs: 50,
    runCheck: fakeRunCheck,
    fingerprint: () => h.fp,
    lineText: () => 'xxxx',
    onRun: (r) => void h.runs.push(r),
    watch: watcher
      ? (_r, _c, o) => {
          h.onChange = o.onChange;
          return () => void h.watchStops++;
        }
      : null,
    ...extra,
  });
  const uri = (file: string): string => pathToFileURL(path.resolve(root, file)).href;
  /** Takes what was sent so far. */
  const take = () => h.sent.splice(0).map((s) => [s.uri, s.diagnostics.map((d) => `${d.data.id}@${d.range.start.line}:${d.severity}`)]);
  const cleanup = (): void => {
    runner.stop();
    fs.rmSync(root, { recursive: true, force: true });
  };
  return { h, runner, uri, take, cleanup };
}

describe('createCheckRunner (fake runCheck, fake timers)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('nothing runs before start; start runs the first check at once and publishes one notification per file', () => {
    const { h, runner, uri, take, cleanup } = harness();
    h.fakes = [
      { severity: 'warning', id: 'p.a', line: 4 },
      { severity: 'info', id: 'p.b', line: 9 },
      { severity: 'critical', id: 'q.c', file: C4B, line: 2 },
    ];
    runner.trigger('save');
    jest.runAllTimers();
    expect(h.calls).toHaveLength(0);
    runner.start();
    jest.runOnlyPendingTimers();
    expect(take()).toEqual([
      [uri(C4), ['p.a@3:2', 'p.b@8:3']],
      [uri(C4B), ['q.c@1:1']],
    ]);
    expect(h.runs[0]).toMatchObject({ total: 3, bySeverity: { critical: 1, warning: 1, info: 1 }, error: null, skipped: false, published: 2 });
    expect(h.logs).toEqual([{ message: expect.stringMatching(/^c4mp check: 3 findings in \d+\.\d s \(0 files, heap \d+ MB\)$/), type: 3 }]);
    cleanup();
  });

  it('b1351 P5: the log line carries the scanned files and the heap, and the resource note gets the same numbers', () => {
    const seen: { files?: number; heapBytes: number; ms: number }[] = [];
    const scanned = (): CheckResult => ({ ...resultOf([]), snapshot: { files: [{}, {}, {}] } as unknown as Snapshot });
    const { runner, h, cleanup } = harness({ runCheck: scanned, resourceNote: { check: (m) => void seen.push(m) } });
    runner.start();
    jest.runOnlyPendingTimers();
    expect(h.logs).toEqual([{ message: expect.stringMatching(/^c4mp check: 0 findings in \d+\.\d s \(3 files, heap \d+ MB\)$/), type: 3 }]);
    expect(seen).toHaveLength(1);
    expect(seen[0].files).toBe(3);
    expect(seen[0].heapBytes).toBeGreaterThan(0);
    cleanup();
  });

  it('runCheck gets the sprint and the disk parse cache (repoCacheDir by default), never a severity cut', () => {
    const a = harness({ sprint: 'S9' });
    a.runner.start();
    jest.runOnlyPendingTimers();
    expect(a.h.calls).toEqual([{ sprint: 'S9', parseCacheDir: repoCacheDir(a.h.root) }]);
    a.cleanup();
    const b = harness({ parseCacheDir: null });
    b.runner.start();
    jest.runOnlyPendingTimers();
    expect(b.h.calls).toEqual([{ sprint: undefined, parseCacheDir: null }]);
    b.cleanup();
  });

  it.each([
    [undefined, ['p.a', 'p.b', 'p.c']],
    ['info', ['p.a', 'p.b', 'p.c']],
    ['warning', ['p.a', 'p.b']],
    ['critical', ['p.a']],
  ] as [Severity | undefined, string[]][])('min severity %s (default info; Q7 waits for K) shows %j', (minSeverity, ids) => {
    const { h, runner, cleanup } = harness(minSeverity ? { minSeverity } : {});
    h.fakes = [
      { severity: 'critical', id: 'p.a', line: 1 },
      { severity: 'warning', id: 'p.b', line: 2 },
      { severity: 'info', id: 'p.c', line: 3 },
    ];
    runner.start();
    jest.runOnlyPendingTimers();
    expect(h.sent.flatMap((s) => s.diagnostics.map((d) => d.data.id))).toEqual(ids);
    expect(h.runs[0].total).toBe(ids.length);
    expect(h.runs[0].located.map((f) => f.id)).toEqual(ids);
    cleanup();
  });

  it('an unknown min severity throws', () => {
    const publish: LspPublisher = { diagnostics: () => {}, log: () => {} };
    expect(() => createCheckRunner('/r', {}, publish, { minSeverity: 'hint' as Severity })).toThrow(/unknown minimum severity 'hint'/);
  });

  it('stale diagnostics: a file that lost its findings gets []; an unchanged file is not sent again; a changed one is', () => {
    const { h, runner, uri, take, cleanup } = harness({}, true);
    h.fakes = [
      { severity: 'info', id: 'p.a', line: 4 },
      { severity: 'info', id: 'q.b', file: C4B, line: 2 },
      { severity: 'info', id: 'r.c', file: 'src/r.ts', line: 7 },
    ];
    runner.start();
    jest.runOnlyPendingTimers();
    expect(take()).toHaveLength(3);
    h.fakes = [
      { severity: 'info', id: 'p.a', line: 4 },
      { severity: 'warning', id: 'r.c', file: 'src/r.ts', line: 8 },
    ];
    h.fp = 'fp2';
    h.onChange!(['src/r.ts']);
    jest.runOnlyPendingTimers();
    expect(take()).toEqual([
      [uri(C4B), []],
      [uri('src/r.ts'), ['r.c@7:2']],
    ]);
    expect(h.runs[1]).toMatchObject({ files: ['src/r.ts'], total: 2, published: 2 });
    h.fakes = [];
    h.fp = 'fp3';
    h.onChange!(['x']);
    jest.runOnlyPendingTimers();
    expect(take()).toEqual([
      [uri(C4), []],
      [uri('src/r.ts'), []],
    ]);
    expect(h.runs[2].total).toBe(0);
    cleanup();
    expect(h.watchStops).toBe(1);
  });

  it('a failed run keeps the last diagnostics and logs the error; the next good run publishes again', async () => {
    const { h, runner, uri, take, cleanup } = harness();
    h.fakes = [{ severity: 'warning', id: 'p.a', line: 4 }];
    runner.start();
    jest.runOnlyPendingTimers();
    take();
    h.throwWith = 'plan broken at p.c4:3';
    h.fp = 'fp2';
    const now = runner.runNow();
    jest.runOnlyPendingTimers();
    const failed = await now;
    expect(failed).toMatchObject({ error: 'plan broken at p.c4:3', total: 1, bySeverity: { critical: 0, warning: 1, info: 0 }, published: 0 });
    expect(failed.located.map((f) => f.id)).toEqual(['p.a']);
    expect(take()).toEqual([]);
    expect(h.logs[h.logs.length - 1]).toEqual({ message: 'c4mp check failed (the last diagnostics stay): plan broken at p.c4:3', type: 1 });
    h.throwWith = null;
    h.fakes = [];
    h.fp = 'fp3';
    runner.trigger('save');
    jest.advanceTimersByTime(50);
    jest.runOnlyPendingTimers();
    expect(take()).toEqual([[uri(C4), []]]);
    expect(h.runs[h.runs.length - 1]).toMatchObject({ error: null, total: 0 });
    cleanup();
  });

  it('didSave is debounced: saves closer than debounceMs make one run, after the last save; an unchanged project is skipped', () => {
    const { h, runner, cleanup } = harness();
    h.fakes = [{ severity: 'info', id: 'p.a', line: 4 }];
    runner.start();
    jest.runOnlyPendingTimers();
    expect(h.calls).toHaveLength(1);
    h.fp = 'fp2';
    runner.trigger('save');
    jest.advanceTimersByTime(30);
    runner.trigger('save');
    jest.advanceTimersByTime(30);
    runner.trigger('save');
    jest.advanceTimersByTime(49);
    expect(h.calls).toHaveLength(1);
    jest.advanceTimersByTime(1);
    jest.runOnlyPendingTimers();
    expect(h.calls).toHaveLength(2);
    expect(h.runs).toHaveLength(2);
    // a save that changed nothing the check reads: the watched job skips it, nothing is sent or logged
    const logs = h.logs.length;
    h.sent.length = 0;
    runner.trigger('save');
    jest.advanceTimersByTime(50);
    jest.runOnlyPendingTimers();
    expect(h.calls).toHaveLength(2);
    expect(h.runs[h.runs.length - 1]).toMatchObject({ skipped: true, published: 0, total: 1 });
    expect(h.sent).toEqual([]);
    expect(h.logs).toHaveLength(logs);
    cleanup();
  });

  it('runNow runs without the skip and answers the counts; stop drops a pending save, answers a waiting runNow and later ones with an error', async () => {
    const { h, runner, cleanup } = harness();
    h.fakes = [{ severity: 'info', id: 'p.a', line: 4 }, { severity: 'critical', id: 'p.b', line: 5 }];
    const first = runner.runNow();   // before start: makes the job and runs
    jest.runOnlyPendingTimers();
    expect(await first).toMatchObject({ total: 2, bySeverity: { critical: 1, warning: 0, info: 1 }, error: null, skipped: false });
    const again = runner.runNow();   // same fingerprint: runs anyway
    jest.runOnlyPendingTimers();
    expect(await again).toMatchObject({ total: 2, skipped: false, published: 0 });
    expect(h.calls).toHaveLength(2);

    runner.trigger('save');
    const waiting = runner.runNow();
    runner.stop();
    expect(await waiting).toMatchObject({ error: 'the check runner is stopped', total: 2 });
    jest.runAllTimers();
    expect(h.calls).toHaveLength(2);
    expect(await runner.runNow()).toMatchObject({ error: 'the check runner is stopped' });
    expect(jest.getTimerCount()).toBe(0);
    cleanup();
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Integration: the E5 server + this runner + the E2 client on a tmp copy of the sim demo fixture.

const FIXTURE = path.join(__dirname, 'fixtures', 'sim-demo-shop');

/** Fixture copy in a fresh tmp folder with a `.git` marker, as test/sim-demo-fixture.test.ts does. */
function copyRepo(): string {
  const root = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-lsp-shop-'))), 'shop');
  fs.cpSync(FIXTURE, root, { recursive: true });
  fs.mkdirSync(path.join(root, '.git'));
  return root;
}

const waitFor = async (cond: () => boolean, ms: number): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('c4mp lsp check runner over the LSP client (sim-demo-shop copy)', () => {
  it('after initialized the client gets publishDiagnostics for the plan and sim files; the total equals c4mp check --format json', async () => {
    const root = copyRepo();
    const toServer = new PassThrough();
    const toClient = new PassThrough();
    const server = createLspServer({
      name: 'c4mp',
      version: 'test',
      onLog: () => {},
      checker: (publish) => createCheckRunner(root, {}, publish, { watch: null, debounceMs: 50 }),
    });
    const exit = server.serve(toServer, toClient);
    const published = new Map<string, LspDiagnostic[]>();
    const logs: string[] = [];
    const client = createLspClient(toClient, toServer, {
      onNotification: (method, params) => {
        const p = params as { uri: string; diagnostics: LspDiagnostic[]; message: string };
        if (method === 'textDocument/publishDiagnostics') published.set(p.uri, p.diagnostics);
        if (method === 'window/logMessage') logs.push(p.message);
      },
    });
    try {
      await client.request('initialize', { processId: null, rootUri: null, capabilities: {} });
      client.notify('initialized', {});
      await waitFor(() => logs.some((l) => l.startsWith('c4mp check:')), SPAWN_TIMEOUT_MS);

      const cli = runCli(['check', '--repo', root, '--format', 'json'], { timeout: SPAWN_TIMEOUT_MS });
      expect(cli.status).toBe(0);
      const json = JSON.parse(cli.stdout) as PlanFinding[];
      const diagnostics = [...published.values()].flat();
      expect(json.length).toBeGreaterThan(0);
      expect(diagnostics).toHaveLength(json.length);
      const key = (sev: number, rule: string, id: string): string => `${sev} ${rule} ${id}`;
      const sev: Record<Severity, number> = { critical: 1, warning: 2, info: 3 };
      expect(diagnostics.map((d) => key(d.severity, d.code, d.data.id)).sort()).toEqual(json.map((f) => key(sev[f.severity], f.rule, f.id)).sort());

      const plan = pathToFileURL(path.join(root, '.c4pm', 'projects', 'shop', 'plan', 'shop.c4')).href;
      const sim = pathToFileURL(path.join(root, '.c4pm', 'projects', 'shop', 'sim', 's-1.json')).href;
      expect([...published.keys()].sort()).toEqual([plan, sim].sort());
      expect(published.get(plan)!.every((d) => d.range.start.line > 0)).toBe(true);   // at the element lines, not line 1

      const counts = (await client.request('workspace/executeCommand', { command: 'c4mp.check' })) as Record<string, number>;
      expect(counts.total).toBe(json.length);
      expect(counts.critical + counts.warning + counts.info).toBe(json.length);
    } finally {
      await client.request('shutdown', null).catch(() => null);
      client.notify('exit', null);
      expect(await exit).toBe(0);
      client.close();
      fs.rmSync(path.dirname(root), { recursive: true, force: true });
    }
  }, 2 * SPAWN_TIMEOUT_MS);
});
