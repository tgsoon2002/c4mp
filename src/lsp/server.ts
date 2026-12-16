/**
 * The core of `c4mp lsp` (Phase 17 E5, b815): an LSP 3.17 server over a pair of streams. It reads frames with
 * ./framing (createMessageReader), sorts each message with the shared JSON-RPC rules (src/util/jsonRpc.ts) and
 * handles one message at a time, in order. It knows nothing about checks: the injected `checker` (E6,
 * src/lsp/checker.ts) runs them and sends diagnostics and log lines back through the LspPublisher it is given.
 *
 * Lifecycle (LSP 3.17):
 * - before `initialize`: every request gets -32002, notifications are dropped, `exit` ends with code 1;
 * - `initialize` answers the capabilities and serverInfo (once; a second one gets -32600), `initialized` starts the
 *   checker;
 * - `shutdown` stops the checker and answers null; after it every request gets -32600 and only `exit` counts;
 * - `exit` (or the end of the input) ends serving: code 0 after `shutdown`, else 1.
 * Unknown requests get -32601; unknown notifications (also `$/...`) are ignored. `$/cancelRequest` is read on
 * arrival: a request still waiting for its turn is answered with -32800; a running one is answered as usual.
 *
 * stdout carries only LSP frames: while serving, console.log/info/debug go to the log (guardStdout).
 */
import type { Readable, Writable } from 'stream';
import type { Severity } from '../types';
import { classifyMessage, guardStdout, isRpcId, rpcError, rpcResult, RpcError, RPC_CODES, type RpcId, type RpcIncoming } from '../util/jsonRpc';
import { isObj } from '../util/obj';
import { createMessageReader, encodeMessage } from './framing';
import { errorText } from '../util/text';

/** The one command of workspace/executeCommand: a check now, without the fingerprint skip. */
export const CHECK_COMMAND = 'c4mp.check';

/** The `capabilities` of the initialize answer (Phase 17 plan 4.1): push diagnostics, saves only, one command. */
export const LSP_CAPABILITIES = {
  textDocumentSync: { openClose: true, change: 0, save: { includeText: false } },
  executeCommandProvider: { commands: [CHECK_COMMAND] },
};

/** window/logMessage `type`: 1 error, 2 warning, 3 info, 4 log. */
export type LspLogType = 1 | 2 | 3 | 4;

/** What the checker may send to the client. Calls after the end of serving are dropped. */
export interface LspPublisher {
  /** textDocument/publishDiagnostics for one file URI; an empty list clears the file in the editor. */
  diagnostics(uri: string, diagnostics: readonly unknown[]): void;
  /** window/logMessage (default type 3, info). */
  log(message: string, type?: LspLogType): void;
}

/** The counts of one check run; E6's CheckRun has these fields and more. */
export interface LspCheckCounts {
  total: number;
  bySeverity: Record<Severity, number>;
  ms: number;
  error: string | null;
}

/** The check runner the server drives (E6 createCheckRunner fits it). */
export interface LspChecker {
  /** First check, then the watcher (on `initialized`). */
  start(): void;
  /** A debounced check (on `didSave`, reason 'save'). */
  trigger(reason: string): void;
  /** A check now (executeCommand c4mp.check). */
  runNow(): LspCheckCounts | Promise<LspCheckCounts>;
  /** Stops the watcher and the timers (on `shutdown`, `exit` or the end of the input). */
  stop(): void;
}

export interface LspServerOptions {
  name: string;
  version: string;
  /** Called once, on `initialize`, with the publisher of this session. */
  checker: (publish: LspPublisher) => LspChecker;
  /** b1223: messages shown once to the user (window/showMessage) on `initialized`, before the checker starts. */
  notices?: readonly { type: LspLogType; message: string }[];
  /** Log lines (default: stderr). console.log/info/debug go here too while serving. */
  onLog?: (s: string) => void;
}

export interface LspServer {
  /** Serves until `exit` or the end of `input`; resolves with the exit code (0 after `shutdown`, else 1). Once. */
  serve(input: Readable, output: Writable): Promise<number>;
  /** URIs opened by didOpen and not closed yet, sorted. */
  openDocuments(): string[];
}

type Phase = 'new' | 'running' | 'shutdown';

const errText = (e: unknown): string => (e instanceof Error && e.stack ? e.stack : String(e));

/** `params.textDocument.uri` of a document notification, or null. */
function documentUri(params: unknown): string | null {
  const td = isObj(params) ? params.textDocument : undefined;
  return isObj(td) && typeof td.uri === 'string' ? td.uri : null;
}

export function createLspServer(opts: LspServerOptions): LspServer {
  const log = opts.onLog ?? ((s: string) => void process.stderr.write(s + '\n'));
  const serverInfo = { name: opts.name, version: opts.version };
  const docs = new Set<string>();
  let used = false;

  function serve(input: Readable, output: Writable): Promise<number> {
    if (used) return Promise.reject(new Error('createLspServer: serve() runs once per server'));
    used = true;
    const restoreConsole = guardStdout(log);
    let phase: Phase = 'new';
    let runner: LspChecker | null = null;
    let started = false;
    let done = false;
    let chain: Promise<void> = Promise.resolve();
    const waiting = new Set<RpcId>(); // requests read but not started yet
    const cancelled = new Set<RpcId>();

    return new Promise<number>((resolve) => {
      const send = (msg: unknown): void => {
        if (!done) output.write(encodeMessage(msg));
      };
      const notify = (method: string, params: unknown): void => send({ jsonrpc: '2.0', method, params });
      const publisher: LspPublisher = {
        diagnostics: (uri, diagnostics) => notify('textDocument/publishDiagnostics', { uri, diagnostics: [...diagnostics] }),
        log: (message, type = 3) => notify('window/logMessage', { type, message }),
      };

      const stopRunner = (): void => {
        const r = runner;
        runner = null;
        if (!r) return;
        try {
          r.stop();
        } catch (e) {
          log(`[lsp] checker stop failed: ${errText(e)}`);
        }
      };

      async function dispatch(method: string, params: unknown): Promise<unknown> {
        switch (method) {
          case 'initialize': {
            if (phase !== 'new') throw new RpcError(RPC_CODES.invalidRequest, 'initialize was already sent');
            if (!isObj(params)) throw new RpcError(RPC_CODES.invalidParams, 'initialize requires params (object)');
            runner = opts.checker(publisher);
            phase = 'running';
            return { capabilities: LSP_CAPABILITIES, serverInfo };
          }
          case 'shutdown':
            stopRunner();
            phase = 'shutdown';
            return null;
          case 'workspace/executeCommand': {
            const command = isObj(params) ? params.command : undefined;
            if (command !== CHECK_COMMAND) throw new RpcError(RPC_CODES.invalidParams, `Unknown command: ${String(command)}`);
            if (!runner) throw new RpcError(RPC_CODES.internal, 'no checker');
            const run = await runner.runNow();
            if (run.error !== null) throw new RpcError(RPC_CODES.internal, `check failed: ${run.error}`);
            const { critical, warning, info } = run.bySeverity;
            return { total: run.total, critical, warning, info, ms: run.ms };
          }
          default:
            throw new RpcError(RPC_CODES.methodNotFound, `Method not found: ${method}`);
        }
      }

      async function onRequest(id: RpcId, method: string, params: unknown): Promise<void> {
        waiting.delete(id);
        if (cancelled.delete(id)) return send(rpcError(id, RPC_CODES.requestCancelled, 'Request cancelled'));
        try {
          if (phase === 'new' && method !== 'initialize') throw new RpcError(RPC_CODES.serverNotInitialized, 'Server not initialized');
          if (phase === 'shutdown') throw new RpcError(RPC_CODES.invalidRequest, 'Server is shut down: only exit is accepted');
          const result = await dispatch(method, params);
          send(rpcResult(id, result === undefined ? null : result));
        } catch (e) {
          if (e instanceof RpcError) return send(rpcError(id, e.code, e.message, e.data));
          log(`[lsp] ${method} failed: ${errText(e)}`);
          send(rpcError(id, RPC_CODES.internal, `Internal error: ${errorText(e)}`));
        }
      }

      function onNotification(method: string, params: unknown): void {
        if (method === 'exit') return finish(phase === 'shutdown' ? 0 : 1);
        if (phase !== 'running' || !runner) return; // dropped before initialize and after shutdown (spec)
        switch (method) {
          case 'initialized':
            if (started) return;
            started = true;
            for (const n of opts.notices ?? []) notify('window/showMessage', { type: n.type, message: n.message });
            try {
              runner.start();
            } catch (e) {
              log(`[lsp] checker start failed: ${errText(e)}`);
              publisher.log(`c4mp: the check could not start: ${errorText(e)}`, 1);
            }
            return;
          case 'textDocument/didOpen': {
            const uri = documentUri(params);
            if (uri !== null) docs.add(uri);
            return;
          }
          case 'textDocument/didClose': {
            const uri = documentUri(params);
            if (uri !== null) docs.delete(uri);
            return;
          }
          case 'textDocument/didSave':
            if (started) runner.trigger('save');
            return;
          default:
            return; // didChange (not asked for: change 0), $/setTrace, $/progress, anything unknown
        }
      }

      async function handle(m: RpcIncoming): Promise<void> {
        if (done) return;
        if (m.kind === 'invalid') send(rpcError(m.id, RPC_CODES.invalidRequest, m.message));
        else if (m.kind === 'request') await onRequest(m.id, m.method, m.params);
        else if (m.kind === 'notification') onNotification(m.method, m.params);
        // a response: the server sends no requests, so there is nothing to pair it with
      }

      const enqueue = (job: () => void | Promise<void>): void => {
        chain = chain.then(job).catch((e: unknown) => log(`[lsp] message failed: ${errText(e)}`));
      };

      const onMessage = (raw: unknown): void => {
        if (done) return;
        const m = classifyMessage(raw);
        if (m.kind === 'notification' && m.method === '$/cancelRequest') {
          const id = isObj(m.params) ? m.params.id : undefined;
          if (isRpcId(id) && waiting.has(id)) cancelled.add(id);
          return;
        }
        if (m.kind === 'request') waiting.add(m.id);
        enqueue(() => handle(m));
      };
      const onFrameError = (err: Error): void => {
        log(`[lsp] ${err.message}`);
        if (err instanceof RpcError) enqueue(() => send(rpcError(null, err.code, err.message, err.data)));
      };

      const reader = createMessageReader(onMessage, onFrameError);
      const onData = (chunk: Buffer | string): void => reader(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
      const onEnd = (): void => enqueue(() => finish(phase === 'shutdown' ? 0 : 1));
      const onStreamError = (e: Error): void => {
        log(`[lsp] stream error: ${errText(e)}`);
        finish(1);
      };

      function finish(code: number): void {
        if (done) return;
        stopRunner();
        done = true;
        input.off('data', onData);
        input.off('end', onEnd);
        input.off('error', onStreamError);
        output.off('error', onStreamError);
        restoreConsole();
        resolve(code);
      }

      input.on('data', onData);
      input.on('end', onEnd);
      input.on('error', onStreamError);
      output.on('error', onStreamError);
    });
  }

  return {
    serve,
    openDocuments: () => [...docs].sort(),
  };
}
