// May this window run c4mp? (b1286, setting c4mp.autoStart). Off: the extension reads only its settings and looks for the
// plan folder, until the user starts it (the Start button or any C4MP command). Pure: no `vscode` import.
import { startGate } from './startGate';

export interface EngineDeps {
  /** Reads settings and the project folder; runs `c4mp --version` only while running() is true. Its state change starts or stops the rest. */
  refresh(): Promise<void>;
  /** The longest time a command waits for the first refresh. */
  maxMs: number;
  log(line: string): void;
}

export interface Engine {
  running(): boolean;
  /** Starts the engine for this window when it is off. Resolves when its first refresh has ended. The setting does not change. */
  start(): Promise<void>;
  /** At the start, and at every change of a c4mp setting. A new value of autoStart starts or stops the engine; the same value only refreshes. */
  settingsChanged(autoStart: boolean): Promise<void>;
}

export function createEngine(deps: EngineDeps): Engine {
  let auto: boolean | null = null; // the last value seen
  let on = false;
  let ready: Promise<void> = Promise.resolve();

  function start(): Promise<void> {
    if (!on) {
      on = true;
      ready = startGate(deps.refresh(), deps.maxMs, deps.log);
    }
    return ready;
  }

  async function settingsChanged(autoStart: boolean): Promise<void> {
    const switched = autoStart !== auto;
    auto = autoStart;
    if (switched && autoStart && !on) return start();
    if (switched && !autoStart) on = false;
    await deps.refresh();
  }

  return { running: () => on, start, settingsChanged };
}
