import * as fs from 'fs';
import * as path from 'path';
import { loadQueryContext, openQueryBase } from '../src/query/context';
import { searchContent, SEARCH_MAX_FILE_BYTES, wordMatcher } from '../src/query/search';
import { formatSearch } from '../src/query/format';
import { QueryError } from '../src/query/errors';
import { buildTools } from '../src/mcp/tools';
import { runCli } from './helpers/runCli';
import { tmpDir, makeTree } from './helpers/tmp';

// P8-search: content search on a small fixture repo (ts function, html, css, binary, big file, ignored folders).
let repo: string;

beforeAll(() => {
  repo = makeTree(tmpDir('c4pm-search-'), {
    'pay.ts': `export class Pay {
  charge(n: number) {
    if (n < 0) throw new Error('Payment declined');
    return n;
  }
}
// payment declined elsewhere
`,
    'page.html': '<p>Payment declined</p>\n<p>ok</p>\n',
    'style.css': '.err::after { content: "Payment declined"; }\n',
    'big.txt': 'Payment declined\n' + 'x'.repeat(SEARCH_MAX_FILE_BYTES),
    'node_modules/dep/index.js': "console.log('Payment declined');\n",
    'dist/out.js': "console.log('Payment declined');\n",
    'skipme/a.html': 'Payment declined\n',
    '.c4pmrc.json': JSON.stringify({ ignore: ['skipme'] }),
  });
  fs.writeFileSync(path.join(repo, 'blob.html'), Buffer.concat([Buffer.from('Payment declined'), Buffer.from([0, 1, 2])]));
});

const search = (opts: Partial<Parameters<typeof searchContent>[1]> & { query: string }) =>
  searchContent(loadQueryContext(repo), opts);

describe('searchContent', () => {
  it('finds literal text in ts, html and css, sorted by file then line, with counts', async () => {
    const r = await search({ query: 'Payment declined' });
    expect(r.results.map((h) => `${h.file}:${h.line}`)).toEqual(['page.html:1', 'pay.ts:3', 'pay.ts:7', 'style.css:1']);
    expect(r.total).toBe(4);
    expect(r.truncated).toBe(false);
    expect(r.filesSearched).toBe(4); // pay.ts, page.html, style.css and .c4pmrc.json
    expect(r.filesSkipped).toEqual({ binary: 1, tooBig: 1 });
    expect(r.results[0].text).toBe('<p>Payment declined</p>');
  });

  it('names the enclosing method and an owner; null function outside a function or without a handler', async () => {
    const r = await search({ query: 'Payment declined' });
    const by = (f: string, l: number) => r.results.find((h) => h.file === f && h.line === l)!;
    expect(by('pay.ts', 3).function).toBe('Pay.charge');
    expect(by('pay.ts', 3).owner).toEqual(expect.any(String));
    expect(by('pay.ts', 7).function).toBeNull();
    expect(by('page.html', 1)).toMatchObject({ function: null, owner: null });
  });

  it('is case-insensitive by default and case-sensitive with caseSensitive', async () => {
    expect((await search({ query: 'PAYMENT DECLINED' })).total).toBe(4);
    expect((await search({ query: 'payment declined', caseSensitive: true })).results.map((h) => h.line)).toEqual([7]);
  });

  it('regex, ext filter, max + truncated, context', async () => {
    expect((await search({ query: 'Pay\\w+ dec', regex: true })).total).toBe(4);
    expect((await search({ query: 'Payment declined', ext: ['html'] })).results.map((h) => h.file)).toEqual(['page.html']);
    const cut = await search({ query: 'Payment declined', max: 2 });
    expect(cut.results).toHaveLength(2);
    expect(cut).toMatchObject({ total: 4, truncated: true });
    const ctx = await search({ query: 'Payment declined', ext: ['.ts'], max: 1, context: 1 });
    expect(ctx.results[0].before).toEqual(['charge(n: number) {']);
    expect(ctx.results[0].after).toEqual(['return n;']);
  });

  it('refuses an empty query, a bad regex and a bad max', async () => {
    for (const o of [{ query: ' ' }, { query: '(', regex: true }, { query: 'a', max: 0 }, { query: 'a', context: 99 }]) {
      await expect(search(o)).rejects.toThrow(QueryError);
    }
  });

  it('text output groups hits by file and ends with the counts', async () => {
    const text = formatSearch(await search({ query: 'Payment declined' }));
    expect(text.split('\n')[0]).toBe('page.html');
    expect(text).toContain('(Pay.charge)');
    expect(text.split('\n').pop()).toBe('4 hits in 4 files searched, 2 skipped (1 binary, 1 too big)');
  });

  it('b680: a search with no hit gives the same result without the scan (full() never called)', async () => {
    const base = { ...openQueryBase(repo), full: (): never => { throw new Error('the scan must not run'); } };
    for (const o of [{ query: 'zzzz-no-hit' }, { query: 'zz+-nothing', regex: true, context: 2 }, { query: 'Payment declined', ext: ['.py'] }]) {
      expect(await searchContent(base, o)).toEqual(await searchContent(loadQueryContext(repo), o));
    }
  });

  it('b680: with hits the scan runs once, and each hit still has its function and owner', async () => {
    const opened = openQueryBase(repo);
    expect(opened.full()).toBe(opened.full());   // openQueryBase memo: one scan per base
    let calls = 0;
    const base = { ...opened, full: () => { calls++; return opened.full(); } };
    const r = await searchContent(base, { query: 'Payment declined' });
    expect(calls).toBe(1);
    expect(r).toEqual(await search({ query: 'Payment declined' }));
    expect(r.results.find((h) => h.file === 'pay.ts' && h.line === 3)).toMatchObject({ function: 'Pay.charge', owner: expect.any(String) });
  });
});

describe('CLI --json and MCP return the same object', () => {
  it('search', async () => {
    const cli = runCli(['search', 'payment declined', '--repo', repo, '--json', '--context', '1', '--max', '3']);
    expect(cli.status).toBe(0);
    const tool = buildTools(repo, {}).find((t) => t.name === 'search')!;
    const res = (await tool.handler({ query: 'payment declined', context: 1, max: 3 })) as { content: { text: string }[] };
    expect(res.content[0].text).toBe(cli.stdout.trimEnd());
    expect(JSON.parse(cli.stdout).truncated).toBe(true);
  });
});

describe('b1301 word, count, files, several texts', () => {
  let wordRepo: string;
  beforeAll(() => {
    wordRepo = makeTree(tmpDir('c4pm-search-word-'), {
      'names.css': ['.ad-box { }', '.ad-box-large { }', '.my-ad-box { }', '.ad-top { }', '/* read-only */', '.ad { }'].join('\n') + '\n',
      'many.ts': Array.from({ length: 8 }, (_, i) => `const n${i} = 'hit';`).join('\n') + '\n',
      'or.ts': 'alpha\nbeta\n',
    });
  });

  it.each([
    ['ad-box', 'ad-box-large', false],
    ['ad-box', 'my-ad-box', false],
    ['ad-box', 'ad-box', true],
    ['ad', 'ad-box', true],
    ['ad-', 'ad-top', true],
    ['ad-', 'read-only', false],
  ] as const)('--word %s in %s → %s', (needle, hay, hit) => {
    const at = wordMatcher(needle);
    const i = hay.indexOf(needle);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(at(hay, i)).toBe(hit);
  });

  it('searchContent --word follows the hyphen rule on files', async () => {
    const ctx = loadQueryContext(wordRepo);
    const files = async (q: string) =>
      (await searchContent(ctx, { query: q, word: true, ext: ['.css'] })).results.map((h) => `${h.file}:${h.line}:${h.text}`);
    expect(await files('ad-box')).toEqual(['names.css:1:.ad-box { }']);
    expect(await files('ad')).toEqual([
      'names.css:1:.ad-box { }',
      'names.css:2:.ad-box-large { }',
      'names.css:3:.my-ad-box { }',
      'names.css:4:.ad-top { }',
      'names.css:6:.ad { }',
    ]);
    expect(await files('ad-')).toEqual(['names.css:1:.ad-box { }', 'names.css:2:.ad-box-large { }', 'names.css:4:.ad-top { }']);
  });

  it('--count and --files count every hit, past --max', async () => {
    const ctx = loadQueryContext(wordRepo);
    const cut = await searchContent(ctx, { query: 'hit', max: 2, ext: ['.ts'] });
    expect(cut.results).toHaveLength(2);
    expect(cut.total).toBe(8);
    const counted = await searchContent(ctx, { query: 'hit', max: 2, count: true, ext: ['.ts'] });
    expect(counted).toEqual({ files: [{ file: 'many.ts', count: 8 }], total: 8 });
    const named = await searchContent(ctx, { query: 'hit', max: 2, files: true, ext: ['.ts'] });
    expect(named).toEqual(counted);
    expect(formatSearch(counted).split('\n')).toEqual(['many.ts:8', '8']);
    expect(formatSearch(named, true)).toBe('many.ts');
  });

  it('several texts are OR', async () => {
    const r = await searchContent(loadQueryContext(wordRepo), { query: 'alpha', any: ['beta'], ext: ['.ts'] });
    expect(r.results.map((h) => h.text)).toEqual(['alpha', 'beta']);
    expect(r.total).toBe(2);
  });

  it('refuses --word with --regex, and count/files with each other or --context', async () => {
    const ctx = loadQueryContext(wordRepo);
    await expect(searchContent(ctx, { query: 'a', regex: true, word: true })).rejects.toThrow(QueryError);
    await expect(searchContent(ctx, { query: 'a', count: true, files: true })).rejects.toThrow(QueryError);
    await expect(searchContent(ctx, { query: 'a', count: true, context: 1 })).rejects.toThrow(QueryError);
    await expect(searchContent(ctx, { query: 'a', files: true, context: 1 })).rejects.toThrow(QueryError);
  });

  it('MCP --json equals CLI for --count, --files, --word and several texts', async () => {
    const tool = buildTools(wordRepo, {}).find((t) => t.name === 'search')!;
    const same = async (cliArgs: string[], mcp: Record<string, unknown>) => {
      const cli = runCli(['search', ...cliArgs, '--repo', wordRepo, '--json']);
      expect(cli.status).toBe(0);
      const res = (await tool.handler(mcp)) as { content: { text: string }[] };
      expect(res.content[0].text).toBe(cli.stdout.trimEnd());
    };
    await same(['hit', '--count', '--max', '2', '--ext', '.ts'], { query: 'hit', count: true, max: 2, ext: ['.ts'] });
    await same(['hit', '--files', '--ext', '.ts'], { query: 'hit', files: true, ext: ['.ts'] });
    await same(['ad-box', '--word', '--ext', '.css'], { query: 'ad-box', word: true, ext: ['.css'] });
    await same(['alpha', 'beta', '--ext', '.ts'], { query: 'alpha', any: ['beta'], ext: ['.ts'] });
  });
});
