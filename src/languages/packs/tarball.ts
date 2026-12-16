import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

// Phase 39 LP-4b (b1057): the safe unpacker for npm tarballs (.tgz). Node's zlib plus a small ustar/pax reader, no
// dependency. It never runs anything and never creates a link: only plain files and folders are written, each with an
// exclusive create (`wx`, which never follows a link) inside a folder the caller made fresh and empty.
//
// Refused (the whole unpack, with the entry named): an absolute path, a `..` segment, an empty or `.` segment, a
// backslash or drive letter or NUL in a name, a symlink or hard link or device or fifo entry, two entries with the
// same path (or a file where a folder is needed), a file named like the cache marker, more files than `maxFiles`, a
// file or the whole tree above the byte caps (the gunzip itself stops at `maxUnpackedBytes`: zip bombs), a damaged
// header (checksum), an archive that ends inside an entry. The first path segment of every entry (npm's `package/`)
// is stripped.

/** Caps for one unpack. */
export interface TarLimits {
  /** Most files and folders (entries) accepted. */
  maxEntries: number;
  /** Most bytes of all file contents together, and of the uncompressed tar stream. */
  maxUnpackedBytes: number;
}

export const DEFAULT_TAR_LIMITS: TarLimits = { maxEntries: 2000, maxUnpackedBytes: 200 * 1024 * 1024 };

/** The file c4mp writes into every cached pack (npm.ts); a tarball may not contain it. */
export const CACHE_MARKER_FILE = '.c4mp-fetched.json';

/** An unsafe or damaged tarball; `message` names the entry and the rule. */
export class TarballError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TarballError';
  }
}

const BLOCK = 512;

function cString(buf: Buffer, start: number, len: number): string {
  const end = buf.indexOf(0, start);
  return buf.toString('utf8', start, end >= 0 && end < start + len ? end : start + len);
}

function octal(buf: Buffer, start: number, len: number, what: string): number {
  const text = cString(buf, start, len).trim();
  if (text === '') return 0;
  if (!/^[0-7]+$/.test(text)) throw new TarballError(`damaged tarball: bad ${what} field`);
  return parseInt(text, 8);
}

/** Pax extended header records `<len> <key>=<value>\n` -> map. */
function paxRecords(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let at = 0;
  while (at < data.length) {
    const sp = data.indexOf(0x20, at);
    if (sp < 0) break;
    const len = Number(data.toString('utf8', at, sp));
    if (!Number.isInteger(len) || len <= 0 || at + len > data.length) throw new TarballError('damaged tarball: bad pax header');
    const rec = data.toString('utf8', sp + 1, at + len - 1);
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    at += len;
  }
  return out;
}

/** The relative path inside the pack for a raw entry name, or throws the refusal. `raw`: the name as in the tarball. */
export function safeEntryPath(raw: string): string {
  const shown = JSON.stringify(raw.length > 120 ? raw.slice(0, 120) + '...' : raw);
  if (raw.includes('\0')) throw new TarballError(`unsafe tarball entry ${shown}: NUL in the name`);
  if (raw.includes('\\')) throw new TarballError(`unsafe tarball entry ${shown}: backslash in the name`);
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) throw new TarballError(`unsafe tarball entry ${shown}: absolute path`);
  const parts = raw.split('/');
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();   // folder entries end in '/'
  if (parts.some((p) => p === '..')) throw new TarballError(`unsafe tarball entry ${shown}: '..' in the path`);
  if (parts.some((p) => p === '' || p === '.')) throw new TarballError(`unsafe tarball entry ${shown}: empty or '.' segment in the path`);
  return parts.slice(1).join('/');   // npm's `package/` (whatever the first segment is) is stripped
}

/** What extractTarball did. */
export interface ExtractResult {
  /** Relative paths (with `/`) of the files written, sorted. */
  files: string[];
}

/**
 * Unpacks the gzipped tar `tgz` into `destDir`, which must exist and be empty (the caller's fresh temp folder).
 * Throws TarballError on the first unsafe or damaged entry; the caller removes `destDir` then. Synchronous.
 */
export function extractTarball(tgz: Uint8Array, destDir: string, limits: Partial<TarLimits> = {}): ExtractResult {
  const lim = { ...DEFAULT_TAR_LIMITS, ...limits };
  let tar: Buffer;
  try {
    tar = zlib.gunzipSync(tgz, { maxOutputLength: lim.maxUnpackedBytes + 64 * 1024 });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) {
      throw new TarballError(`tarball unpacks to more than ${lim.maxUnpackedBytes} bytes (limit)`);
    }
    throw new TarballError(`tarball is not a complete gzip file: ${(err as Error).message}`);
  }

  const root = fs.realpathSync(destDir);
  if (fs.readdirSync(root).length > 0) throw new TarballError(`internal: unpack folder ${destDir} is not empty`);
  const kinds = new Map<string, 'file' | 'dir'>();   // every relative path written -> kind
  const files: string[] = [];
  let entries = 0;
  let total = 0;
  let at = 0;
  let pendingPath: string | undefined;
  let ended = false;

  const ensureDir = (rel: string): void => {
    if (rel === '') return;
    const parts = rel.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const sub = parts.slice(0, i).join('/');
      const k = kinds.get(sub);
      if (k === 'file') throw new TarballError(`unsafe tarball entry "${sub}": a file and a folder have the same path`);
      if (k === undefined) {
        fs.mkdirSync(path.join(root, sub), { mode: 0o755 });
        kinds.set(sub, 'dir');
      }
    }
  };

  while (at + BLOCK <= tar.length) {
    const h = tar.subarray(at, at + BLOCK);
    if (h.every((b) => b === 0)) { ended = true; break; }
    // header checksum: sum of all bytes with the checksum field read as spaces
    const want = octal(h, 148, 8, 'checksum');
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    if (sum !== want) throw new TarballError('damaged tarball: header checksum mismatch');

    const size = octal(h, 124, 12, 'size');
    const type = String.fromCharCode(h[156] === 0 ? 0x30 : h[156]);
    let name = cString(h, 0, 100);
    if (cString(h, 257, 6).startsWith('ustar')) {
      const prefix = cString(h, 345, 155);
      if (prefix) name = `${prefix}/${name}`;
    }
    const dataStart = at + BLOCK;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) throw new TarballError(`tarball ends inside the entry ${JSON.stringify(name)} (truncated)`);
    at = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'x') {   // pax header for the next entry: only `path` matters here; a linkpath is irrelevant (links are refused)
      const rec = paxRecords(tar.subarray(dataStart, dataEnd));
      if (rec.path) pendingPath = rec.path;
      continue;
    }
    if (type === 'g') continue;   // pax global header (npm writes one with the git head): comment only
    if (type === 'L') { pendingPath = cString(tar.subarray(dataStart, dataEnd), 0, size); continue; }   // GNU long name
    if (pendingPath !== undefined) { name = pendingPath; pendingPath = undefined; }

    if (type === '2' || type === '1') {
      throw new TarballError(`unsafe tarball entry ${JSON.stringify(name)}: ${type === '2' ? 'symbolic' : 'hard'} link (links are not allowed in a pack)`);
    }
    if (type !== '0' && type !== '5' && type !== '7') {
      throw new TarballError(`unsafe tarball entry ${JSON.stringify(name)}: entry type '${type}' (only files and folders are allowed)`);
    }
    const rel = safeEntryPath(name);
    if (++entries > lim.maxEntries) throw new TarballError(`tarball has more than ${lim.maxEntries} entries (limit)`);
    if (rel === '') {
      if (type === '5') continue;   // the top folder itself
      throw new TarballError(`unsafe tarball entry ${JSON.stringify(name)}: a file outside the package folder`);
    }
    if (type === '5') {
      if (kinds.get(rel) === 'file') throw new TarballError(`unsafe tarball entry ${JSON.stringify(name)}: a file and a folder have the same path`);
      ensureDir(rel);
      continue;
    }
    if (rel === CACHE_MARKER_FILE) throw new TarballError(`unsafe tarball entry ${JSON.stringify(name)}: reserved name`);
    if (kinds.has(rel)) throw new TarballError(`unsafe tarball entry ${JSON.stringify(name)}: the path appears twice`);
    total += size;
    if (total > lim.maxUnpackedBytes) throw new TarballError(`tarball files add up to more than ${lim.maxUnpackedBytes} bytes (limit)`);
    ensureDir(rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
    const target = path.join(root, rel);
    // `wx`: exclusive create, refuses an existing file and never follows a link. Mode 0444: read-only once unpacked.
    const fd = fs.openSync(target, 'wx', 0o444);
    try {
      fs.writeSync(fd, tar, dataStart, size);
    } finally {
      fs.closeSync(fd);
    }
    kinds.set(rel, 'file');
    files.push(rel);
  }
  if (!ended && at < tar.length) throw new TarballError('tarball ends inside a header (truncated)');
  if (!ended && entries === 0) throw new TarballError('tarball is empty');
  return { files: files.sort() };
}
