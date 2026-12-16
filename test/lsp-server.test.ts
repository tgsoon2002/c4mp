import { PassThrough } from 'stream';
import { createLspClient } from '../src/lsp/client';
import { createMessageReader, encodeMessage } from '../src/lsp/framing';
import { createLspServer, LSP_CAPABILITIES, type LspCheckCounts, type LspChecker, type LspPublisher } from '../src/lsp/server';
import { RpcError, RPC_CODES } from '../src/util/jsonRpc';

// E5 (b815): the LSP server core in-process, two PassThrough streams, the E2 client, a fake checker.

const COUNTS: LspCheckCounts = { total: 3, bySeverity: { critical: 0, warning: 1, info: 2 }, ms: 12, error: null };

function setup(fake: Partial<LspChecker> = {}) {
  const toServer = new PassThrough();
  const toClient = new PassThrough();
  const raw: Buffer[] = [];
  toClient.on('data', (c: Buffer) => raw.push(c));
  const calls: string[] = [];
  const logs: string[] = [];
  let publish: LspPublisher | null = null;
  const server = createLspServer({
    name: 'c4mp',
    version: '9.9.9',
    onLog: (s) => logs.push(s),
    checker: (p) => {
      publish = p;
      calls.push('create');
      return {
        start: () => void calls.push('start'),
        trigger: (reason) => void calls.push(`trigger:${reason}`),
        runNow: () => (calls.push('runNow'), COUNTS),
        stop: () => void calls.push('stop'),
        ...fake,
      };
    },
  });
  const exit = server.serve(toServer, toClient);
  const notes: [string, unknown][] = [];
  const errors: Error[] = [];
  const client = createLspClient(toClient, toServer, {
    onNotification: (method, params) => notes.push([method, params]),
    onError: (e) => errors.push(e),
  });
  const init = (): Promise<unknown> => client.request('initialize', { processId: null, rootUri: null, capabilities: {} });
  const publisher = (): LspPublisher => {
    if (!publish) throw new Error('checker not created');
    return publish;
  };
  /** Ends the session (every test calls it, so the console guard never leaks into the next test). */
  const done = async (): Promise<number> => {
    client.close();
    toServer.end();
    return exit;
  };
  return { server, client, toServer, toClient, raw, calls, logs, notes, errors, exit, init, publisher, done };
}

/** Lets the server read and answer what was written so far. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

const rpcCode = (p: Promise<unknown>): Promise<number> =>
  p.then(
    () => NaN,
    (e: unknown) => (e instanceof RpcError ? e.code : -1),
  );

describe('createLspServer: lifecycle', () => {
  test('initialize answers the capabilities of plan 4.1 and serverInfo; initialized starts the checker', async () => {
    const s = setup();
    await expect(s.init()).resolves.toEqual({
      capabilities: {
        textDocumentSync: { openClose: true, change: 0, save: { includeText: false } },
        executeCommandProvider: { commands: ['c4mp.check'] },
      },
      serverInfo: { name: 'c4mp', version: '9.9.9' },
    });
    expect(LSP_CAPABILITIES.executeCommandProvider.commands).toEqual(['c4mp.check']);
    expect(s.calls).toEqual(['create']);
    s.client.notify('initialized', {});
    s.client.notify('initialized', {});
    await settle();
    expect(s.calls).toEqual(['create', 'start']);
    expect(await rpcCode(s.init())).toBe(RPC_CODES.invalidRequest); // initialize only once
    expect(await rpcCode(s.client.request('initialize', 'x'))).toBe(RPC_CODES.invalidRequest);
    await s.done();
  });

  test('before initialize: requests get -32002, notifications are dropped; then initialize works', async () => {
    const s = setup();
    expect(await rpcCode(s.client.request('workspace/executeCommand', { command: 'c4mp.check' }))).toBe(RPC_CODES.serverNotInitialized);
    expect(await rpcCode(s.client.request('shutdown', null))).toBe(RPC_CODES.serverNotInitialized);
    s.client.notify('initialized', {});
    s.client.notify('textDocument/didSave', { textDocument: { uri: 'file:///a.ts' } });
    s.client.notify('textDocument/didOpen', { textDocument: { uri: 'file:///a.ts', languageId: 'typescript', version: 1, text: '' } });
    await settle();
    expect(s.calls).toEqual([]);
    expect(s.server.openDocuments()).toEqual([]);
    expect(await rpcCode(s.client.request('initialize', 'not an object'))).toBe(RPC_CODES.invalidParams);
    await expect(s.init()).resolves.toMatchObject({ serverInfo: { name: 'c4mp' } });
    await s.done();
  });

  test('shutdown stops the checker and answers null; then requests get -32600; exit resolves 0', async () => {
    const s = setup();
    await s.init();
    s.client.notify('initialized', {});
    await expect(s.client.request('shutdown', null)).resolves.toBeNull();
    expect(s.calls).toEqual(['create', 'start', 'stop']);
    expect(await rpcCode(s.client.request('workspace/executeCommand', { command: 'c4mp.check' }))).toBe(RPC_CODES.invalidRequest);
    expect(await rpcCode(s.client.request('shutdown', null))).toBe(RPC_CODES.invalidRequest);
    s.client.notify('textDocument/didSave', { textDocument: { uri: 'file:///a.ts' } });
    s.client.notify('exit', null);
    await expect(s.exit).resolves.toBe(0);
    expect(s.calls).toEqual(['create', 'start', 'stop']); // stop once, didSave dropped after shutdown
    await s.done();
  });

  test('exit without shutdown resolves 1 and stops the checker; before initialize too', async () => {
    const s = setup();
    await s.init();
    s.client.notify('initialized', {});
    s.client.notify('exit', null);
    await expect(s.exit).resolves.toBe(1);
    expect(s.calls).toEqual(['create', 'start', 'stop']);
    const t = setup();
    t.client.notify('exit', null);
    await expect(t.exit).resolves.toBe(1);
    expect(t.calls).toEqual([]);
    await s.done();
    await t.done();
  });

  test('the end of the input resolves like exit: 0 after shutdown, else 1; nothing is read after the end', async () => {
    const s = setup();
    await s.init();
    await s.client.request('shutdown', null);
    s.toServer.end();
    await expect(s.exit).resolves.toBe(0);
    const t = setup();
    await t.init();
    t.toServer.end();
    await expect(t.exit).resolves.toBe(1);
    expect(t.calls).toEqual(['create', 'stop']);
    await expect(t.server.serve(new PassThrough(), new PassThrough())).rejects.toThrow('runs once');
    await s.done();
    await t.done();
  });
});

describe('createLspServer: documents, commands, publishing', () => {
  test('didOpen/didClose track open documents; didChange is ignored; didSave triggers a check', async () => {
    const s = setup();
    await s.init();
    s.client.notify('textDocument/didSave', { textDocument: { uri: 'file:///early.ts' } }); // before initialized: no trigger
    s.client.notify('initialized', {});
    const open = (uri: string): void => s.client.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'c4', version: 1, text: 'x' } });
    open('file:///p/b.c4');
    open('file:///p/a.ts');
    open('file:///p/a.ts');
    s.client.notify('textDocument/didOpen', { textDocument: { languageId: 'c4' } }); // no uri: ignored
    s.client.notify('textDocument/didChange', { textDocument: { uri: 'file:///p/z.ts', version: 2 }, contentChanges: [] });
    await settle();
    expect(s.server.openDocuments()).toEqual(['file:///p/a.ts', 'file:///p/b.c4']);
    s.client.notify('textDocument/didClose', { textDocument: { uri: 'file:///p/b.c4' } });
    s.client.notify('textDocument/didSave', { textDocument: { uri: 'file:///p/a.ts' } });
    await settle();
    expect(s.server.openDocuments()).toEqual(['file:///p/a.ts']);
    expect(s.calls).toEqual(['create', 'start', 'trigger:save']);
    expect(s.errors).toEqual([]); // no notification was answered
    await s.done();
  });

  test('the publisher sends publishDiagnostics and window/logMessage; nothing after exit', async () => {
    const s = setup();
    await s.init();
    const diag = { range: { start: { line: 4, character: 0 }, end: { line: 4, character: 9 } }, severity: 3, source: 'c4mp', code: 'r', message: 'm' };
    s.publisher().diagnostics('file:///p/a.c4', [diag]);
    s.publisher().diagnostics('file:///p/b.ts', []);
    s.publisher().log('check: 1 finding in 0.1 s');
    s.publisher().log('check failed', 1);
    await settle();
    expect(s.notes).toEqual([
      ['textDocument/publishDiagnostics', { uri: 'file:///p/a.c4', diagnostics: [diag] }],
      ['textDocument/publishDiagnostics', { uri: 'file:///p/b.ts', diagnostics: [] }],
      ['window/logMessage', { type: 3, message: 'check: 1 finding in 0.1 s' }],
      ['window/logMessage', { type: 1, message: 'check failed' }],
    ]);
    s.client.notify('exit', null);
    await s.exit;
    s.publisher().diagnostics('file:///p/a.c4', []);
    await settle();
    expect(s.notes).toHaveLength(4);
    await s.done();
  });

  test('executeCommand c4mp.check answers the counts; an unknown command -32602; a failed check -32603', async () => {
    const s = setup();
    await s.init();
    await expect(s.client.request('workspace/executeCommand', { command: 'c4mp.check', arguments: [] })).resolves.toEqual({
      total: 3,
      critical: 0,
      warning: 1,
      info: 2,
      ms: 12,
    });
    expect(await rpcCode(s.client.request('workspace/executeCommand', { command: 'c4mp.other' }))).toBe(RPC_CODES.invalidParams);
    expect(await rpcCode(s.client.request('workspace/executeCommand', null))).toBe(RPC_CODES.invalidParams);
    expect(s.calls).toEqual(['create', 'runNow']);
    const t = setup({ runNow: () => ({ ...COUNTS, error: 'plan: parse error' }) });
    await t.init();
    const failed = t.client.request('workspace/executeCommand', { command: 'c4mp.check' });
    await expect(failed).rejects.toMatchObject({ code: RPC_CODES.internal, message: 'check failed: plan: parse error' });
    await s.done();
    await t.done();
  });

  test('$/cancelRequest: a waiting request gets -32800, the running one is answered; unknown ids are ignored', async () => {
    let release: (c: LspCheckCounts) => void = () => undefined;
    let calls = 0;
    const s = setup({
      runNow: () => {
        calls++;
        return new Promise<LspCheckCounts>((r) => (release = r));
      },
    });
    await s.init(); // id 1
    const first = s.client.request('workspace/executeCommand', { command: 'c4mp.check' }); // id 2, running
    await settle();
    expect(calls).toBe(1);
    const second = s.client.request('workspace/executeCommand', { command: 'c4mp.check' }); // id 3, waits behind id 2
    s.client.notify('$/cancelRequest', { id: 3 });
    s.client.notify('$/cancelRequest', { id: 2 }); // running: answered as usual
    s.client.notify('$/cancelRequest', { id: 99 });
    s.client.notify('$/cancelRequest', { id: { bad: true } });
    await settle();
    release(COUNTS);
    await expect(first).resolves.toMatchObject({ total: 3 });
    expect(await rpcCode(second)).toBe(RPC_CODES.requestCancelled);
    expect(calls).toBe(1);
    await expect(s.client.request('shutdown', null)).resolves.toBeNull(); // the server goes on
    expect(s.errors).toEqual([]);
    await s.done();
  });

  test('unknown requests get -32601; unknown notifications and $/ notifications get no answer', async () => {
    const s = setup();
    await s.init();
    s.client.notify('workspace/didChangeConfiguration', { settings: {} });
    s.client.notify('$/setTrace', { value: 'off' });
    expect(await rpcCode(s.client.request('textDocument/hover', { position: { line: 0, character: 0 } }))).toBe(RPC_CODES.methodNotFound);
    expect(await rpcCode(s.client.request('$/unknown', {}))).toBe(RPC_CODES.methodNotFound);
    expect(s.errors).toEqual([]); // an answer to a notification would be an answer to an unknown id
    expect(s.notes).toEqual([]);
    await s.done();
  });

  test('a bad frame is answered with a parse error (id null) and the next message is read', async () => {
    const s = setup();
    s.toServer.write(Buffer.from('Content-Length: 5\r\n\r\n{bad}', 'latin1'));
    await expect(s.init()).resolves.toMatchObject({ serverInfo: { version: '9.9.9' } });
    expect(s.errors.map((e) => e.message)).toEqual(['LSP answer for an unknown request id null']);
    expect(s.logs.some((l) => l.startsWith('[lsp] Parse error'))).toBe(true);
    await s.done();
  });
});

describe('createLspServer: stdout guard', () => {
  test('console.log in a handler goes to the log, never to the stream; the console is restored after exit', async () => {
    const before = console.log;
    const s = setup({
      start: () => {
        console.log('stray', { a: 1 });
        console.info('stray info');
      },
    });
    expect(console.log).not.toBe(before);
    await s.init();
    s.client.notify('initialized', {});
    await s.client.request('shutdown', null);
    s.client.notify('exit', null);
    await expect(s.exit).resolves.toBe(0);
    expect(console.log).toBe(before);
    expect(s.logs).toEqual(expect.arrayContaining(['stray {"a":1}', 'stray info']));
    const bytes = Buffer.concat(s.raw);
    expect(bytes.toString('utf8')).not.toContain('stray');
    const frames: unknown[] = [];
    createMessageReader(
      (m) => frames.push(m),
      (e) => {
        throw e;
      },
    )(bytes);
    expect(Buffer.concat(frames.map((m) => encodeMessage(m)))).toEqual(bytes); // every byte is a valid frame
    expect(frames).toHaveLength(2); // initialize and shutdown answers
    await s.done();
  });
});
