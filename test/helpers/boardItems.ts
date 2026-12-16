import type { BoardFile, BoardItem } from '../../src/types';

// TR-3 (b361): one board item builder for the board-* and cli-board* tests (11 files had their own copy).

/**
 * A board item: id, title `T <id>`, kind task, status planned, empty dependsOn/links/tags, then `over` on top.
 * `over` may hold keys BoardItem does not have (unknown-key and bad-value tests).
 */
export const boardItem = (id: string, over: Partial<BoardItem> | Record<string, unknown> = {}): BoardItem =>
  ({ id, title: `T ${id}`, kind: 'task', status: 'planned', dependsOn: [], links: [], tags: [], ...over }) as BoardItem;

/** A board item as a hand-written file may have it: only id, title `T <id>`, kind and status, then `over` (parser tests). */
export const rawBoardItem = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ id, title: `T ${id}`, kind: 'task', status: 'planned', ...over });

/** A board file with one board `main` ('Main') holding `items`. */
export const oneBoardFile = (items: unknown[]): BoardFile =>
  ({ schemaVersion: 1, boards: [{ id: 'main', name: 'Main', items: items as BoardItem[] }] });
