/**
 * LSP base protocol framing (Phase 17 E2, b812): every message is a header block and a JSON body,
 *
 *   Content-Length: <bytes>\r\n
 *   [Other-Header: value\r\n ...]
 *   \r\n
 *   <UTF-8 JSON, exactly <bytes> bytes>
 *
 * Content-Length counts bytes of the UTF-8 body, not characters. Other headers (Content-Type) are read and ignored.
 * Only Node built-ins and src/util/jsonRpc.ts: the VS Code extension compiles this file too (no `vscode` import).
 */
import { RpcError, RPC_CODES } from '../util/jsonRpc';

/** Default cap on one body: a bigger Content-Length is refused and its bytes are skipped, never buffered. */
export const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
/** Cap on one header block (up to the blank line). Real headers are under 100 bytes. */
export const MAX_HEADER_BYTES = 8 * 1024;

const HEADER_END = Buffer.from('\r\n\r\n', 'latin1');

/** Why the reader refused bytes; sent as `data.reason` of the RpcError given to onError. */
export type FramingErrorReason = 'header' | 'too-large' | 'json';

function framingError(reason: FramingErrorReason, message: string): RpcError {
  return new RpcError(RPC_CODES.parse, message, { reason });
}

/** One message on the wire: the header with the UTF-8 byte length of the JSON, then the JSON. */
export function encodeMessage(msg: unknown): Buffer {
  const json = JSON.stringify(msg);
  if (json === undefined) throw new TypeError('encodeMessage: the message has no JSON form');
  const body = Buffer.from(json, 'utf8');
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'latin1'), body]);
}

/** The body length of one header block, or the error text. Header names are case-insensitive. */
function parseHeader(block: string): number | string {
  let length: number | null = null;
  for (const line of block.split('\r\n')) {
    const colon = line.indexOf(':');
    if (colon <= 0) return `bad header line '${line.slice(0, 80)}'`;
    if (line.slice(0, colon).trim().toLowerCase() !== 'content-length') continue;
    const value = line.slice(colon + 1).trim();
    if (!/^\d{1,15}$/.test(value)) return `bad Content-Length '${value.slice(0, 40)}'`;
    const n = Number(value);
    if (length !== null && length !== n) return 'two different Content-Length headers';
    length = n;
  }
  return length === null ? 'header without Content-Length' : length;
}

/**
 * A push reader: call the returned function with each chunk as it arrives (a stream's 'data' event). It handles
 * several messages in one chunk and one message split over many chunks (inside the header or inside a multi-byte
 * character). Every refusal goes to onError as an RpcError with code -32700 and `data.reason`, and the reader goes
 * on with the next bytes:
 * - 'header': no Content-Length, a bad value or line (the header block is dropped), or no blank line within
 *   MAX_HEADER_BYTES (the buffered bytes are dropped);
 * - 'too-large': Content-Length over `maxBytes` (default DEFAULT_MAX_BYTES); that many bytes are skipped;
 * - 'json': the body is not JSON.
 * A throw from onMessage is not caught; the reader state is already past that message.
 */
export function createMessageReader(
  onMessage: (msg: unknown) => void,
  onError: (err: Error) => void,
  opts: { maxBytes?: number } = {},
): (chunk: Buffer) => void {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  let parts: Buffer[] = [];
  let size = 0;
  let need = -1; // body length once a header is read; -1 while reading a header
  let skip = 0; // bytes of a refused body still to drop

  const joined = (): Buffer => {
    const all = parts.length === 1 ? parts[0] : Buffer.concat(parts, size);
    parts = [all];
    return all;
  };
  const keep = (rest: Buffer): void => {
    parts = rest.length > 0 ? [rest] : [];
    size = rest.length;
  };

  const drain = (): void => {
    for (;;) {
      if (skip > 0) {
        const n = Math.min(skip, size);
        skip -= n;
        keep(joined().subarray(n));
        if (skip > 0) return;
      }
      if (need < 0) {
        if (size === 0) return;
        const buf = joined();
        const end = buf.indexOf(HEADER_END);
        if (end < 0) {
          if (size > MAX_HEADER_BYTES) {
            keep(Buffer.alloc(0));
            onError(framingError('header', `header longer than ${MAX_HEADER_BYTES} bytes without a blank line`));
          }
          return;
        }
        const parsed = parseHeader(buf.toString('latin1', 0, end));
        keep(buf.subarray(end + HEADER_END.length));
        if (typeof parsed === 'string') {
          onError(framingError('header', parsed));
          continue;
        }
        if (parsed > maxBytes) {
          skip = parsed;
          onError(framingError('too-large', `Content-Length ${parsed} is over the limit of ${maxBytes} bytes`));
          continue;
        }
        need = parsed;
      }
      if (size < need) return;
      const buf = joined();
      const body = buf.subarray(0, need);
      keep(buf.subarray(need));
      need = -1;
      let msg: unknown;
      try {
        msg = JSON.parse(body.toString('utf8'));
      } catch (e) {
        onError(framingError('json', `Parse error: ${(e as Error).message}`));
        continue;
      }
      onMessage(msg);
    }
  };

  return (chunk: Buffer): void => {
    if (chunk.length === 0) return;
    parts.push(chunk);
    size += chunk.length;
    drain();
  };
}
