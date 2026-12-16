import { DEFAULT_MAX_BYTES, MAX_HEADER_BYTES, createMessageReader, encodeMessage } from '../src/lsp/framing';
import { RpcError, RPC_CODES } from '../src/util/jsonRpc';

// E2 (b812): LSP Content-Length framing: the writer and the push reader.

function collect(opts?: { maxBytes?: number }) {
  const messages: unknown[] = [];
  const errors: Error[] = [];
  const feed = createMessageReader((m) => messages.push(m), (e) => errors.push(e), opts);
  return { messages, errors, feed };
}
const raw = (s: string): Buffer => Buffer.from(s, 'utf8');
const reasonOf = (e: Error): unknown => (e as RpcError).data && ((e as RpcError).data as { reason: string }).reason;

const MSG = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { name: 'café ✓ 😀' } };

describe('encodeMessage', () => {
  test('Content-Length counts UTF-8 bytes, not characters; header ends with a blank line', () => {
    const out = encodeMessage(MSG);
    const json = JSON.stringify(MSG);
    const bytes = Buffer.byteLength(json, 'utf8');
    expect(bytes).toBeGreaterThan(json.length);
    expect(out.toString('utf8')).toBe(`Content-Length: ${bytes}\r\n\r\n${json}`);
  });

  test('a value with no JSON form throws', () => {
    expect(() => encodeMessage(undefined)).toThrow(TypeError);
  });
});

describe('createMessageReader', () => {
  test('one message in one chunk', () => {
    const r = collect();
    r.feed(encodeMessage(MSG));
    expect(r.messages).toEqual([MSG]);
    expect(r.errors).toEqual([]);
  });

  test('two messages in one chunk', () => {
    const r = collect();
    const second = { jsonrpc: '2.0', method: 'initialized', params: {} };
    r.feed(Buffer.concat([encodeMessage(MSG), encodeMessage(second)]));
    expect(r.messages).toEqual([MSG, second]);
    expect(r.errors).toEqual([]);
  });

  test('split in two chunks at every byte position (inside the header and inside multi-byte characters)', () => {
    const wire = encodeMessage(MSG);
    for (let i = 1; i < wire.length; i++) {
      const r = collect();
      r.feed(wire.subarray(0, i));
      r.feed(wire.subarray(i));
      expect(r.messages).toEqual([MSG]);
      expect(r.errors).toEqual([]);
    }
  });

  test('split in three chunks at every pair of byte positions, followed by a second message', () => {
    const wire = Buffer.concat([encodeMessage(MSG), encodeMessage({ jsonrpc: '2.0', id: 2, result: 'ü' })]);
    const first = encodeMessage(MSG).length;
    let runs = 0;
    for (let i = 1; i < first; i++) {
      for (let j = i + 1; j < wire.length; j++) {
        const r = collect();
        r.feed(wire.subarray(0, i));
        r.feed(wire.subarray(i, j));
        r.feed(wire.subarray(j));
        expect(r.messages).toEqual([MSG, { jsonrpc: '2.0', id: 2, result: 'ü' }]);
        expect(r.errors).toEqual([]);
        runs++;
      }
    }
    expect(runs).toBeGreaterThan(1000);
  });

  test('one byte per chunk', () => {
    const r = collect();
    const wire = encodeMessage(MSG);
    for (let i = 0; i < wire.length; i++) r.feed(wire.subarray(i, i + 1));
    expect(r.messages).toEqual([MSG]);
  });

  test('other headers are ignored; header names are case-insensitive', () => {
    const r = collect();
    const json = JSON.stringify(MSG);
    const n = Buffer.byteLength(json);
    r.feed(raw(`Content-Type: application/vscode-jsonrpc; charset=utf-8\r\ncontent-length: ${n}\r\n\r\n${json}`));
    expect(r.messages).toEqual([MSG]);
    expect(r.errors).toEqual([]);
  });

  test('a header with no Content-Length is refused; the next message is read', () => {
    const r = collect();
    r.feed(Buffer.concat([raw('Content-Type: application/json\r\n\r\n'), encodeMessage(MSG)]));
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toBeInstanceOf(RpcError);
    expect((r.errors[0] as RpcError).code).toBe(RPC_CODES.parse);
    expect(reasonOf(r.errors[0])).toBe('header');
    expect(r.errors[0].message).toMatch(/without Content-Length/);
    expect(r.messages).toEqual([MSG]);
  });

  test.each([
    ['a non-number value', 'Content-Length: 12a\r\n\r\n', /bad Content-Length/],
    ['a negative value', 'Content-Length: -4\r\n\r\n', /bad Content-Length/],
    ['a line without a colon', 'Content-Length 4\r\n\r\n', /bad header line/],
    ['two different lengths', 'Content-Length: 4\r\nContent-Length: 5\r\n\r\n', /two different/],
  ])('%s is refused', (_name, header, text) => {
    const r = collect();
    r.feed(Buffer.concat([raw(header), encodeMessage(MSG)]));
    expect(r.errors.map((e) => e.message)).toEqual([expect.stringMatching(text)]);
    expect(r.messages).toEqual([MSG]);
  });

  test(`a header over ${MAX_HEADER_BYTES} bytes without a blank line is refused and dropped`, () => {
    const r = collect();
    r.feed(raw(`X-Junk: ${'a'.repeat(MAX_HEADER_BYTES)}`));
    expect(r.errors).toHaveLength(1);
    expect(reasonOf(r.errors[0])).toBe('header');
    r.feed(encodeMessage(MSG));
    expect(r.messages).toEqual([MSG]);
  });

  test('a body over maxBytes is refused, its bytes are skipped over several chunks, the next message is read', () => {
    const r = collect({ maxBytes: 100 });
    const big = JSON.stringify({ jsonrpc: '2.0', method: 'x', params: 'z'.repeat(500) });
    const wire = Buffer.concat([raw(`Content-Length: ${Buffer.byteLength(big)}\r\n\r\n${big}`), encodeMessage(MSG)]);
    for (let i = 0; i < wire.length; i += 37) r.feed(wire.subarray(i, i + 37));
    expect(r.errors).toHaveLength(1);
    expect(reasonOf(r.errors[0])).toBe('too-large');
    expect(r.errors[0].message).toMatch(/over the limit of 100 bytes/);
    expect(r.messages).toEqual([MSG]);
  });

  test('the default cap is 64 MB: a huge Content-Length is refused before any body byte arrives', () => {
    expect(DEFAULT_MAX_BYTES).toBe(64 * 1024 * 1024);
    const r = collect();
    r.feed(raw(`Content-Length: ${DEFAULT_MAX_BYTES + 1}\r\n\r\n`));
    expect(r.errors).toHaveLength(1);
    expect(reasonOf(r.errors[0])).toBe('too-large');
    const atCap = collect({ maxBytes: Buffer.byteLength(JSON.stringify(MSG)) });
    atCap.feed(encodeMessage(MSG));
    expect(atCap.messages).toEqual([MSG]);
  });

  test('a body that is not JSON is refused as a parse error; the next message is read', () => {
    const r = collect();
    r.feed(Buffer.concat([raw('Content-Length: 5\r\n\r\n{nope'), encodeMessage(MSG)]));
    expect(r.errors).toHaveLength(1);
    expect((r.errors[0] as RpcError).code).toBe(RPC_CODES.parse);
    expect(reasonOf(r.errors[0])).toBe('json');
    expect(r.messages).toEqual([MSG]);
  });

  test('a Content-Length counting characters instead of bytes does not give the message', () => {
    const r = collect();
    const json = JSON.stringify(MSG);
    r.feed(raw(`Content-Length: ${json.length}\r\n\r\n${json}`));
    expect(r.messages).toEqual([]);
    expect(r.errors.map(reasonOf)).toEqual(['json']);
  });
});
