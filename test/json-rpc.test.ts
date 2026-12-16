import { RPC_CODES, RpcError, classifyMessage, guardStdout, isRpcId, rpcError, rpcResult } from '../src/util/jsonRpc';

// E1 (b811): the framing-free JSON-RPC parts shared by the MCP server and `c4mp lsp`.

describe('rpcError / rpcResult', () => {
  test('error answer without data has no data key; with data keeps it; id null allowed; key order fixed', () => {
    expect(JSON.stringify(rpcError(7, RPC_CODES.methodNotFound, 'Method not found: x'))).toBe(
      '{"jsonrpc":"2.0","id":7,"error":{"code":-32601,"message":"Method not found: x"}}',
    );
    expect(rpcError(7, -32601, 'm')).not.toHaveProperty('error.data');
    expect(JSON.stringify(rpcError('a', -32022, 'Unsupported', { supported: ['v'] }))).toBe(
      '{"jsonrpc":"2.0","id":"a","error":{"code":-32022,"message":"Unsupported","data":{"supported":["v"]}}}',
    );
    expect(rpcError(null, RPC_CODES.parse, 'Parse error')).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  });

  test('result answer', () => {
    expect(JSON.stringify(rpcResult('x', { a: 1 }))).toBe('{"jsonrpc":"2.0","id":"x","result":{"a":1}}');
  });

  test('RpcError carries code, message and data', () => {
    const e = new RpcError(RPC_CODES.invalidParams, 'bad', { k: 1 });
    expect(e).toBeInstanceOf(Error);
    expect([e.code, e.message, e.data]).toEqual([-32602, 'bad', { k: 1 }]);
  });
});

describe('isRpcId', () => {
  test.each([
    ['a string', 'id-1', true],
    ['an empty string', '', true],
    ['a number', 3, true],
    ['a float', 1.5, true],
    ['NaN', NaN, false],
    ['Infinity', Infinity, false],
    ['null', null, false],
    ['undefined', undefined, false],
    ['an object', { a: 1 }, false],
    ['an array', [1], false],
  ])('%s -> %p', (_name, v, want) => {
    expect(isRpcId(v)).toBe(want);
  });
});

describe('classifyMessage', () => {
  test.each<[string, unknown, object]>([
    ['batch array', [{ jsonrpc: '2.0', id: 1, method: 'ping' }], { kind: 'invalid', id: null, message: 'Batch requests are not supported' }],
    ['empty array', [], { kind: 'invalid', id: null, message: 'Batch requests are not supported' }],
    ['null', null, { kind: 'invalid', id: null, message: 'Invalid Request' }],
    ['a number', 42, { kind: 'invalid', id: null, message: 'Invalid Request' }],
    ['no jsonrpc', { id: 1, method: 'ping' }, { kind: 'invalid', id: null, message: 'Invalid Request' }],
    ['jsonrpc 1.0', { jsonrpc: '1.0', id: 1, method: 'ping' }, { kind: 'invalid', id: null, message: 'Invalid Request' }],
    ['no method, valid id', { jsonrpc: '2.0', id: 12 }, { kind: 'invalid', id: 12, message: 'Invalid Request: method must be a string' }],
    ['method a number, bad id', { jsonrpc: '2.0', id: {}, method: 5 }, { kind: 'invalid', id: null, message: 'Invalid Request: method must be a string' }],
    ['no method, no id', { jsonrpc: '2.0' }, { kind: 'invalid', id: null, message: 'Invalid Request: method must be a string' }],
    ['id an object', { jsonrpc: '2.0', id: { a: 1 }, method: 'ping' }, { kind: 'invalid', id: null, message: 'Invalid Request: id must be a string or number' }],
    ['id null', { jsonrpc: '2.0', id: null, method: 'ping' }, { kind: 'invalid', id: null, message: 'Invalid Request: id must be a string or number' }],
    ['notification', { jsonrpc: '2.0', method: 'n/x', params: { a: 1 } }, { kind: 'notification', method: 'n/x', params: { a: 1 } }],
    ['request', { jsonrpc: '2.0', id: 'r', method: 'ping', params: [1] }, { kind: 'request', id: 'r', method: 'ping', params: [1] }],
    ['request without params', { jsonrpc: '2.0', id: 0, method: 'ping' }, { kind: 'request', id: 0, method: 'ping', params: undefined }],
  ])('%s', (_name, msg, want) => {
    expect(classifyMessage(msg)).toEqual(want);
  });

  test('a response (id and result or error, no method) is a response with the message', () => {
    const ok = { jsonrpc: '2.0', id: 1, result: {} };
    const bad = { jsonrpc: '2.0', id: 2, error: { code: -1, message: 'x' } };
    expect(classifyMessage(ok)).toEqual({ kind: 'response', msg: ok });
    expect(classifyMessage(bad)).toEqual({ kind: 'response', msg: bad });
    // result without an id key is not a response
    expect(classifyMessage({ jsonrpc: '2.0', result: {} })).toMatchObject({ kind: 'invalid' });
  });
});

describe('guardStdout', () => {
  test('console.log/info/debug go to the sink (non-strings as JSON); the undo restores them', () => {
    const saved = [console.log, console.info, console.debug];
    const lines: string[] = [];
    const undo = guardStdout((l) => lines.push(l));
    console.log('a', 1, { b: 2 });
    console.info('i');
    console.debug(['d']);
    undo();
    expect(lines).toEqual(['a 1 {"b":2}', 'i', '["d"]']);
    expect([console.log, console.info, console.debug]).toEqual(saved);
    undo(); // a second undo changes nothing
    expect([console.log, console.info, console.debug]).toEqual(saved);
  });

  test('the undo restores the console also after a throw', () => {
    const saved = console.log;
    const lines: string[] = [];
    const undo = guardStdout((l) => lines.push(l));
    expect(() => {
      try {
        console.log('before');
        throw new Error('boom');
      } finally {
        undo();
      }
    }).toThrow('boom');
    expect(lines).toEqual(['before']);
    expect(console.log).toBe(saved);
  });
});
