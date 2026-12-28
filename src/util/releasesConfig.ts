/**
 * The check of config key `releases` (b1373), shared by the config reader and C4MP Lite, which reads the config of a repo
 * from GitHub. No disk: the only Node import is `path`, which the web build has.
 */
import * as path from 'path';

const RELEASES_KEYS = ['notes', 'board', 'tagPattern', 'url', 'targets'];

const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** b1373: errors of config key `releases`. notes stays inside the repo (its text is shown on the page). */
export function validateReleases(releases: unknown, source: string): string[] {
  if (typeof releases !== 'object' || releases === null || Array.isArray(releases)) {
    return [`${source}: releases must be an object with keys ${RELEASES_KEYS.join(', ')}, got ${JSON.stringify(releases)}`];
  }
  const r = releases as Record<string, unknown>;
  const errors = Object.keys(r).filter((k) => !RELEASES_KEYS.includes(k))
    .map((k) => `${source}: releases: unknown key "${k}" (valid: ${RELEASES_KEYS.join(', ')})`);
  const bad = (key: string, must: string) => errors.push(`${source}: releases.${key} must be ${must}, got ${JSON.stringify(r[key])}`);
  if (r.notes !== undefined && r.notes !== null
    && !(isText(r.notes) && !path.isAbsolute(r.notes) && !r.notes.split(/[\\/]/).includes('..'))) {
    bad('notes', 'a path inside the repo or null');
  }
  if (r.board !== undefined && !isText(r.board)) bad('board', 'a non-empty string');
  if (r.tagPattern !== undefined && !(isText(r.tagPattern) && r.tagPattern.includes('{version}'))) bad('tagPattern', 'a string holding {version}');
  if (r.url !== undefined && !(isText(r.url) && /^https?:\/\//.test(r.url))) bad('url', 'an http(s) address');
  if (r.targets === undefined) return errors;
  if (!Array.isArray(r.targets)) {
    bad('targets', 'an array');
    return errors;
  }
  const ids = new Set<string>();
  r.targets.forEach((t: unknown, i) => {
    const at = `${source}: releases.targets[${i}]`;
    const o = (typeof t === 'object' && t !== null ? t : {}) as Record<string, unknown>;
    if (![o.id, o.kind, o.where].every(isText) || (o.label !== undefined && typeof o.label !== 'string')) {
      errors.push(`${at} must have non-empty strings id, kind and where (label optional)`);
      return;
    }
    const id = o.id as string;   // the marks file names it as target:<id>
    if (/[\s#]/.test(id)) errors.push(`${at}.id must have no space or "#", got ${JSON.stringify(id)}`);
    if (ids.has(id)) errors.push(`${at}.id ${JSON.stringify(id)} is used twice`);
    ids.add(id);
  });
  return errors;
}
