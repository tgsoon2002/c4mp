// Who the user is: `c4mp config get me` / `config set me`. Pure: the caller passes the runner.
import type { MeSource } from './side/meRows';
import { failureLine } from './runC4mp';

export type RunFn = (args: string[]) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export interface MeState {
  me: string | null;
  source: MeSource;
}

export async function readMe(run: RunFn): Promise<MeState> {
  const r = await run(['config', 'get', 'me', '--json']);
  if (r.code !== 0) return { me: null, source: 'none' };
  try {
    const d = JSON.parse(r.stdout) as { me?: unknown; source?: unknown };
    const me = typeof d.me === 'string' && d.me.trim() !== '' ? d.me : null;
    const source = d.source === 'env' || d.source === 'file' || d.source === 'git' ? d.source : 'none';
    return { me, source: me === null ? 'none' : source };
  } catch {
    return { me: null, source: 'none' };
  }
}

/** The name goes as ONE argv item (spaces and quotes stay inside it). */
export async function setMe(run: RunFn, name: string): Promise<void> {
  const r = await run(['config', 'set', 'me', name]);
  if (r.code !== 0) throw new Error(failureLine(r, 'c4mp config set me failed'));
}
