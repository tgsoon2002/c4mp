import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import * as zlib from 'zlib';
import { PROJECT_ROOT } from './runCli';

// Phase 39 LP-4b (b1057) test helpers: a tiny tar writer (so tests build any tarball, including hostile ones, without
// `tar`/`npm pack`) and a fake npm registry on 127.0.0.1 (port 0: never K's ports 4170-4269).

export interface TarEntry {
  name: string;
  data?: Buffer | string;
  /** '0' file (default), '5' folder, '1' hard link, '2' symlink, '3' char device, 'x' pax header, 'g' pax global. */
  type?: string;
  linkname?: string;
}

function octal(n: number, len: number): Buffer {
  const b = Buffer.alloc(len);
  b.write(n.toString(8).padStart(len - 1, '0'), 0, 'ascii');
  return b;
}

function header(e: TarEntry, size: number): Buffer {
  const h = Buffer.alloc(512);
  h.write(e.name, 0, 100, 'utf8');
  octal(0o644, 8).copy(h, 100);
  octal(0, 8).copy(h, 108);
  octal(0, 8).copy(h, 116);
  octal(size, 12).copy(h, 124);
  octal(0, 12).copy(h, 136);
  h.fill(0x20, 148, 156);
  h.write(e.type ?? '0', 156, 1, 'ascii');
  if (e.linkname) h.write(e.linkname, 157, 100, 'utf8');
  h.write('ustar\0', 257, 'ascii');
  h.write('00', 263, 'ascii');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return h;
}

/** A tar stream (not gzipped). `claimSize`: lie about the size of the first file (truncation tests). */
export function buildTar(entries: TarEntry[], opts: { claimSize?: number; noEnd?: boolean } = {}): Buffer {
  const parts: Buffer[] = [];
  entries.forEach((e, i) => {
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '');
    parts.push(header(e, i === 0 && opts.claimSize !== undefined ? opts.claimSize : data.length));
    if (data.length > 0) parts.push(data, Buffer.alloc((512 - (data.length % 512)) % 512));
  });
  if (!opts.noEnd) parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

export function buildTgz(entries: TarEntry[], opts: { claimSize?: number; noEnd?: boolean } = {}): Buffer {
  return zlib.gzipSync(buildTar(entries, opts));
}

const TOY = path.join(PROJECT_ROOT, 'test', 'fixtures', 'packs', 'toy');

/** The toy pack as an npm tarball (`package/...`), optionally with another version / extra entries. */
export function toyTgz(opts: { version?: string; extra?: TarEntry[]; edit?: (manifest: Record<string, any>) => void } = {}): Buffer {
  const manifest = JSON.parse(fs.readFileSync(path.join(TOY, 'c4mp-pack.json'), 'utf8'));
  if (opts.version) manifest.version = opts.version;
  opts.edit?.(manifest);
  return buildTgz([
    { name: 'package/c4mp-pack.json', data: JSON.stringify(manifest, null, 2) },
    { name: 'package/index.js', data: fs.readFileSync(path.join(TOY, 'index.js')) },
    { name: 'package/grammars/python.wasm', data: fs.readFileSync(path.join(TOY, 'grammars', 'python.wasm')) },
    ...(opts.extra ?? []),
  ]);
}

export const sri = (bytes: Uint8Array): string => 'sha512-' + crypto.createHash('sha512').update(bytes).digest('base64');

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

export interface VersionOpts {
  /** The integrity the packument claims; default the real one of `tgz`. */
  integrity?: string;
  /** Replace the tarball response. */
  handler?: Handler;
  /** The tarball URL as the packument gives it; default this server. */
  tarballUrl?: string;
}

/** A fake npm registry: packuments and tarballs from memory, every request recorded. */
export class FakeRegistry {
  server!: http.Server;
  base = '';
  requests: { path: string; authorization: string | undefined }[] = [];
  tarballRequests = 0;
  private packs = new Map<string, { tags: Record<string, string>; versions: Map<string, VersionOpts & { tgz: Buffer }> }>();
  private routes = new Map<string, Handler>();

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>((ok) => this.server.listen(0, '127.0.0.1', ok));
    this.base = `http://127.0.0.1:${(this.server.address() as { port: number }).port}/`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((ok) => this.server.close(() => ok()));
  }

  tarballPath(name: string, version: string): string {
    return `/${name}/-/${name.split('/').pop()}-${version}.tgz`;
  }

  addVersion(name: string, version: string, tgz: Buffer, opts: VersionOpts = {}): void {
    const p = this.packs.get(name) ?? { tags: {}, versions: new Map() };
    p.versions.set(version, { ...opts, tgz });
    this.packs.set(name, p);
  }

  setTag(name: string, tag: string, version: string): void { this.packs.get(name)!.tags[tag] = version; }
  /** Serve this exact path with `handler`. */
  route(urlPath: string, handler: Handler): void { this.routes.set(urlPath, handler); }
  reset(): void { this.packs.clear(); this.routes.clear(); this.requests = []; this.tarballRequests = 0; }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
    this.requests.push({ path: url, authorization: req.headers.authorization });
    const route = this.routes.get(url);
    if (route) return route(req, res);
    for (const [name, p] of this.packs) {
      if (url === `/${name}`) {
        const versions: Record<string, unknown> = {};
        for (const [v, o] of p.versions) {
          versions[v] = { name, version: v, dist: { tarball: o.tarballUrl ?? this.base.replace(/\/$/, '') + this.tarballPath(name, v), integrity: o.integrity ?? sri(o.tgz) } };
        }
        res.setHeader('content-type', 'application/json');
        return void res.end(JSON.stringify({ name, 'dist-tags': p.tags, versions }));
      }
      for (const [v, o] of p.versions) {
        if (url === this.tarballPath(name, v)) {
          this.tarballRequests++;
          if (o.handler) return o.handler(req, res);
          res.setHeader('content-length', String(o.tgz.length));
          return void res.end(o.tgz);
        }
      }
    }
    res.statusCode = 404;
    res.end('{"error":"not found"}');
  }
}
