/**
 * b1351 P5: one note per process when a scan passes a size limit (scanned file count, heap), so a user who opened a huge
 * folder (home, a monorepo) sees why the editor is slow before the process runs out of memory. A leaf: it needs only
 * the env reader (../env).
 */
import { readEnvNamed } from '../env';

/** The limits: a check that scans more files than `files`, or ends with more than `heapBytes` of heap in use, is noted. */
export interface ResourceLimits {
  files: number;
  heapBytes: number;
}

/** What one check measured. `files` is the scanned source file count (absent when the check did not scan). */
export interface ResourceMeasure {
  files?: number;
  heapBytes: number;
  ms: number;
}

const MB = 1024 * 1024;
const ADVICE = 'Open a smaller folder or add folders to config ignore.';

/** K 2026-12-22 (b1351 Q4): note a check that scans more than 10,000 files or ends with more than 1 GB of heap in use. */
export const DEFAULT_NOTE_FILES = 10_000;
export const DEFAULT_NOTE_HEAP_MB = 1024;

/** The limits from `C4MP_NOTE_FILES` and `C4MP_NOTE_HEAP_MB` (or the legacy C4PM_ names), else the defaults. A value that is not a whole number above 0 throws. */
export function resourceLimitsFromEnv(env: NodeJS.ProcessEnv = process.env): ResourceLimits {
  const read = (name: string, fallback: number): number => {
    const found = readEnvNamed(name, env);
    if (found === undefined) return fallback;
    const n = Number(found.value);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`${found.name} must be a whole number above 0, got '${found.value}'`);
    return n;
  };
  return { files: read('NOTE_FILES', DEFAULT_NOTE_FILES), heapBytes: read('NOTE_HEAP_MB', DEFAULT_NOTE_HEAP_MB) * MB };
}

/**
 * `check` writes ONE line per limit kind (files, heap) for the whole life of the returned object, the first time a
 * measure passes that limit; later calls, and measures at or below the limit, write nothing. `write` gets the line
 * without a newline.
 */
export function createResourceNote(
  limits: ResourceLimits,
  write: (line: string) => void,
): { check(m: ResourceMeasure): void } {
  const noted = new Set<'files' | 'heap'>();
  return {
    check(m: ResourceMeasure): void {
      const heapMb = Math.round(m.heapBytes / MB);
      const seconds = (m.ms / 1000).toFixed(1);
      if (m.files !== undefined && m.files > limits.files && !noted.has('files')) {
        noted.add('files');
        write(`resource note: ${m.files} files passed the limit ${limits.files}; heap ${heapMb} MB, check took ${seconds} s. ${ADVICE}`);
      }
      if (m.heapBytes > limits.heapBytes && !noted.has('heap')) {
        noted.add('heap');
        const files = m.files === undefined ? '' : `${m.files} files, `;
        write(`resource note: heap ${heapMb} MB passed the limit ${Math.round(limits.heapBytes / MB)} MB; ${files}check took ${seconds} s. ${ADVICE}`);
      }
    },
  };
}
