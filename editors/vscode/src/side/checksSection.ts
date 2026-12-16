// Plan checks section data: the hint, severity names and the file label of a finding. Pure: no `vscode` import.
import type { Sev } from '../problemsLevel';

/** The hint line of the section (the demo's text). */
export const CHECKS_HINT = 'Plan vs code: code with no owner, plan items with no code, layer breaks. Not tests.';

export const SEV_NAME: Readonly<Record<Sev, 'critical' | 'warning' | 'info'>> = { 1: 'critical', 2: 'warning', 3: 'info' };

/** `name.ts:12` for a file URI and a 0-based line (the last path segment, percent-decoded; the raw text when it cannot be). */
export function fileLabel(uri: string, line: number): string {
  let p = uri.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  p = p.split(/[?#]/)[0];
  const last = p.split('/').filter((s) => s !== '').pop() ?? p;
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    // keep the raw segment
  }
  return `${name}:${line + 1}`;
}
