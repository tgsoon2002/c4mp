// The text of the status bar item and of the Check Project message. Pure: no `vscode` import.
import { levelRank } from './problemsLevel';
import type { Level } from './problemsLevel';

export interface StatusInput {
  binary: 'ok' | 'missing' | 'too-old' | 'off';
  project: boolean;
  serve: { running: boolean; port: number | null };
  counts: { critical: number; warning: number };
}

export interface StatusText {
  text: string;
  tooltip: string;
  command: string;
}

/** Internal command (not in the palette): opens the choose-file dialog for the c4mp program. */
export const CHOOSE_BINARY_COMMAND = 'c4mp.chooseBinary';

const plural = (n: number): string => (n === 1 ? '1 problem' : `${n} problems`);

export function statusBarText(s: StatusInput): StatusText {
  if (s.binary === 'off') {
    const serve = s.serve.running ? ` The live serve still runs${s.serve.port !== null ? ` on port ${s.serve.port}` : ''}.` : '';
    return { text: '$(circle-slash) C4MP: off', tooltip: `C4MP is off in this window.${serve} Click to start it.`, command: 'c4mp.start' };
  }
  if (s.binary === 'missing') return { text: '$(error) C4MP: c4mp not found', tooltip: 'C4MP: c4mp was not found. Click to choose the file.', command: CHOOSE_BINARY_COMMAND };
  if (s.binary === 'too-old') return { text: '$(error) C4MP: c4mp too old', tooltip: 'C4MP: this c4mp is too old for the extension. Click to choose another file.', command: CHOOSE_BINARY_COMMAND };
  if (!s.project) return { text: '$(warning) C4MP: no plan', tooltip: 'C4MP: no .c4mp folder found. Click to set the project folder.', command: 'c4mp.setProjectFolder' };
  const n = s.counts.critical + s.counts.warning;
  const port = s.serve.port !== null ? ` :${s.serve.port}` : '';
  const text = s.serve.running ? `$(check) C4MP serve${port} | $(warning) ${n}` : `$(circle-outline) C4MP serve off | $(warning) ${n}`;
  const state = s.serve.running ? `serve running${s.serve.port !== null ? ` on port ${s.serve.port}` : ''}` : 'serve off';
  return { text, tooltip: `C4MP: ${state} | ${plural(n)} at warning and up. Click to open Plan checks.`, command: 'c4mp.showChecks' };
}

/** "3 findings at warning and up (0 critical, 3 warning, 36 info total) in 1.9 s" (what shows depends on the level). */
export function checkMessage(level: Level, c: { total: number; critical: number; warning: number; info: number; ms: number }): string {
  const shown = [c.critical, c.warning, c.info].slice(0, levelRank(level)).reduce((a, b) => a + b, 0);
  return `${shown} ${shown === 1 ? 'finding' : 'findings'} at ${level} and up (${c.critical} critical, ${c.warning} warning, ${c.info} info total) in ${(c.ms / 1000).toFixed(1)} s`;
}
