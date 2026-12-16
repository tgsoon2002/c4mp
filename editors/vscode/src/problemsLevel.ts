// Level switch for the Problems panel: which severities show at which level. Pure: no `vscode` import.
import type { ProblemsLevel } from './settings';

export type Level = ProblemsLevel;

/** LSP severities: 1 error (critical), 2 warning, 3 information (info). */
export type Sev = 1 | 2 | 3;

const RANK: Record<Level, number> = { critical: 1, warning: 2, info: 3 };

/** The highest severity number shown at a level: critical 1, warning 2, info 3. */
export function levelRank(level: Level): number {
  return RANK[level];
}

/** critical: 1; warning: 1-2; info: 1-3. */
export function visible(sev: Sev, level: Level): boolean {
  return sev <= levelRank(level);
}
