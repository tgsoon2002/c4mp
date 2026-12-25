import { ENV_PREFIX, LEGACY_ENV_PREFIX } from './constants';

/** Phase 35 A: the value of C4MP_<name>, else of the legacy C4PM_<name>, else undefined. The one place env vars are read. */
export function readEnv(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return readEnvNamed(name, env)?.value;
}

/**
 * b1109: like readEnv, but also returns the full name of the variable that was read (C4MP_<name> or C4PM_<name>), so an
 * error about the value can name it. C4MP_ wins; when both are set and differ, one stderr note per variable per process.
 */
export function readEnvNamed(name: string, env: NodeJS.ProcessEnv = process.env): { value: string; name: string } | undefined {
  const cur = env[ENV_PREFIX + name];
  const old = env[LEGACY_ENV_PREFIX + name];
  if (cur !== undefined) {
    if (old !== undefined && old !== cur) {
      noteOnce(`env-differ:${name}`, `note: ${ENV_PREFIX}${name} and ${LEGACY_ENV_PREFIX}${name} differ; using ${ENV_PREFIX}${name}`);
    }
    return { value: cur, name: ENV_PREFIX + name };
  }
  return old !== undefined ? { value: old, name: LEGACY_ENV_PREFIX + name } : undefined;
}

const noted = new Set<string>();

/**
 * Phase 35 A: print `text` on stderr once per process for `key`. Never on stdout, and silent when --json is on the
 * command line, so machine-readable runs stay clean. C4MP_NO_NOTES=1 turns the notes off (the test suite sets it).
 */
export function noteOnce(key: string, text: string): void {
  if (noted.has(key)) return;
  noted.add(key);
  if (process.argv.includes('--json') || readEnv('NO_NOTES') === '1') return;
  process.stderr.write(text + '\n');
}

/** b1031: mark `key` as already shown, so noteOnce prints nothing for it in this process (other keys are not touched). */
export function muteNote(key: string): void {
  noted.add(key);
}
