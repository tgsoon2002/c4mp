/**
 * A small LSP client over a pair of streams (Phase 17 E2, b812): requests with ids and time-outs, notifications both
 * ways, and answers to the server's own requests. Used by the stdio tests now and by the VS Code extension later
 * (`c4mp lsp` as a child process: input = its stdout, output = its stdin), so it imports only Node built-ins,
 * ./framing and src/util/jsonRpc.ts, never `vscode`.
 */
import type { Readable, Writable } from 'stream';
import { classifyMessage, isRpcId, rpcError, rpcResult, RpcError, RPC_CODES, type RpcId } from '../util/jsonRpc';
import { isObj } from '../util/obj';
import { createMessageReader, encodeMessage } from './framing';
import { errorText } from '../util/text';

/** Default time-out of one request. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export interface LspClientOptions {
  /** A notification from the server (textDocument/publishDiagnostics, window/logMessage, ...). */
  onNotification(method: string, params: unknown): void;
  /**
   * A request from the server; its return value (or the value its promise resolves with) is the result. A thrown
   * RpcError is answered with its code; any other throw with -32603. Without it every server request gets -32601.
   */
  onRequest?(method: string, params: unknown): unknown;
  /** Bytes or messages from the server that could not be used (framing errors, invalid messages, unknown ids). */
  onError?(err: Error): void;
  /** Cap on one message body from the server (see createMessageReader). */
  maxBytes?: number;
}

export interface LspClient {
  /** Sends a request; resolves with its result, rejects with RpcError on an error answer, or on time-out or close. */
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>;
  notify(method: string, params: unknown): void;
  /** Stops reading `input` and rejects the open requests. The streams stay open: the caller owns them. */
  close(): void;
}

interface Pending {
  method: string;
  resolve(v: unknown): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export function createLspClient(input: Readable, output: Writable, opts: LspClientOptions): LspClient {
  const pending = new Map<RpcId, Pending>();
  let nextId = 1;
  let closedWhy: string | null = null;
  const report = (err: Error): void => opts.onError?.(err);
  const send = (msg: unknown): void => {
    if (closedWhy === null) output.write(encodeMessage(msg));
  };

  const settle = (id: RpcId): Pending | undefined => {
    const p = pending.get(id);
    if (p) {
      clearTimeout(p.timer);
      pending.delete(id);
    }
    return p;
  };

  const onResponse = (msg: Record<string, unknown>): void => {
    const p = isRpcId(msg.id) ? settle(msg.id) : undefined;
    if (!p) {
      report(new Error(`LSP answer for an unknown request id ${JSON.stringify(msg.id)}`));
      return;
    }
    if ('error' in msg) {
      const e = isObj(msg.error) ? msg.error : {};
      const code = typeof e.code === 'number' ? e.code : RPC_CODES.internal;
      const message = typeof e.message === 'string' ? e.message : `LSP request '${p.method}' failed`;
      p.reject(new RpcError(code, message, e.data));
    } else {
      p.resolve(msg.result);
    }
  };

  const answerServer = (id: RpcId, method: string, params: unknown): void => {
    if (!opts.onRequest) {
      send(rpcError(id, RPC_CODES.methodNotFound, `Method not found: ${method}`));
      return;
    }
    const handler = opts.onRequest;
    new Promise<unknown>((resolve) => resolve(handler(method, params))).then(
      (result) => send(rpcResult(id, result === undefined ? null : result)),
      (e: unknown) =>
        send(
          e instanceof RpcError
            ? rpcError(id, e.code, e.message, e.data)
            : rpcError(id, RPC_CODES.internal, errorText(e)),
        ),
    );
  };

  const onMessage = (raw: unknown): void => {
    if (closedWhy !== null) return;
    const m = classifyMessage(raw);
    if (m.kind === 'response') onResponse(m.msg);
    else if (m.kind === 'notification') opts.onNotification(m.method, m.params);
    else if (m.kind === 'request') answerServer(m.id, m.method, m.params);
    else report(new RpcError(RPC_CODES.invalidRequest, m.message, { id: m.id }));
  };

  const reader = createMessageReader(onMessage, report, { maxBytes: opts.maxBytes });
  const onData = (chunk: Buffer | string): void => reader(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  const onEnd = (): void => shut('the LSP server closed the connection');

  function shut(why: string): void {
    if (closedWhy !== null) return;
    closedWhy = why;
    input.off('data', onData);
    input.off('end', onEnd);
    input.off('close', onEnd);
    for (const id of [...pending.keys()]) settle(id)?.reject(new Error(`LSP request failed: ${why}`));
  }

  input.on('data', onData);
  input.on('end', onEnd);
  input.on('close', onEnd);

  return {
    request(method, params, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
      if (closedWhy !== null) return Promise.reject(new Error(`LSP request failed: ${closedWhy}`));
      const id = nextId++;
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (!settle(id)) return;
          send({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id } });
          reject(new Error(`LSP request '${method}' timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        pending.set(id, { method, resolve, reject, timer });
        send({ jsonrpc: '2.0', id, method, params });
      });
    },
    notify(method, params) {
      send({ jsonrpc: '2.0', method, params });
    },
    close() {
      shut('the client was closed');
    },
  };
}
