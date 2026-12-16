// b574: the packed page (src/page/packData.ts + viewer/unpack.js). The decoded data must serialize byte for byte as the
// plain page data, on real page models (arch, IO and storage trees, sims, tests) and on hand-made edge cases.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vm from 'vm';
import { buildPageModel, pageData, renderDataHtml, renderViewHtml, withoutSource } from '../src/page/html';
import { packPageData, pageNodeCount, PACK_MIN_NODES, shouldPackPage } from '../src/page/packData';
import type { ViewModel, ViewNode } from '../src/types';

const UNPACK_TEXT = fs.readFileSync(path.join(__dirname, '..', 'viewer', 'unpack.js'), 'utf8');
const unpack = (packed: unknown): any => (vm.runInNewContext(UNPACK_TEXT) as (p: unknown) => unknown)(JSON.parse(JSON.stringify(packed)));
const FIXTURES = ['sample', 'io-shop', 'sim-demo-shop', 'schema-drizzle', 'layers-claim'];

let tmp: string;
const models = new Map<string, ViewModel>();

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-pack-')));
  for (const name of FIXTURES) {
    const repo = path.join(tmp, name);
    fs.cpSync(path.join(__dirname, 'fixtures', name), repo, { recursive: true });
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    models.set(name, buildPageModel({ repo }).model);
  }
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.C4MP_PAGE_PACK;
});

describe('packPageData + unpack.js round trip (b574)', () => {
  test.each(FIXTURES)('%s: decoded data serializes exactly as the plain page data', (name) => {
    const data = pageData(models.get(name)!) as Record<string, unknown>;
    const plain = JSON.stringify(data);
    const packed = packPageData(data);
    expect(JSON.stringify(unpack(packed))).toBe(plain);
    expect(JSON.stringify(data)).toBe(plain);   // the packer does not change its input
    expect(JSON.stringify(packed).length).toBeLessThan(plain.length);
  });

  test.each(FIXTURES)('%s: noSource packs like withoutSource on the plain data', (name) => {
    const data = pageData(models.get(name)!) as Record<string, unknown>;
    const want = JSON.stringify(withoutSource(JSON.parse(JSON.stringify(data)) as ViewModel));
    expect(JSON.stringify(unpack(packPageData(data, { noSource: true })))).toBe(want);
  });

  test('the fixtures cover the IO and storage trees and the computed rules', () => {
    const all = FIXTURES.map((n) => packPageData(pageData(models.get(n)!) as Record<string, unknown>));
    const roots = new Set(all.flatMap((p) => p.roots));
    expect([...roots].sort()).toEqual(['navView.root', 'root', 'storageView.root']);
    const keys = new Set(all.flatMap((p) => p.shapes.flat()));
    for (const k of ['bubble~b', 'scale~p', 'w~s', 'h~s', 'x~g', 'y~g', 'file~p', 'id~fn', 'headerH~s', 'weight~l', 'detail~kw', 'children=[]', '#cols']) {
      expect(keys).toContain(k);
    }
  });

  test('values a rule does not reproduce are stored as they are (moved bubble, odd file, NaN, -0, undefined, key order)', () => {
    const leaf = (over: Partial<ViewNode>): ViewNode => ({
      id: 'a.ts#f', kind: 'function', name: 'f', detail: 'function · 2 lines', weight: 2, children: [],
      x: 1.5, y: 2.25, w: 300 * 0.5, h: 150 * 0.5, file: 'a.ts', line: 3, endLine: 4, scale: 0.5,
      bubble: { x: 1.5 + (150 - 170) / 2, y: 2.25 + (75 - 64) / 2, w: 170, h: 64 }, ...over,
    } as ViewNode);
    const root = {
      id: 'sys', kind: 'system', name: 'S', detail: '', weight: 9, x: 0, y: 0, w: 10, h: 10, scale: 1, file: 'a.ts',
      children: [
        leaf({}),
        leaf({ id: 'b.ts#g', name: 'g', file: 'b.ts', bubble: { x: 9, y: 9, w: 170, h: 64 } }),   // file not the parent's; bubble moved
        leaf({ detail: 'function · 2 lines · stub: todo', weight: 7 }),                         // detail and weight not derivable
        leaf({ x: NaN, y: -0, code: ['a</script>', 'b'], tests: undefined } as Partial<ViewNode>),
        { y: 1, id: 'z', kind: 'class', name: 'C', children: [leaf({ id: 'z.m', name: 'm' })] } as unknown as ViewNode,
      ],
    } as unknown as ViewNode;
    const data = { schemaVersion: 1, title: 'T', root, files: [{ path: 'a.ts' }] };
    expect(JSON.stringify(unpack(packPageData(data)))).toBe(JSON.stringify(data));
  });

  test('a key the decoder could not tell apart is refused (renderViewHtml then writes the page plain)', () => {
    const root = { id: 'r', kind: 'system', name: 'R', children: [], 'a~b': 1 } as unknown as ViewNode;
    expect(() => packPageData({ root })).toThrow(/cannot be packed/);
  });

  test('a value that is not packed comes back unchanged', () => {
    expect(unpack({ root: { id: 'x' } })).toEqual({ root: { id: 'x' } });
  });
});

describe('renderViewHtml: plain below PACK_MIN_NODES, packed above or with C4MP_PAGE_PACK=1 (b574)', () => {
  const slotOf = (html: string): string => {
    const start = html.indexOf('window.C4PM_DATA = ') + 'window.C4PM_DATA = '.length;
    return html.slice(start, html.indexOf(';</script>', start));
  };

  test('a small page stays plain and byte-identical to renderDataHtml', () => {
    delete process.env.C4MP_PAGE_PACK;
    const model = models.get('sample')!;
    expect(pageNodeCount(model)).toBeLessThan(PACK_MIN_NODES);
    expect(shouldPackPage(model)).toBe(false);
    expect(renderViewHtml(model)).toBe(renderDataHtml(JSON.stringify(pageData(model))));
  });

  test('a packed page evaluates to the plain data; only the data slot differs', () => {
    const model = models.get('io-shop')!;
    delete process.env.C4MP_PAGE_PACK;
    const plainHtml = renderViewHtml(model);
    process.env.C4MP_PAGE_PACK = '1';
    const packedHtml = renderViewHtml(model);
    const noSourceHtml = renderViewHtml(model, { noSource: true });
    delete process.env.C4MP_PAGE_PACK;
    expect(packedHtml).not.toBe(plainHtml);
    const a = slotOf(packedHtml);
    const b = slotOf(plainHtml);
    expect(packedHtml.replace(a, '')).toBe(plainHtml.replace(b, ''));
    expect(JSON.stringify(vm.runInNewContext(`(${a})`))).toBe(JSON.stringify(JSON.parse(b)));
    const want = JSON.stringify(withoutSource(JSON.parse(JSON.stringify(pageData(model))) as ViewModel));
    expect(JSON.stringify(vm.runInNewContext(`(${slotOf(noSourceHtml)})`))).toBe(want);
  });

  test('C4MP_PAGE_PACK=0 keeps a page plain', () => {
    process.env.C4MP_PAGE_PACK = '0';
    expect(shouldPackPage(models.get('io-shop')!)).toBe(false);
    delete process.env.C4MP_PAGE_PACK;
  });
});
