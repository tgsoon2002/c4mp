// The serve controller (E12b): one live serve per window. State machine idle | starting | running(owned|adopted) | stopping.
// Pure of `vscode`: everything outside the process comes in through ServeDeps. The link (it carries a key) stays in memory only.
import type { C4mpCommand } from './c4mpBinary';
import { adoptDecision, ServeStartError } from './serveProcess';
import type { ServeProcess } from './serveProcess';
import type { ServeViewState } from './side/sideHtml';

export type { ServeViewState } from './side/sideHtml';

export interface ServeListener {
  (state: ServeViewState): void;
}
export type ServeEvent = (listener: ServeListener) => { dispose(): void };

/** Texts the user sees. Exported so tests and the adapters share one wording. */
export const SERVE_TEXT = {
  refused:
    'A serve is already running for this project (started in a terminal) without --embed, so VS Code cannot show it. Stop it with Ctrl+C there, or open the map from the static snapshot.',
  timeout: 'The serve did not start in time.',
  remote: 'Live serve needs a local window',
  notRunning: 'Serve is not running. Start it first.',
  copied: 'Copied. Paste it in a browser tab.',
  adoptedStop: 'Started in a terminal: stop it there (Ctrl+C).',
  adoptedPort: 'This serve was started elsewhere: the new port applies the next time this window starts it.',
  noPlan: 'No .c4mp folder found. Run "C4MP: Init Plan Here" or "C4MP: Set Project Folder...".',
  noBinary: 'c4mp was not found. Install it or set c4mp.path.',
  stoppedBySelf: (code: number | null): string => `The live serve stopped (exit ${code === null ? 'signal' : String(code)}).`,
  nowOnPort: (port: number): string => `Serve now on port ${port}.`,
};

export interface ServeNotices {
  /** A plain information or warning message. */
  say(text: string): void;
  /** A serve for this project runs without --embed. Offer [Open static map] and, only when the controller can stop it, [Stop it and start again]. */
  refused(info: { port: number; canStopIt: boolean }): void;
  /** The spawn failed: message is c4mp's first line, kind tells whether to offer [Change port...]. */
  startFailed(error: { kind: 'port-in-use' | 'timeout' | 'failed'; message: string }): void;
  /** The serve died by itself. The adapter shows the message with [Show log]. */
  stoppedBySelf(code: number | null): void;
}

export interface ServeDeps {
  getRepo(): string | null;
  getCommand(): C4mpCommand | null;
  settings(): { port: number; stopOnClose: boolean };
  /** vscode.env.remoteName !== undefined */
  remote(): boolean;
  linkInfo(cmd: C4mpCommand, repo: string): Promise<{ link: string | null; running: boolean }>;
  probeEmbedded(link: string): Promise<boolean>;
  /** port null = the port c4mp keeps for the repo. */
  spawn(cmd: C4mpCommand, repo: string, port: number | null): Promise<ServeProcess>;
  /** Stops a terminal serve (b1038 `c4mp serve --stop`). Absent until that command exists: the button is then not offered. */
  stopOther?(cmd: C4mpCommand, repo: string): Promise<boolean>;
  notices: ServeNotices;
  log(line: string): void;
}

export interface ServeController {
  state(): ServeViewState;
  onDidChange: ServeEvent;
  start(opts: { port: number }): Promise<void>;
  stop(): Promise<void>;
  restart(port: number): Promise<void>;
  /** Stops the terminal serve and starts again (only when deps.stopOther exists). */
  takeOver(opts: { port: number }): Promise<void>;
  link(): string | null;
  /** Window close: stops an owned serve when c4mp.serve.stopOnClose is on, else leaves it running. */
  dispose(): Promise<void>;
}

type Phase = 'idle' | 'starting' | 'running' | 'stopping';

export function createServeController(deps: ServeDeps): ServeController {
  let phase: Phase = 'idle';
  let owned = false;
  let port: number | null = null;
  let link: string | null = null;
  let proc: ServeProcess | null = null;
  let starting: Promise<void> | null = null;
  const listeners = new Set<ServeListener>();

  const view = (): ServeViewState => ({ running: phase === 'running' || phase === 'stopping', port, owned, embedded: phase === 'running' || phase === 'stopping' });
  const fire = (): void => {
    const s = view();
    for (const l of [...listeners]) l(s);
  };
  const reset = (): void => {
    phase = 'idle';
    owned = false;
    port = null;
    link = null;
    proc = null;
  };

  async function doStart(opts: { port: number }): Promise<void> {
    if (deps.remote()) return deps.notices.say(SERVE_TEXT.remote);
    const repo = deps.getRepo();
    const cmd = deps.getCommand();
    if (!cmd) return deps.notices.say(SERVE_TEXT.noBinary);
    if (!repo) return deps.notices.say(SERVE_TEXT.noPlan);
    phase = 'starting';
    fire();
    try {
      const info = await deps.linkInfo(cmd, repo);
      if (info.running && info.link !== null) {
        const decision = adoptDecision(info, await deps.probeEmbedded(info.link));
        if (decision.kind === 'adopt') {
          phase = 'running';
          owned = false;
          port = decision.port;
          link = decision.link;
          proc = null;
          deps.log(`adopted the serve on port ${decision.port}`);
          return;
        }
        if (decision.kind === 'refuse') {
          reset();
          deps.notices.refused({ port: decision.port, canStopIt: deps.stopOther !== undefined });
          return;
        }
      }
      const p = await deps.spawn(cmd, repo, opts.port > 0 ? opts.port : null);
      proc = p;
      phase = 'running';
      owned = true;
      port = p.port;
      link = p.url;
      p.onExit((code) => {
        if (proc !== p) return; // we stopped it, or it was replaced
        reset();
        fire();
        deps.notices.stoppedBySelf(code);
      });
    } catch (e) {
      reset();
      const err = e instanceof ServeStartError ? e : null;
      deps.log(`serve start failed: ${e instanceof Error ? e.message : String(e)}`);
      deps.notices.startFailed({ kind: err?.kind ?? 'failed', message: e instanceof Error ? e.message : String(e) });
    } finally {
      fire();
    }
  }

  async function start(opts: { port: number }): Promise<void> {
    if (phase === 'running') return;
    if (starting) return starting;
    starting = doStart(opts).finally(() => {
      starting = null;
    });
    return starting;
  }

  async function stop(): Promise<void> {
    if (starting) await starting.catch(() => undefined);
    if (phase !== 'running') return;
    if (!owned || !proc) {
      deps.notices.say(SERVE_TEXT.adoptedStop);
      return;
    }
    const p = proc;
    phase = 'stopping';
    fire();
    try {
      await p.stop();
    } finally {
      reset();
      fire();
    }
  }

  return {
    state: view,
    onDidChange: (l) => {
      listeners.add(l);
      return { dispose: () => void listeners.delete(l) };
    },
    start,
    stop,
    async restart(newPort) {
      if (phase === 'running' && !owned) {
        deps.notices.say(SERVE_TEXT.adoptedPort);
        return;
      }
      await stop();
      await start({ port: newPort });
    },
    async takeOver(opts) {
      const cmd = deps.getCommand();
      const repo = deps.getRepo();
      if (!deps.stopOther || !cmd || !repo) return;
      if (!(await deps.stopOther(cmd, repo))) return deps.notices.say('Could not stop the serve started in the terminal. Stop it there (Ctrl+C).');
      await start(opts);
    },
    link: () => link,
    async dispose() {
      if (starting) await starting.catch(() => undefined);
      if (phase === 'running' && owned && proc && deps.settings().stopOnClose) {
        const p = proc;
        proc = null; // a late exit event must not show "stopped"
        await p.stop();
      }
      listeners.clear();
    },
  };
}

export interface PortDeps {
  controller: Pick<ServeController, 'state' | 'restart'>;
  saveSetting(port: number): Promise<void>;
  say(text: string): void;
}

/** Saves c4mp.serve.port; restarts an owned serve on it; an adopted serve only gets the setting. The side bar and Change Port both call this. */
export async function applyServePort(deps: PortDeps, port: number): Promise<void> {
  await deps.saveSetting(port);
  const s = deps.controller.state();
  if (!s.running) return;
  if (!s.owned) return deps.say(SERVE_TEXT.adoptedPort);
  await deps.controller.restart(port);
  if (deps.controller.state().running) deps.say(SERVE_TEXT.nowOnPort(port));
}
