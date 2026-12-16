// The one shared state: binary, version, project folder, settings. Fires onDidChange.
import * as vscode from 'vscode';
import type { NoProject, ProjectFolder } from './projectFolder';
import type { Settings } from './settings';

export interface StateSnapshot {
  /** 'off': the engine is not started in this window (c4mp.autoStart), so c4mp was not looked for. Only 'ok' may run c4mp. */
  binary: 'ok' | 'missing' | 'too-old' | 'off';
  version: string | null;
  project: ProjectFolder | NoProject;
  settings: Settings;
}

export class ProjectState {
  private snapshot: StateSnapshot;
  private readonly emitter = new vscode.EventEmitter<StateSnapshot>();
  readonly onDidChange: vscode.Event<StateSnapshot> = this.emitter.event;

  constructor(initial: StateSnapshot) {
    this.snapshot = initial;
  }

  get(): StateSnapshot {
    return this.snapshot;
  }

  set(patch: Partial<StateSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.emitter.fire(this.snapshot);
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
