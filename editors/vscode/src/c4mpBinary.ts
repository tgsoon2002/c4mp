// Finding the c4mp program and checking its version. Pure: no `vscode` import.
import * as path from 'path';

export interface BinaryEnv {
  setting: string;
  platform: NodeJS.Platform;
  home: string;
  localAppData?: string;
  pathVar: string;
  exists(p: string): boolean;
}

export interface C4mpCommand {
  command: string;
  args: string[];
}

// raise only when the extension starts using a newer CLI feature
export const MIN_C4MP = '0.12.0';

/** Where the c4mp programs and this extension are downloaded (the repo C4MP_RELEASES_REPO of scripts/names.sh). */
export const RELEASE_URL = 'https://github.com/tgsoon2002/c4mp-releases/releases';

/** Order: setting, PATH, ~/.local/bin, %LOCALAPPDATA%\Programs\c4mp, /usr/local/bin. (Same folders and names as src/selfInstall.ts.) */
export function findC4mp(env: BinaryEnv): C4mpCommand | null {
  const win = env.platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const name = win ? 'c4mp.exe' : 'c4mp';
  const setting = env.setting.trim();
  if (setting !== '' && env.exists(setting)) {
    return setting.toLowerCase().endsWith('.js') ? { command: 'node', args: [setting] } : { command: setting, args: [] };
  }
  const dirs: string[] = env.pathVar.split(win ? ';' : ':').filter((d) => d !== '');
  if (win) dirs.push(P.join(env.localAppData || P.join(env.home, 'AppData', 'Local'), 'Programs', 'c4mp'));
  else dirs.push(P.join(env.home, '.local', 'bin'), '/usr/local/bin');
  for (const d of dirs) {
    const candidate = P.join(d, name);
    if (env.exists(candidate)) return { command: candidate, args: [] };
  }
  return null;
}

interface Semver {
  nums: [number, number, number];
  pre: string;
  text: string;
}

function parse(text: string): Semver | null {
  const m = /(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?/.exec(text);
  if (!m) return null;
  return { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '', text: m[0] };
}

/** Accepts `0.11.0` and `c4mp@0.11.0`; compares major.minor.patch; a pre-release counts as lower than the plain release. */
export function checkVersion(versionText: string, min: string): { ok: boolean; version: string | null } {
  const v = parse(versionText);
  const m = parse(min);
  if (!v || !m) return { ok: false, version: v ? v.text : null };
  for (let i = 0; i < 3; i++) {
    if (v.nums[i] !== m.nums[i]) return { ok: v.nums[i] > m.nums[i], version: v.text };
  }
  if (v.pre !== '' && m.pre === '') return { ok: false, version: v.text };
  return { ok: true, version: v.text };
}
