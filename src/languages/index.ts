import type { LanguageHandler } from '../types';
import { activeRegistry } from './registry';
import { FILE_ONLY_ID } from '../constants';
import { noteOnce } from '../env';
import { movesToPack, movingToPackNote } from './builtin';

/**
 * Get language handlers by their ids.
 * Throws if any id is unknown (not registered), or before the languages are prepared (registry activeRegistry).
 * LP-9a: a built-in language that moves to a pack prints its note on stderr (env.ts noteOnce: once, never with --json).
 */
export function getHandlers(ids: string[]): LanguageHandler[] {
  const allHandlers: Record<string, LanguageHandler> = activeRegistry().handlers;
  const handlers: LanguageHandler[] = [];
  for (const id of ids) {
    if (id === FILE_ONLY_ID) continue;
    const handler = allHandlers[id];
    if (!handler) {
      throw new Error(`Unknown language: ${id}`);
    }
    // LP-9a (b1200): the built-in copy of a language that moves to a pack says so, once per language per process.
    if (handler.pack === undefined && movesToPack(id)) noteOnce(`moving-to-pack:${id}`, movingToPackNote(id));
    handlers.push(handler);
  }
  return handlers;
}

/**
 * Every extension the handlers of these language ids read, in id order then each handler's own order, repeats kept
 * (a caller that needs a set dedups). The file-only id adds nothing; throws on an unknown id, as getHandlers does.
 */
export function handlerExtensions(ids: string[]): string[] {
  return getHandlers(ids).flatMap((h) => h.extensions);
}

/** True when the language ids ask for file-only (unparsed) listing. */
export function wantsFileOnly(ids: string[]): boolean {
  return ids.includes(FILE_ONLY_ID);
}

/**
 * Get the handler for a file based on its extension: the first handler that lists it and does not yield it; when every
 * handler that lists it yields it, the first one that lists it. Returns null if no handler lists it.
 */
export function handlerFor(file: string, handlers: LanguageHandler[]): LanguageHandler | null {
  const ext = file.substring(file.lastIndexOf('.'));
  let yielding: LanguageHandler | null = null;
  for (const handler of handlers) {
    if (!handler.extensions.includes(ext)) continue;
    if (!handler.yieldExtensions?.includes(ext)) return handler;
    yielding ??= handler;
  }
  return yielding;
}
