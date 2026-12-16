// Settings: read and clamp the `c4mp.*` values. Pure: no `vscode` import.
export type ProblemsLevel = 'critical' | 'warning' | 'info';

export interface Settings {
  path: string;
  projectFolder: string;
  extraArgs: string[];
  autoStart: boolean;
  servePort: number;
  serveStopOnClose: boolean;
  serveAutoStart: boolean;
  problemsLevel: ProblemsLevel;
  lspEnabled: boolean;
  codeLensEnabled: boolean;
  mapOpenBeside: boolean;
}

/** The setting keys (without a prefix) the package.json must declare, with their defaults. */
export const SETTINGS: Readonly<Record<string, unknown>> = {
  'c4mp.path': '',
  'c4mp.projectFolder': '',
  'c4mp.extraArgs': [],
  'c4mp.autoStart': true,
  'c4mp.serve.port': 0,
  'c4mp.serve.stopOnClose': true,
  'c4mp.serve.autoStart': false,
  'c4mp.problems.level': 'warning',
  'c4mp.lsp.enabled': true,
  'c4mp.codeLens.enabled': true,
  'c4mp.map.openBeside': true,
};

const LEVELS: readonly string[] = ['critical', 'warning', 'info'];

/** Reads the settings through `get('serve.port')` style keys (no `c4mp.` prefix). Clamps and defaults; never throws. */
export function readSettings(get: (key: string) => unknown, log?: (line: string) => void): Settings {
  const read = (key: string): unknown => {
    try {
      return get(key);
    } catch {
      return undefined;
    }
  };
  const str = (key: string): string => {
    const v = read(key);
    return typeof v === 'string' ? v : '';
  };
  const bool = (key: string, dflt: boolean): boolean => {
    const v = read(key);
    return typeof v === 'boolean' ? v : dflt;
  };
  const rawPort = read('serve.port');
  let servePort = 0;
  if (typeof rawPort === 'number' && Number.isInteger(rawPort) && rawPort >= 0 && rawPort <= 65535) servePort = rawPort;
  else if (rawPort !== undefined && log) log(`c4mp.serve.port '${String(rawPort)}' is outside 0..65535; using 0.`);
  const rawLevel = read('problems.level');
  let problemsLevel: ProblemsLevel = 'warning';
  if (typeof rawLevel === 'string' && LEVELS.includes(rawLevel)) problemsLevel = rawLevel as ProblemsLevel;
  else if (rawLevel !== undefined && log) log(`c4mp.problems.level '${String(rawLevel)}' is not critical, warning or info; using warning.`);
  const rawArgs = read('extraArgs');
  const extraArgs = Array.isArray(rawArgs) ? rawArgs.filter((a): a is string => typeof a === 'string') : [];
  return {
    path: str('path'),
    projectFolder: str('projectFolder'),
    extraArgs,
    autoStart: bool('autoStart', true),
    servePort,
    serveStopOnClose: bool('serve.stopOnClose', true),
    serveAutoStart: bool('serve.autoStart', false),
    problemsLevel,
    lspEnabled: bool('lsp.enabled', true),
    codeLensEnabled: bool('codeLens.enabled', true),
    mapOpenBeside: bool('map.openBeside', true),
  };
}

/** b1137: a port from 1024 to 65535 typed in the side bar; null = fine, else the message. (S2 uses it.) */
export function validatePort(text: string): string | null {
  if (!/^\d+$/.test(text)) return 'Use a port between 1024 and 65535.';
  const n = Number(text);
  return n >= 1024 && n <= 65535 ? null : 'Use a port between 1024 and 65535.';
}
