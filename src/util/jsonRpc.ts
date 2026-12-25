/**
 * JSON-RPC 2.0 parts that do not depend on a framing: message shapes, error codes, the checks of one parsed
 * message, the answer builders, and the stdout guard. E1 (b811): taken out of src/mcp/server.ts (one JSON message
 * per line) so `c4mp lsp` (Content-Length framing, Phase 17 E2) uses the same rules. No npm dependency; the VS Code
 * extension compiles this file too.
 *
 * Rules kept from the MCP server: ids are a string or a finite number and are echoed exactly; a message without an
 * `id` key is a notification and is never answered; batch arrays are refused (-32600).
 */
import { isObj } from './obj';

/** A request id. `null` appears only in answers to messages whose id could not be read. */
export type RpcId = string | number;

/** The one table of codes for MCP and LSP (JSON-RPC 2.0, plus the LSP 3.17 codes). */
export const RPC_CODES = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  serverNotInitialized: -32002,
  requestCancelled: -32800,
} as const;

export interface RpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface RpcErrorResponse {
  jsonrpc: '2.0';
  id: RpcId | null;
  error: RpcErrorObject;
}

export interface RpcResultResponse {
  jsonrpc: '2.0';
  id: RpcId;
  result: unknown;
}

/** One parsed message, sorted by the JSON-RPC rules (see classifyMessage). */
export type RpcIncoming =
  | { kind: 'request'; id: RpcId; method: string; params: unknown }
  | { kind: 'notification'; method: string; params: unknown }
  | { kind: 'response'; msg: Record<string, unknown> }
  | { kind: 'invalid'; id: RpcId | null; message: string };

/** The error a method handler throws; the server answers it with rpcError(id, code, message, data). */
export class RpcError extends Error {
  constructor(public code: number, message: string, public data?: unknown) {
    super(message);
  }
}

export function isRpcId(v: unknown): v is RpcId {
  return typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
}

/**
 * b1117: reads the top-level `id` of a JSON object text WITHOUT parsing the whole text, so a message too long to
 * parse (or cut short because it is too long) can still be answered with its id. Walks the text once, skipping
 * strings, tracking {} [] depth; at depth 1 a string `"id"` followed by `:` and a string or number value gives the id.
 * Returns null when the id is not in the text (or the text ends before it), per JSON-RPC (id null).
 */
export function scanTopLevelId(text: string): RpcId | null {
  let depth = 0;
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    else if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      if (j >= n) return null; // string cut off by the end of the text
      if (depth === 1 && j - i === 3 && text.slice(i, j + 1) === '"id"') {
        let k = j + 1;
        while (k < n && /\s/.test(text[k])) k++;
        if (text[k] === ':') {
          k++;
          while (k < n && /\s/.test(text[k])) k++;
          if (text[k] === '"') {
            let e = k + 1;
            while (e < n && text[e] !== '"') e += text[e] === '\\' ? 2 : 1;
            if (e >= n) return null;
            try {
              const v: unknown = JSON.parse(text.slice(k, e + 1));
              return typeof v === 'string' ? v : null;
            } catch {
              return null;
            }
          }
          const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(k, k + 64));
          if (m && k + m[0].length < n) {
            const v = Number(m[0]);
            return Number.isFinite(v) ? v : null;
          }
        }
        return null;
      }
      i = j;
    }
    i++;
  }
  return null;
}

/** The error answer; `data` is present only when given. Key order is fixed (answers are compared as bytes). */
export function rpcError(id: RpcId | null, code: number, message: string, data?: unknown): RpcErrorResponse {
  const error: RpcErrorObject = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: '2.0', id, error };
}

export function rpcResult(id: RpcId, result: unknown): RpcResultResponse {
  return { jsonrpc: '2.0', id, result };
}

/**
 * The JSON-RPC checks of one parsed message, in this order:
 * an array -> invalid (batches not supported); not an object or no `jsonrpc: "2.0"` -> invalid;
 * `method` not a string -> a response when it has an `id` key and `result` or `error`, else invalid (with the id
 * when it is valid); no `id` key -> notification; an id that is not a string or finite number -> invalid; else a
 * request. An invalid message is answered with -32600 and its `id` (null when unknown).
 */
export function classifyMessage(msg: unknown): RpcIncoming {
  if (Array.isArray(msg)) return { kind: 'invalid', id: null, message: 'Batch requests are not supported' };
  if (!isObj(msg) || msg.jsonrpc !== '2.0') return { kind: 'invalid', id: null, message: 'Invalid Request' };
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
  if (typeof msg.method !== 'string') {
    if (hasId && ('result' in msg || 'error' in msg)) return { kind: 'response', msg };
    return { kind: 'invalid', id: hasId && isRpcId(msg.id) ? msg.id : null, message: 'Invalid Request: method must be a string' };
  }
  if (!hasId) return { kind: 'notification', method: msg.method, params: msg.params };
  if (!isRpcId(msg.id)) return { kind: 'invalid', id: null, message: 'Invalid Request: id must be a string or number' };
  return { kind: 'request', id: msg.id, method: msg.method, params: msg.params };
}

/**
 * While a protocol owns stdout, console.log/info/debug go to `sink` (strings as is, other values as JSON, joined
 * by a space): src/log.ts prints C4MP_DEBUG lines with console.log and would corrupt the stream. Returns the undo,
 * which puts the saved functions back (safe to call more than once).
 */
export function guardStdout(sink: (line: string) => void): () => void {
  const saved = { log: console.log, info: console.info, debug: console.debug };
  const toSink = (...a: unknown[]): void => sink(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  console.log = console.info = console.debug = toSink;
  return () => {
    console.log = saved.log;
    console.info = saved.info;
    console.debug = saved.debug;
  };
}
