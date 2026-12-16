import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { inflateRawSync } from 'zlib';
import { crc32, writeZip } from '../src/util/zip';

/** A tiny reader: walks the central directory and returns name -> content (checks the CRC). */
function readZip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const body = buf.subarray(start, start + csize);
    const data = method === 8 ? inflateRawSync(body) : body;
    expect(crc32(data)).toBe(crc);
    out.set(name, Buffer.from(data));
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

describe('writeZip', () => {
  it('crc32 of "123456789" is cbf43926', () => {
    expect(crc32(Buffer.from('123456789')).toString(16)).toBe('cbf43926');
  });

  it('round-trips two files, an empty file and a UTF-8 name', () => {
    const zip = writeZip([
      { name: 'a.c4', data: Buffer.from('system A\n') },
      { name: 'dir/b.txt', data: Buffer.from('bbb') },
      { name: 'empty.txt', data: Buffer.alloc(0) },
      { name: 'wireframe/café-中.html', data: Buffer.from('<p>x</p>') },
    ]);
    const files = readZip(zip);
    expect([...files.keys()]).toEqual(['a.c4', 'dir/b.txt', 'empty.txt', 'wireframe/café-中.html']);
    expect(files.get('a.c4')?.toString()).toBe('system A\n');
    expect(files.get('empty.txt')?.length).toBe(0);
  });

  it('refuses .., absolute, backslash and duplicate names', () => {
    const one = (name: string) => () => writeZip([{ name, data: Buffer.from('x') }]);
    expect(one('../x')).toThrow(/not allowed/);
    expect(one('a/../x')).toThrow(/not allowed/);
    expect(one('/abs')).toThrow(/not allowed/);
    expect(one('a\\b')).toThrow(/not allowed/);
    expect(() =>
      writeZip([
        { name: 'a', data: Buffer.alloc(0) },
        { name: 'a', data: Buffer.alloc(0) },
      ]),
    ).toThrow(/duplicate/);
  });

  it('deflates a 100 KB repetitive file smaller, stores a tiny one', () => {
    const big = Buffer.from('c4mp '.repeat(20_000));
    expect(writeZip([{ name: 'big.txt', data: big }]).length).toBeLessThan(big.length / 10);
    expect(
      readZip(writeZip([{ name: 'big.txt', data: big }]))
        .get('big.txt')
        ?.equals(big),
    ).toBe(true);
    const tiny = writeZip([{ name: 't', data: Buffer.from('a') }]);
    expect(tiny.readUInt16LE(8)).toBe(0);
  });

  it('is read back by unzip when it is installed', () => {
    if (spawnSync('unzip', ['-v']).error) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-zip-'));
    try {
      const file = path.join(dir, 'x.zip');
      fs.writeFileSync(file, writeZip([{ name: 'x/y.txt', data: Buffer.from('hello'.repeat(500)) }]));
      const res = spawnSync('unzip', ['-p', file, 'x/y.txt'], { encoding: 'utf8' });
      expect(res.stdout).toBe('hello'.repeat(500));
      expect(spawnSync('unzip', ['-t', file]).status).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
