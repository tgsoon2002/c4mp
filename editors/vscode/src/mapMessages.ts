// Messages between the map page and the extension, and the Open Map mode. Pure: no `vscode` import.
import * as path from 'path';
import { leavesRepo } from './openSource';

export type PageMessage =
  | { c4mp: 'open'; file: string; line: number }
  | { c4mp: 'ready' }
  | { c4mp: 'banner'; action: 'startServe' | 'rebuild' | 'useStatic' }
  | { c4mp: 'revealFailed'; id: string }
  | { c4mp: 'openUrl'; url: string };

/** Only the five page-to-extension shapes are accepted; extra keys are dropped. Anything else is null. */
export function parsePageMessage(raw: unknown): PageMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  switch (m.c4mp) {
    case 'open':
      return typeof m.file === 'string' && typeof m.line === 'number' ? { c4mp: 'open', file: m.file, line: m.line } : null;
    case 'ready':
      return { c4mp: 'ready' };
    case 'banner':
      return m.action === 'startServe' || m.action === 'rebuild' || m.action === 'useStatic' ?{ c4mp: 'banner', action: m.action } : null;
    case 'revealFailed':
      return typeof m.id === 'string' ? { c4mp: 'revealFailed', id: m.id } : null;
    case 'openUrl': {
      // https only: the page draws release notes from a repo, so nothing else may reach openExternal. new URL throws on a non-address.
      if (typeof m.url !== 'string') return null;
      let url: URL;
      try { url = new URL(m.url); } catch { return null; }
      return url.protocol === 'https:' ? { c4mp: 'openUrl', url: url.href } : null;
    }
    default:
      return null;
  }
}

export const hereMessage = (file: string | null): { c4mp: 'here'; file: string | null } => ({ c4mp: 'here', file });

export const revealMessage = (id: string): { c4mp: 'reveal'; id: string } => ({ c4mp: 'reveal', id });

export function settingMessage(key: 'theme', value: 'light' | 'dark'): { c4mp: 'setting'; key: 'theme'; value: 'light' | 'dark' } {
  if (key !== 'theme' || (value !== 'light' && value !== 'dark')) throw new Error(`invalid setting message ${String(key)}=${String(value)}`);
  return { c4mp: 'setting', key, value };
}

/** The repo-relative path (with `/`) of a file editor inside the repo, else null. */
export function hereFor(repo: string, editor: { uri: { scheme: string; fsPath: string } } | undefined): string | null {
  if (!editor || editor.uri.scheme !== 'file') return null;
  const rel = path.relative(repo, editor.uri.fsPath);
  if (rel === '' || leavesRepo(rel)) return null;
  return rel.split(path.sep).join('/');
}

/** K b1135 item 3: what Open Map does for the serve state, the autoStart setting and a remote window. */
export function openMapMode(serve: { running: boolean; embedded: boolean }, autoStart: boolean, remote: boolean): 'live' | 'start-then-live' | 'static' {
  if (remote) return 'static';
  if (serve.running) return serve.embedded ? 'live' : 'static';
  return autoStart ? 'start-then-live' : 'static';
}
