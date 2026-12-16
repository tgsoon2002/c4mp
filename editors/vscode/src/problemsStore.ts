// The findings the language server pushed, by file URI. Pure: no `vscode` import (the side view and the status bar read it).
import { visible } from './problemsLevel';
import type { Level, Sev } from './problemsLevel';

export interface DiagnosticItem {
  line: number;
  character: number;
  endLine: number;
  endCharacter: number;
  severity: Sev;
  code: string;
  message: string;
  id: string;
}

export type ProblemItem = DiagnosticItem & { uri: string };

export interface ProblemsStore {
  /** Replaces what one file has; an empty list removes the file. */
  set(uri: string, items: DiagnosticItem[]): void;
  clear(): void;
  /** What shows at `level`, sorted by severity, file, line. */
  all(level: Level): ProblemItem[];
  /** Counts of every severity, whatever the level. */
  counts(): { critical: number; warning: number; info: number };
  uris(): string[];
  itemsOf(uri: string): DiagnosticItem[];
  /** Calls `listener` after every change; returns a handle that stops it. */
  onDidChange(listener: () => void): { dispose(): void };
}

/** True only for a URI the language server has pushed findings for (a webview message may carry anything). */
export function isKnownProblemUri(store: Pick<ProblemsStore, 'uris'>, uri: unknown): uri is string {
  return typeof uri === 'string' && store.uris().includes(uri);
}

export function createProblemsStore(): ProblemsStore {
  const byUri = new Map<string, DiagnosticItem[]>();
  const listeners = new Set<() => void>();
  const fire = (): void => {
    for (const l of [...listeners]) l();
  };
  return {
    set(uri, items) {
      if (items.length === 0) byUri.delete(uri);
      else byUri.set(uri, items.slice());
      fire();
    },
    clear() {
      byUri.clear();
      fire();
    },
    all(level) {
      const out: ProblemItem[] = [];
      for (const [uri, items] of byUri) for (const it of items) if (visible(it.severity, level)) out.push({ ...it, uri });
      return out.sort((a, b) => a.severity - b.severity || (a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0) || a.line - b.line || a.character - b.character);
    },
    counts() {
      const c = { critical: 0, warning: 0, info: 0 };
      for (const items of byUri.values()) {
        for (const it of items) {
          if (it.severity === 1) c.critical++;
          else if (it.severity === 2) c.warning++;
          else c.info++;
        }
      }
      return c;
    },
    uris: () => [...byUri.keys()],
    itemsOf: (uri) => (byUri.get(uri) ?? []).slice(),
    onDidChange(listener) {
      listeners.add(listener);
      return { dispose: () => void listeners.delete(listener) };
    },
  };
}
