import { PassThrough } from 'stream';
import { createLspClient, DEFAULT_REQUEST_TIMEOUT_MS, type LspClientOptions } from '../src/lsp/client';
import { createMessageReader, encodeMessage } from '../src/lsp/framing';
import { RpcError, RPC_CODES } from '../src/util/jsonRpc';

// E2 (b812): the small LSP client over two PassThrough streams; the test plays the server.

type Msg = Record<string, unknown>;

function setup(opts: Partial<LspClientOptions> = {}) {
  const toServer = new PassThrough();
  const toClient = new PassThrough();
  const got: Msg[] = [];
  const waiters: (() => void)[] = [];
  toServer.on(
    'data',
    createMessageReader(
      (m) => {
        got.push(m as Msg);
        waiters.splice(0).forEach((w) => w());
      },
      (e) => {
        throw e;
      },
    ),
  );
  const notes: [string, unknown][] = [];
  const errors: Error[] = [];
  const client = createLspClient(toClient, toServer, {
    onNotification: (method, params) => notes.push([method, params]),
    onError: (e) => errors.push(e),
    ...opts,
  });
  /** Resolves once the server side has received `n` messages. */
  const received = (n: number): Promise<Msg[]> =>
    new Promise((resolve) => {
      const check = (): void => (got.length >= n ? resolve(got.slice(0, n)) : void waiters.push(check));
      check();
    });
  const reply = (msg: unknown): void => {
    toClient.write(encodeMessage(msg));
  };
  return { client, toClient, toServer, got, received, reply, notes, errors };
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('createLspClient', () => {
  test('ids count from 1; answers are paired by id even out of order', async () => {
    const s = setup();
    const a = s.client.request('initialize', { processId: null });
    const b = s.client.request('workspace/executeCommand', { command: 'c4mp.check' });
    const sent = await s.received(2);
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { processId: null } },
      { jsonrpc: '2.0', id: 2, method: 'workspace/executeCommand', params: { command: 'c4mp.check' } },
    ]);
    s.reply({ jsonrpc: '2.0', id: 2, result: { total: 3 } });
    s.reply({ jsonrpc: '2.0', id: 1, result: { capabilities: {} } });
    await expect(a).resolves.toEqual({ capabilities: {} });
    await expect(b).resolves.toEqual({ total: 3 });
    s.client.close();
  });

  test('an error answer rejects with RpcError carrying code, message and data', async () => {
    const s = setup();
    const p = s.client.request('nope', null);
    await s.received(1);
    s.reply({ jsonrpc: '2.0', id: 1, error: { code: RPC_CODES.methodNotFound, message: 'Method not found: nope', data: { x: 1 } } });
    const err = await p.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect(err).toMatchObject({ code: -32601, message: 'Method not found: nope', data: { x: 1 } });
    s.client.close();
  });

  test('time-out: rejects after timeoutMs, sends $/cancelRequest, a late answer is not delivered', async () => {
    const s = setup();
    let settled = false;
    const p = s.client.request('slow', {}, 40);
    p.catch(() => undefined).finally(() => (settled = true));
    await tick();
    expect(settled).toBe(false);
    const err = (await p.catch((e: Error) => e)) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe("LSP request 'slow' timed out after 40 ms");
    const sent = await s.received(2);
    expect(sent[1]).toEqual({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id: 1 } });
    s.reply({ jsonrpc: '2.0', id: 1, result: 'late' });
    await tick();
    expect(s.errors.map((e) => e.message)).toEqual(['LSP answer for an unknown request id 1']);
    expect(DEFAULT_REQUEST_TIMEOUT_MS).toBe(30_000);
    s.client.close();
  });

  test('notifications both ways: server notifications reach onNotification; notify sends no id', async () => {
    const s = setup();
    s.reply({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'file:///a.ts', diagnostics: [] } });
    s.reply({ jsonrpc: '2.0', method: 'window/logMessage', params: { type: 3, message: 'check: 0 findings' } });
    await tick();
    expect(s.notes).toEqual([
      ['textDocument/publishDiagnostics', { uri: 'file:///a.ts', diagnostics: [] }],
      ['window/logMessage', { type: 3, message: 'check: 0 findings' }],
    ]);
    s.client.notify('textDocument/didSave', { textDocument: { uri: 'file:///a.ts' } });
    const [sent] = await s.received(1);
    expect(sent).toEqual({ jsonrpc: '2.0', method: 'textDocument/didSave', params: { textDocument: { uri: 'file:///a.ts' } } });
    expect(sent).not.toHaveProperty('id');
    s.client.close();
  });

  test('a server request is answered with the onRequest result (also from a promise; undefined -> null)', async () => {
    const s = setup({
      onRequest: (method, params) =>
        method === 'workspace/configuration' ? Promise.resolve([{ minSeverity: 'info' }]) : method === 'empty' ? undefined : params,
    });
    s.reply({ jsonrpc: '2.0', id: 'srv-1', method: 'workspace/configuration', params: { items: [] } });
    s.reply({ jsonrpc: '2.0', id: 7, method: 'empty', params: null });
    const sent = await s.received(2);
    expect(sent).toEqual(
      expect.arrayContaining([
        { jsonrpc: '2.0', id: 'srv-1', result: [{ minSeverity: 'info' }] },
        { jsonrpc: '2.0', id: 7, result: null },
      ]),
    );
    s.client.close();
  });

  test('a server request without onRequest gets -32601; a throw gets its RpcError code or -32603', async () => {
    const plain = setup();
    plain.reply({ jsonrpc: '2.0', id: 1, method: 'window/showMessageRequest', params: {} });
    expect((await plain.received(1))[0]).toEqual({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32601, message: 'Method not found: window/showMessageRequest' },
    });
    plain.client.close();

    const throwing = setup({
      onRequest: (method) => {
        if (method === 'typed') throw new RpcError(RPC_CODES.invalidParams, 'bad params', { field: 'x' });
        throw new Error('boom');
      },
    });
    throwing.reply({ jsonrpc: '2.0', id: 1, method: 'typed', params: {} });
    throwing.reply({ jsonrpc: '2.0', id: 2, method: 'other', params: {} });
    const sent = await throwing.received(2);
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'bad params', data: { field: 'x' } } },
      { jsonrpc: '2.0', id: 2, error: { code: -32603, message: 'boom' } },
    ]);
    throwing.client.close();
  });

  test('invalid messages and framing errors from the server go to onError', async () => {
    const s = setup();
    s.reply({ jsonrpc: '1.0', id: 1, result: 1 });
    s.toClient.write(Buffer.from('Content-Length: 3\r\n\r\n{x}'));
    await tick();
    expect(s.errors.map((e) => (e as RpcError).code)).toEqual([RPC_CODES.invalidRequest, RPC_CODES.parse]);
    s.client.close();
  });

  test('close() rejects the open requests, later requests reject at once, later messages are ignored', async () => {
    const s = setup();
    const p = s.client.request('initialize', {});
    await s.received(1);
    s.client.close();
    await expect(p).rejects.toThrow('LSP request failed: the client was closed');
    await expect(s.client.request('again', {})).rejects.toThrow('the client was closed');
    s.client.notify('ignored', {});
    s.reply({ jsonrpc: '2.0', method: 'late', params: {} });
    await tick();
    expect(s.notes).toEqual([]);
    expect(s.got).toHaveLength(1);
  });

  test('the end of the server stream rejects the open requests', async () => {
    const s = setup();
    const p = s.client.request('initialize', {});
    await s.received(1);
    s.toClient.end();
    await expect(p).rejects.toThrow('LSP request failed: the LSP server closed the connection');
  });
});
