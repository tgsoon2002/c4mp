// "Who are you?" rows and the first-run rule. Pure: no `vscode` import. pickMe.ts (adapter) uses it.
export type MeSource = 'env' | 'file' | 'git' | 'none';

export const TYPE_A_NAME = 'Type a name...';

/** `ask` is true only when the name came from git (or nowhere) and matches no owner seen on the boards. */
export function meRows(me: string | null, source: MeSource, owners: string[]): { ask: boolean; rows: string[] } {
  const rows = [...[...owners].sort((a, b) => a.localeCompare(b)), TYPE_A_NAME];
  if (source !== 'git' && source !== 'none') return { ask: false, rows };
  const m = me === null ? '' : me.trim().toLowerCase();
  const matches = m !== '' && owners.some((o) => o.trim().toLowerCase() === m);
  return { ask: !matches, rows };
}

/** Same rule as `config set me`: 1 to 64 characters, no control character. null = fine. */
export function validateMeName(text: string): string | null {
  const t = text.trim();
  if (t.length < 1 || t.length > 64) return 'Use 1 to 64 characters.';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(t)) return 'No control characters.';
  return null;
}

/** Label prefix of the row that offers the typed text as a name: `Use "<name>"`. */
export const USE_TYPED_PREFIX = 'Use "';

/**
 * The extra row for text typed into the "Who are you?" pick list: `Use "<trimmed text>"` when the text is a valid
 * name (validateMeName) and equals no existing row (case ignored; TYPE_A_NAME is not a name). Else null.
 */
export function typedRow(text: string, rows: readonly string[]): string | null {
  const t = text.trim();
  if (validateMeName(t) !== null) return null;
  const low = t.toLowerCase();
  if (rows.some((r) => r !== TYPE_A_NAME && r.trim().toLowerCase() === low)) return null;
  return `${USE_TYPED_PREFIX}${t}"`;
}

/** The name inside a typedRow label (`Use "<name>"`), or null when the label is not one. */
export function nameOfTypedRow(label: string): string | null {
  if (!label.startsWith(USE_TYPED_PREFIX) || !label.endsWith('"')) return null;
  const name = label.slice(USE_TYPED_PREFIX.length, -1);
  return name === '' ? null : name;
}

/**
 * The pick-list rows for the typed value: the typedRow first, but LAST among the owners (before TYPE_A_NAME) when an
 * owner row contains the trimmed value (case ignored), so Enter keeps picking that owner. No typedRow: rows unchanged.
 */
export function pickRows(value: string, rows: readonly string[]): string[] {
  const typed = typedRow(value, rows);
  if (typed === null) return [...rows];
  const low = value.trim().toLowerCase();
  const owners = rows.filter((r) => r !== TYPE_A_NAME);
  if (!owners.some((o) => o.toLowerCase().includes(low))) return [typed, ...rows];
  return [...owners, typed, ...rows.filter((r) => r === TYPE_A_NAME)];
}
