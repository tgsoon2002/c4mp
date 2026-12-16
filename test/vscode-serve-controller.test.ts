import { applyServePort, createServeController, SERVE_TEXT } from '../editors/vscode/src/serveController';
import type { ServeDeps } from '../editors/vscode/src/serveController';
import { ServeStartError } from '../editors/vscode/src/serveProcess';
import type { ServeProcess } from '../editors/vscode/src/serveProcess';

const KEY = 'B'.repeat(43);
const linkFor = (port: number): string => `http://127.0.0.1:${port}/#t=${KEY}`;

interface Fake extends ServeProcess {
  stopped: number;
  die(code: number | null): void;
}
function fakeProc(port: number): Fake {
  let exitFn: ((c: number | null) => void) | null = null;
  const f: Fake = {
    url: linkFor(port),
    port,
    stopped: 0,
    async stop() {
      f.stopped++;
    },
    onExit(fn) {
      exitFn = fn;
    },
    die(code) {
      exitFn?.(code);
    },
  };
  return f;
}

function setup(over: Partial<ServeDeps> = {}) {
  const said: string[] = [];
  const refusals: { port: number; canStopIt: boolean }[] = [];
  const failures: { kind: string; message: string }[] = [];
  const selfStops: (number | null)[] = [];
  const spawned: { port: number | null; proc: Fake }[] = [];
  let nextPort = 4815;
  const deps: ServeDeps = {
    getRepo: () => '/repo',
    getCommand: () => ({ command: 'c4mp', args: [] }),
    settings: () => ({ port: 0, stopOnClose: true }),
    remote: () => false,
    linkInfo: async () => ({ link: null, running: false }),
    probeEmbedded: async () => false,
    spawn: async (_c, _r, port) => {
      const proc = fakeProc(port ?? nextPort++);
      spawned.push({ port, proc });
      return proc;
    },
    notices: {
      say: (t) => said.push(t),
      refused: (i) => refusals.push(i),
      startFailed: (e) => failures.push(e),
      stoppedBySelf: (c) => selfStops.push(c),
    },
    log: () => undefined,
    ...over,
  };
  const c = createServeController(deps);
  const events: boolean[] = [];
  c.onDidChange((s) => events.push(s.running));
  return { c, said, refusals, failures, selfStops, spawned, events };
}

describe('serve controller', () => {
  it('start -> running owned, link kept in memory', async () => {
    const t = setup();
    await t.c.start({ port: 0 });
    expect(t.c.state()).toEqual({ running: true, port: 4815, owned: true, embedded: true });
    expect(t.c.link()).toBe(linkFor(4815));
    expect(t.spawned[0].port).toBeNull(); // setting 0 = the kept port: no --port
    expect(t.events).toContain(true);
  });
  it('a setting port is passed on', async () => {
    const t = setup();
    await t.c.start({ port: 4900 });
    expect(t.spawned[0].port).toBe(4900);
  });
  it('start while running, or twice at once, makes no second process', async () => {
    const t = setup();
    await Promise.all([t.c.start({ port: 0 }), t.c.start({ port: 0 })]);
    await t.c.start({ port: 0 });
    expect(t.spawned.length).toBe(1);
  });
  it('adopts a running embedded serve: no process started, not owned', async () => {
    const t = setup({ linkInfo: async () => ({ link: linkFor(4170), running: true }), probeEmbedded: async () => true });
    await t.c.start({ port: 0 });
    expect(t.spawned.length).toBe(0);
    expect(t.c.state()).toEqual({ running: true, port: 4170, owned: false, embedded: true });
    expect(t.c.link()).toBe(linkFor(4170));
  });
  it('refuses a running serve without --embed; offers stop only when stopOther exists', async () => {
    const base = { linkInfo: async () => ({ link: linkFor(4170), running: true }), probeEmbedded: async () => false };
    const a = setup(base);
    await a.c.start({ port: 0 });
    expect(a.c.state().running).toBe(false);
    expect(a.refusals).toEqual([{ port: 4170, canStopIt: false }]);
    expect(a.spawned.length).toBe(0);
    let gone = false;
    const b = setup({
      linkInfo: async () => (gone ? { link: null, running: false } : { link: linkFor(4170), running: true }),
      probeEmbedded: async () => false,
      stopOther: async () => (gone = true),
    });
    await b.c.start({ port: 0 });
    expect(b.refusals[0].canStopIt).toBe(true);
    await b.c.takeOver({ port: 0 });
    expect(b.spawned.length).toBe(1);
    expect(b.c.state().owned).toBe(true);
  });
  it('the refusal text names Ctrl+C and the static snapshot', () => {
    expect(SERVE_TEXT.refused).toContain('without --embed');
    expect(SERVE_TEXT.refused).toContain('Ctrl+C');
  });
  it('process dies by itself -> running false, event fired, notice', async () => {
    const t = setup();
    await t.c.start({ port: 0 });
    t.events.length = 0;
    t.spawned[0].proc.die(1);
    expect(t.c.state().running).toBe(false);
    expect(t.events).toEqual([false]);
    expect(t.selfStops).toEqual([1]);
    expect(t.c.link()).toBeNull();
  });
  it('a spawn failure goes back to idle and reports the kind', async () => {
    const t = setup({
      spawn: async () => {
        throw new ServeStartError('port-in-use', 'port 4170 is in use. Stop the other serve.');
      },
    });
    await t.c.start({ port: 4170 });
    expect(t.c.state().running).toBe(false);
    expect(t.failures).toEqual([{ kind: 'port-in-use', message: 'port 4170 is in use. Stop the other serve.' }]);
  });
  it('stop is idempotent and does not report "stopped by itself"', async () => {
    const t = setup();
    await t.c.start({ port: 0 });
    await Promise.all([t.c.stop(), t.c.stop()]);
    await t.c.stop();
    expect(t.c.state().running).toBe(false);
    expect(t.spawned[0].proc.stopped).toBe(1);
    expect(t.selfStops).toEqual([]);
  });
  it('stop on an adopted serve leaves it alone and says so', async () => {
    const t = setup({ linkInfo: async () => ({ link: linkFor(4170), running: true }), probeEmbedded: async () => true });
    await t.c.start({ port: 0 });
    await t.c.stop();
    expect(t.c.state().running).toBe(true);
    expect(t.said).toEqual([SERVE_TEXT.adoptedStop]);
  });
  it('restart on a new port', async () => {
    const t = setup();
    await t.c.start({ port: 0 });
    await t.c.restart(4999);
    expect(t.spawned.length).toBe(2);
    expect(t.spawned[0].proc.stopped).toBe(1);
    expect(t.c.state().port).toBe(4999);
  });
  it('remote window: nothing starts', async () => {
    const t = setup({ remote: () => true });
    await t.c.start({ port: 0 });
    expect(t.spawned.length).toBe(0);
    expect(t.said).toEqual([SERVE_TEXT.remote]);
  });
  it('no plan folder or no binary: a message, no process', async () => {
    const a = setup({ getRepo: () => null });
    await a.c.start({ port: 0 });
    expect(a.said).toEqual([SERVE_TEXT.noPlan]);
    const b = setup({ getCommand: () => null });
    await b.c.start({ port: 0 });
    expect(b.said).toEqual([SERVE_TEXT.noBinary]);
  });
  it('dispose stops an owned serve when stopOnClose is on', async () => {
    const t = setup();
    await t.c.start({ port: 0 });
    await t.c.dispose();
    expect(t.spawned[0].proc.stopped).toBe(1);
  });
  it('dispose leaves it running when stopOnClose is false', async () => {
    const t = setup({ settings: () => ({ port: 0, stopOnClose: false }) });
    await t.c.start({ port: 0 });
    await t.c.dispose();
    expect(t.spawned[0].proc.stopped).toBe(0);
  });
  it('dispose never stops an adopted serve', async () => {
    const t = setup({ linkInfo: async () => ({ link: linkFor(4170), running: true }), probeEmbedded: async () => true });
    await t.c.start({ port: 0 });
    await t.c.dispose();
    expect(t.spawned.length).toBe(0);
  });
});

describe('applyServePort', () => {
  it('owned: saves, restarts on the new port, says so', async () => {
    const t = setup();
    await t.c.start({ port: 0 });
    const saved: number[] = [];
    const said: string[] = [];
    await applyServePort({ controller: t.c, saveSetting: async (p) => void saved.push(p), say: (m) => said.push(m) }, 4999);
    expect(saved).toEqual([4999]);
    expect(t.c.state().port).toBe(4999);
    expect(said).toEqual(['Serve now on port 4999.']);
  });
  it('adopted: saves the setting only and says the started-elsewhere text', async () => {
    const t = setup({ linkInfo: async () => ({ link: linkFor(4170), running: true }), probeEmbedded: async () => true });
    await t.c.start({ port: 0 });
    const saved: number[] = [];
    const said: string[] = [];
    await applyServePort({ controller: t.c, saveSetting: async (p) => void saved.push(p), say: (m) => said.push(m) }, 4999);
    expect(saved).toEqual([4999]);
    expect(said).toEqual(['This serve was started elsewhere: the new port applies the next time this window starts it.']);
    expect(t.c.state().port).toBe(4170);
  });
  it('not running: saves only, no message', async () => {
    const t = setup();
    const said: string[] = [];
    const saved: number[] = [];
    await applyServePort({ controller: t.c, saveSetting: async (p) => void saved.push(p), say: (m) => said.push(m) }, 4999);
    expect(saved).toEqual([4999]);
    expect(said).toEqual([]);
    expect(t.spawned.length).toBe(0);
  });
});
