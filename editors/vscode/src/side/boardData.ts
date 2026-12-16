// Board data for the side view: parse `c4mp board list --json`, filter, owners. Pure: no `vscode` import.
export type ItemStatus = 'planned' | 'in-progress' | 'done' | 'abandoned';

export interface BoardItem {
  id: string;
  title: string;
  status: string;
  owner: string | null;
  board: string;
}

export interface BoardChips {
  who: 'mine' | 'all';
  status: { 'in-progress': boolean; planned: boolean };
}

interface RawItem {
  id?: unknown;
  title?: unknown;
  status?: unknown;
  owner?: unknown;
}

/** Parses `board list --json`. Throws `Error('not a board list')` for a shape without `boards`. */
export function parseBoardList(json: string): BoardItem[] {
  const data = JSON.parse(json) as { boards?: { id?: unknown; items?: RawItem[] }[] } | null;
  if (!data || !Array.isArray(data.boards)) throw new Error('not a board list');
  const out: BoardItem[] = [];
  for (const b of data.boards) {
    const board = typeof b.id === 'string' ? b.id : '';
    for (const it of Array.isArray(b.items) ? b.items : []) {
      if (typeof it.id !== 'string') continue;
      out.push({
        id: it.id,
        title: typeof it.title === 'string' ? it.title : '',
        status: typeof it.status === 'string' ? it.status : 'planned',
        owner: typeof it.owner === 'string' && it.owner.trim() !== '' ? it.owner : null,
        board,
      });
    }
  }
  return out;
}

/** The board ids of a `board list --json` text (for the New item board pick). */
export function parseBoardIds(json: string): string[] {
  const data = JSON.parse(json) as { boards?: { id?: unknown }[] } | null;
  if (!data || !Array.isArray(data.boards)) throw new Error('not a board list');
  return data.boards.map((b) => b.id).filter((i): i is string => typeof i === 'string');
}

const norm = (s: string): string => s.trim().toLowerCase();

/** Mine/All and the status chips. Done and abandoned are never shown; an item without owner shows only under All. */
export function filterBoard(items: BoardItem[], me: string | null, chips: BoardChips): BoardItem[] {
  const anyChip = chips.status['in-progress'] || chips.status.planned;
  return items.filter((it) => {
    if (it.status !== 'planned' && it.status !== 'in-progress') return false;
    if (anyChip && !((chips.status['in-progress'] && it.status === 'in-progress') || (chips.status.planned && it.status === 'planned'))) return false;
    if (chips.who === 'mine') return me !== null && it.owner !== null && norm(it.owner) === norm(me);
    return true;
  });
}

/** Distinct owners, first spelling kept, sorted. */
export function ownersSeen(items: BoardItem[]): string[] {
  const seen = new Map<string, string>();
  for (const it of items) {
    if (it.owner === null) continue;
    const k = norm(it.owner);
    if (!seen.has(k)) seen.set(k, it.owner.trim());
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}
