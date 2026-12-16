import { createHash, randomUUID } from 'crypto';
import { log } from '../log';

/**
 * The uid vocabulary of plan elements (b512 ARR-EN-1, row N2): the metadata key, its shape, and how a new one is made.
 * Foundation: moved here from c4/ids.ts (which keeps backfillUids) so Checks, Plan generation, Map model and the
 * Services use it without importing Plan files.
 */

/** Metadata key that holds an element's stable uid. */
export const UID_KEY = 'uid';

/** Shape of a uid (lowercase UUID, any version). */
export const UID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Make a new random uid. */
export function newUid(): string {
  const uid = randomUUID();
  log('ids', 'new uid', { uid });
  return uid;
}

/**
 * b1169: a uid derived from `key` (sha256, written as a version-5-style UUID, so it matches UID_RE). The same key
 * gives the same uid: plan apply derives the uid of an added element from (plan content, op index, fqn), so its dry
 * run prints the uid --yes writes. A different plan or a different op gives another uid.
 */
export function derivedUid(key: string): string {
  const h = createHash('sha256').update(key).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  const uid = `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
  log('ids', 'derived uid', { uid });
  return uid;
}
