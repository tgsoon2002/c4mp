/**
 * Minimal MCP server core: hand-written JSON-RPC 2.0, newline-delimited, over a Readable/Writable pair.
 * No npm dependency, no knowledge of C4PM (tools arrive as closures; see ToolDef).
 *
 * PROTOCOL (read 2026-10-22 from https://modelcontextprotocol.io/specification, which resolves to
 * revision 2026-07-28; pages read: .../2026-07-28/basic/versioning, basic/transports, basic/transports/stdio,
 * server/tools, server/discover; .../2025-11-25/basic/lifecycle, basic/utilities/ping;
 * .../2025-06-18/basic/lifecycle):
 *
 *   Modern era  "2026-07-28"  no handshake. Every request carries _meta["io.modelcontextprotocol/protocolVersion"];
 *                             an unsupported value is answered with error -32022 and
 *                             data {supported: string[], requested: string}. `server/discover` is mandatory and
 *                             returns {resultType:'complete', supportedVersions, capabilities, _meta:{serverInfo}}.
 *                             Results carry resultType:'complete'.
 *   Legacy era  "2025-11-25", "2025-06-18"   `initialize` handshake; the server echoes the requested version when it
 *                             supports it, otherwise answers with the latest version it supports (spec: "MUST respond
 *                             with another protocol version it supports ... SHOULD be the latest"). The client then
 *                             sends notifications/initialized (a notification, never answered).
 *   Both eras:  stdio framing = one JSON message per line, no embedded newlines; nothing but MCP messages on stdout;
 *               logging only on stderr; exit when stdin closes. ping -> result {} (documented for 2025-11-25).
 *               tools/list -> {tools:[{name,description,inputSchema}]}; tools/call -> {content:[...], isError?};
 *               unknown tool -> JSON-RPC error -32602; tool execution failure -> result with isError:true.
 *
 *   UNVERIFIED (not read, or chosen by this implementation, not by the spec):
 *   - ping in the 2026-07-28 revision (page not read; answered with {} plus resultType, same as other results).
 *   - pagination of tools/list (cursor is ignored; the full list is always returned, nextCursor never set).
 *   - notifications/cancelled (params {requestId, reason?}; shape from memory of the 2025-11-25 cancellation page, not
 *     re-read): b1179 aborts the named request still running and sends no answer for it; only a tool that waits on
 *     another thread can stop early (search with regex terminates its worker), synchronous tools have already
 *     finished. Unknown or finished ids are ignored; initialize is never cancelled. b734: an answer that waits on
 *     another thread is written when ready, after later answers.
 *   - JSON-RPC batch arrays: answered with -32600 (this core does not support batches; spec pages read do not
 *     mention batches).
 *   - 2025-06-18 stdio/tools pages were not read individually; its initialize page was read and matches 2025-11-25.
 *   - Older revisions (2025-03-26, 2024-11-05) are not offered.
 *
 * JSON-RPC rules implemented: ids echoed exactly (string or number); a message without an `id` key is a
 * notification and is NEVER answered (unknown ones included); malformed JSON -> -32700 id null; invalid request or
 * batch -> -32600; unknown method -> -32601; unknown tool / bad params -> -32602. The framing-free parts (codes,
 * message checks, answer builders, the stdout guard) live in src/util/jsonRpc.ts, shared with `c4pm lsp` (E1, b811);
 * this file keeps the line framing and the MCP methods.
 *
 * stdout hygiene: serve() points console.log/info/debug at the log sink (stderr by default) while it runs, because
 * any console.log in a tool would otherwise corrupt the protocol stream (src/log.ts debug lines go to stderr, b745).
 */
import type { Readable, Writable } from 'stream';
import { isObj } from '../util/obj';
import { RPC_CODES, RpcError, classifyMessage, guardStdout, rpcError, rpcResult, scanTopLevelId, type RpcId } from '../util/jsonRpc';
import { errorText } from '../util/text';
import { TOOL_VERSION } from '../constants';
import { redactText } from '../services/bugReport';

export const MODERN_VERSIONS = ['2026-07-28'];
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18']; // newest first
export const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];
export const MAX_LINE_BYTES = 1024 * 1024;

const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo';

const E_UNSUPPORTED_VERSION = -32022; // MCP only; the JSON-RPC codes are RPC_CODES (src/util/jsonRpc.ts)

/** b1179: what a tool learns about its call besides the arguments. */
export interface ToolCall {
  /** Aborts when the client sends notifications/cancelled for this request; the answer is then not sent. */
  signal: AbortSignal;
}

/**
 * b775 (Phase 33): the text of a tool call that threw something unexpected: `c4mp <version>: <message>`. The message
 * passes through redactText (no paths outside the repo, no tokens); the stack is never in the reply (it goes to the log).
 */
export function mcpFailureText(err: unknown): string {
  return `c4mp ${TOOL_VERSION.split('@')[1]}: ${redactText(errorText(err), {})}`;
}

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: object;
  handler(args: Record<string, unknown>, call?: ToolCall): Promise<unknown> | unknown;
}

export interface McpServerOptions {
  name: string;
  version: string;
  tools: ToolDef[];
  onLog?: (s: string) => void;
}

export interface McpServer {
  /** Returns the single-line JSON response, or null when nothing must be sent (notifications, blank lines). Never rejects. */
  handleLine(line: string): Promise<string | null>;
  /** Reads newline-delimited messages until `input` ends, writing one JSON line per answer. Resolves when drained. */
  serve(input: Readable, output: Writable): Promise<void>;
}

type Obj = Record<string, unknown>;

function errorResponse(id: RpcId | null, code: number, message: string, data?: unknown): string {
  return JSON.stringify(rpcError(id, code, message, data));
}

/** b1117: -32600 for a line over MAX_LINE_BYTES; echoes the top-level id when it is in `text` (id null otherwise). */
function tooLong(text: string): string {
  return errorResponse(scanTopLevelId(text), RPC_CODES.invalidRequest, `Request exceeds ${MAX_LINE_BYTES} bytes`);
}

function toolResult(value: unknown): Obj {
  if (isObj(value) && Array.isArray(value.content)) return value;
  const text = typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);
  return { content: [{ type: 'text', text }] };
}

export function createMcpServer(opts: McpServerOptions): McpServer {
  const log = opts.onLog ?? ((s: string) => void process.stderr.write(s + '\n'));
  const tools = new Map<string, ToolDef>();
  for (const t of opts.tools) {
    if (tools.has(t.name)) throw new Error(`duplicate MCP tool name: ${t.name}`);
    tools.set(t.name, t);
  }
  const serverInfo = { name: opts.name, version: opts.version };
  const capabilities = { tools: {} };

  // b1179: the AbortController of each request still running, by its id (JSON text, so 1 and "1" differ)
  const running = new Map<string, AbortController>();

  async function dispatch(method: string, params: Obj, modern: boolean, signal: AbortSignal): Promise<Obj> {
    const done = (r: Obj): Obj => (modern ? { resultType: 'complete', ...r } : r);
    switch (method) {
      case 'initialize': {
        const requested = params.protocolVersion;
        if (typeof requested !== 'string') throw new RpcError(RPC_CODES.invalidParams, 'initialize requires params.protocolVersion (string)');
        const protocolVersion = LEGACY_VERSIONS.includes(requested) ? requested : LEGACY_VERSIONS[0];
        return { protocolVersion, capabilities, serverInfo };
      }
      case 'server/discover':
        return { resultType: 'complete', supportedVersions: SUPPORTED_VERSIONS, capabilities, _meta: { [META_SERVER_INFO]: serverInfo } };
      case 'ping':
        return done({});
      case 'tools/list':
        return done({ tools: [...tools.values()].map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
      case 'tools/call': {
        const name = params.name;
        if (typeof name !== 'string') throw new RpcError(RPC_CODES.invalidParams, 'tools/call requires params.name (string)');
        const args = params.arguments === undefined ? {} : params.arguments;
        if (!isObj(args)) throw new RpcError(RPC_CODES.invalidParams, 'tools/call params.arguments must be an object');
        const tool = tools.get(name);
        if (!tool) throw new RpcError(RPC_CODES.invalidParams, `Unknown tool: ${name}`);
        try {
          return done(toolResult(await tool.handler(args, { signal })));
        } catch (e) {
          log(`[mcp] tool ${name} failed: ${e instanceof Error && e.stack ? e.stack : errorText(e)}`);
          return done({ content: [{ type: 'text', text: mcpFailureText(e) }], isError: true });
        }
      }
      default:
        throw new RpcError(RPC_CODES.methodNotFound, `Method not found: ${method}`);
    }
  }

  async function handleLine(line: string): Promise<string | null> {
    try {
      if (Buffer.byteLength(line) > MAX_LINE_BYTES) return tooLong(line);
      if (line.trim() === '') return null;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch (e) {
        return errorResponse(null, RPC_CODES.parse, `Parse error: ${(e as Error).message}`);
      }
      const m = classifyMessage(msg);
      if (m.kind === 'invalid') return errorResponse(m.id, RPC_CODES.invalidRequest, m.message);
      // b1179: notifications/cancelled aborts the request it names (a regex search stops its worker); no answer.
      if (m.kind === 'notification' && m.method === 'notifications/cancelled' && isObj(m.params)) {
        const target = m.params.requestId;
        if (typeof target === 'string' || typeof target === 'number') running.get(JSON.stringify(target))?.abort();
        return null;
      }
      // A response from the client (result/error, no method) is ignored; a notification is never answered.
      if (m.kind !== 'request') return null;
      const id = m.id;
      if (m.params !== undefined && !isObj(m.params)) return errorResponse(id, RPC_CODES.invalidParams, 'params must be an object');
      const params = (m.params ?? {}) as Obj;
      const meta = isObj(params._meta) ? params._meta : {};
      const requested = meta[META_VERSION];
      if (requested !== undefined && (typeof requested !== 'string' || !SUPPORTED_VERSIONS.includes(requested))) {
        return errorResponse(id, E_UNSUPPORTED_VERSION, 'Unsupported protocol version', { supported: SUPPORTED_VERSIONS, requested });
      }
      // b1179: initialize must not be cancelled (spec), so it gets no entry
      const key = JSON.stringify(id);
      const controller = new AbortController();
      if (m.method !== 'initialize') running.set(key, controller);
      try {
        const result = await dispatch(m.method, params, requested === MODERN_VERSIONS[0], controller.signal);
        // b1179: a cancelled request is not answered (the client has given up on it)
        if (controller.signal.aborted) return null;
        return JSON.stringify(rpcResult(id, result));
      } catch (e) {
        if (controller.signal.aborted) return null;
        if (e instanceof RpcError) return errorResponse(id, e.code, e.message, e.data);
        log(`[mcp] internal error: ${e instanceof Error && e.stack ? e.stack : String(e)}`);
        return errorResponse(id, RPC_CODES.internal, `Internal error: ${errorText(e)}`);
      } finally {
        if (running.get(key) === controller) running.delete(key);
      }
    } catch (e) {
      log(`[mcp] handleLine failed: ${e instanceof Error && e.stack ? e.stack : String(e)}`);
      return errorResponse(null, RPC_CODES.internal, `Internal error: ${errorText(e)}`);
    }
  }

  function serve(input: Readable, output: Writable): Promise<void> {
    const restoreConsole = guardStdout(log);

    return new Promise<void>((resolve, reject) => {
      let buf = '';
      let discarding = false; // inside an oversized line, skipping until its newline
      let chain: Promise<void> = Promise.resolve();
      // b734: answers still waiting on another thread (search with regex runs in a worker); end waits for them too
      const inflight = new Set<Promise<void>>();
      const enqueue = (line: string): void => {
        chain = chain.then(() => {
          const answer = handleLine(line).then((out) => {
            if (out !== null) output.write(out + '\n');
          });
          // Work done on this thread finishes within the microtasks, so answers keep the request order. An answer not
          // ready by the next macrotask is waiting on another thread: later requests go ahead and it is written when
          // ready (JSON-RPC matches answers by id), so one slow regex never holds up ping or tools/list.
          return Promise.race([answer, new Promise<void>((r) => setImmediate(r))]).then(() => {
            inflight.add(answer);
            const drop = (): void => void inflight.delete(answer);
            answer.then(drop, drop);
          });
        });
      };
      const oversized = (start: string): void => {
        const answer = tooLong(start); // b1117: the id is read from the part kept so far
        chain = chain.then(() => {
          output.write(answer + '\n');
        });
      };
      input.setEncoding('utf8');
      input.on('data', (chunk: string) => {
        buf += chunk;
        let nl: number;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).replace(/\r$/, '');
          buf = buf.slice(nl + 1);
          if (discarding) discarding = false;
          else enqueue(line);
        }
        if (!discarding && Buffer.byteLength(buf) > MAX_LINE_BYTES) {
          discarding = true;
          const start = buf;
          buf = '';
          oversized(start);
        } else if (discarding) buf = '';
      });
      input.on('error', (e) => {
        restoreConsole();
        reject(e);
      });
      input.on('end', () => {
        if (buf !== '' && !discarding) enqueue(buf.replace(/\r$/, ''));
        chain.then(() => Promise.all([...inflight])).then(
          () => {
            restoreConsole();
            resolve();
          },
          (e) => {
            restoreConsole();
            reject(e);
          },
        );
      });
    });
  }

  return { handleLine, serve };
}
