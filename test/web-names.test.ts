import { scanWebNames, datasetNameOf, webTextKind } from '../src/webNames/scanWebNames';
import { readJsText, jsStringText, HOLE } from '../src/webNames/jsText';
import { loadQueryContext, openQueryBase } from '../src/query/context';
import { QueryError } from '../src/query/errors';
import { formatRefs } from '../src/query/format';
import { refsAnyOf } from '../src/query/refs';
import { webNameSitesOf, webTargetOf, type WebRefsResult } from '../src/query/webNames';
import { buildTools } from '../src/mcp/tools';
import { runCli } from './helpers/runCli';
import { tmpDir, makeTree } from './helpers/tmp';

// b1305: the scanner of CSS classes, ids and data- attributes, and refs on top of it. Names are invented.

/** One site as `type name via` (proven) or `type name [part] ~` (not proven); `written` checked against the text. */
function sitesOf(rel: string, text: string): string[] {
  return scanWebNames(rel, text).sites.map((s) => {
    expect(text.slice(s.offset, s.offset + s.written.length)).toBe(s.written);
    return s.proven ? `${s.type} ${s.name} ${s.via}` : `${s.type} ${s.name}${s.part ? ` [${s.part}]` : ''} ~`;
  });
}

describe('scanWebNames: proven', () => {
  it.each([
    ['a.css', '.promo-card > #hero, .x:not(.y) {}', ['class promo-card selector', 'id hero selector', 'class x selector', 'class y selector']],
    ['a.css', '[data-promo-id="3"], a[href="#hero"] { content: attr(data-tip); }', ['data data-promo-id selector', 'id hero href=', 'data data-tip attr()']],
    ['a.css', '@media (min-width: 1px) { .promo-card { margin: .5em; } }', ['class promo-card selector']],
    ['a.scss', '.box { @extend .promo-card; }', ['class box selector', 'class promo-card @extend']],
    ['a.html', '<div class="promo-card big" id="hero" data-promo-id="1"></div>', ['class promo-card class=', 'class big class=', 'id hero id=', 'data data-promo-id attribute']],
    ['a.html', '<label for="hero"></label><a href="#hero" aria-controls="menu panel">', ['id hero for=', 'id hero href=', 'id menu aria-controls=', 'id panel aria-controls=']],
    ['a.html', '<style>.promo-card{}</style><script>document.getElementById("hero")</script>', ['class promo-card selector', 'id hero getElementById']],
    ['a.html', '<b onclick="this.classList.add(\'on\')">', ['class on classList.add']],
    ['a.php', '<div class="promo-card <?= $x ?> big"><?php echo \'<i class="ico">\'; ?>', ['class promo-card class=', 'class big class=', 'class ico class=']],
    ['a.ts', "el.classList.add('is-open', on ? 'is-on' : 'is-off');", ['class is-open classList.add', 'class is-on classList.add', 'class is-off classList.add']],
    ['a.ts', "document.querySelector<HTMLElement>('.promo-card #hero');", ['class promo-card querySelector', 'id hero querySelector']],
    ['a.ts', "q.querySelectorAll('[data-promo-id=\"' + id + '\"] .promo-card');", ['data data-promo-id querySelectorAll', 'class promo-card querySelectorAll']],
    ['a.ts', "el.closest?.('.promo-card'); $('#hero').addClass('big'); el.className = 'card';", ['class promo-card closest', 'id hero $', 'class big addClass', 'class card className']],
    ['a.ts', "el.setAttribute('data-promo-id', 1); el.setAttribute('class', 'big');", ['data data-promo-id setAttribute', 'class big class=']],
    ['a.ts', "el.dataset.promoId = 1; el.dataset['tipText'];", ['data data-promo-id dataset', 'data data-tip-text dataset']],
    ['a.ts', "const h = '<div class=\"promo-card\" data-promo-id=\"' + id + '\">';", ['class promo-card class=', 'data data-promo-id attribute']],
    ['a.ts', 'const h = `<p class="promo-card${on ? \' is-on\' : \'\'}" id="hero">`;', ['class promo-card class=', 'id hero id=']],
    ['a.ts', "const h = '<p id=\"x\" ' + more + ' class=\"big\">';", ['id x id=', 'class big class=']],
    ['a.tsx', 'const v = <div className="promo-card" id="hero" data-promo-id={id} />;', ['class promo-card class=', 'id hero id=', 'data data-promo-id attribute']],
    ['a.jsx', 'const v = <div className={"big"}>it\'s</div>;', ['class big class=']],
    ['a.ts', 'const s = css`.promo-card:hover { color: #fff; }`;', ['class promo-card selector']],
  ])('%s %s', (rel, text, want) => {
    expect(sitesOf(rel, text)).toEqual(want);
  });

  // b1382: JSX right after a word that starts an expression
  it.each([
    ['a.jsx', 'function A() {\n  return <p className="big" data-promo-id="1">x</p>;\n}'],
    ['a.js', 'function A() { return <p className="big" data-promo-id="1">x</p>; }'],
    ['a.tsx', 'function* g() { yield <p className="big" data-promo-id="1" />; }'],
    ['a.tsx', 'async () => await <p className="big" data-promo-id="1" />;'],
    ['a.tsx', 'export default <p className="big" data-promo-id="1" />;'],
    ['a.tsx', 'switch (k) { case <p className="big" data-promo-id="1" />: break; }'],
    ['a.tsx', 'if (x) a(); else <p className="big" data-promo-id="1" />;'],
    ['a.tsx', 'const f = () => <p className="big" data-promo-id="1" />;'],
  ])('%s reads JSX in %s', (rel, text) => {
    expect(sitesOf(rel, text)).toEqual(['class big class=', 'data data-promo-id attribute']);
  });
});

describe('scanWebNames: not proven', () => {
  it.each([
    ['a.ts', "const h = '<div class=\"promo-' + size + '\">';", ['class promo- [start] ~']],
    ['a.ts', 'const h = `<div class="promo-${size}">`;', ['class promo- [start] ~']],
    ['a.ts', "el.classList.add('promo-' + size);", ['class promo- [start] ~']],
    ['a.ts', "el.getAttribute('data-promo-' + k);", ['data data-promo- [start] ~']],
    ['a.ts', "const k = 'promo-' + size;", ['any promo- [start] ~']],
    ['a.ts', 'const k = `${size}-card`;', ['any -card [end] ~']],
    ['a.scss', '.promo { &-card { } }', ['class promo selector', 'any -card [end] ~']],
    ['a.scss', '.promo-#{$size} { }', ['class promo- [start] ~']],
    ['a.css', '[class^="promo-"] { }', ['class promo- [start] ~']],
    ['a.html', '<span class="promo-{{ size }}"></span>', ['class promo- [start] ~']],
    ['a.ts', 'const { promoId } = el.dataset;', ['data data-promo-id ~']],
  ])('%s %s', (rel, text, want) => {
    expect(sitesOf(rel, text)).toEqual(want);
  });
});

describe('scanWebNames: must not match', () => {
  it.each([
    ['a.css', '/* .gone */ .a { color: #fff; background: url(img/#b.png); }', ['class a selector']],
    ['a.css', '@layer base.theme; @keyframes spin { 12.5% { top: 0 } }', []],
    ['a.ts', '// .gone #gone\nconst re = /class="gone"/;', []],
    ['a.ts', "const sql = 'SELECT * FROM t WHERE id=\"gone\"';", []],
    ['a.ts', "el.matches('config.json'); el.classList.toggle('a', x === 'gone');", ['class a classList.toggle']],
    ['a.ts', "x.classList.add(pick('gone'));", []],
    ['a.ts', 'if (a < b && c > d) { f("gone"); }', []],
    ['a.ts', 'function f() { return a <b && c> d; } const x = o.return <p data-gone="1">; const y = myreturn <p data-gone="1">;', []],
    ['a.tsx', 'const v = <Tabs id="gone" className="tabs" />;', ['class tabs class=']],
    ['a.html', '<!-- <div class="gone"> -->', []],
    ['a.ts', "const msg = 'the class \"gone\" or #gone';", []],
    ['a.md', '<div class="gone">', []],
  ])('%s %s', (rel, text, want) => {
    expect(sitesOf(rel, text)).toEqual(want);
  });
});

describe('web names helpers', () => {
  it('datasetNameOf and webTextKind', () => {
    expect(datasetNameOf('data-promo-id')).toBe('promoId');
    expect(['a.css', 'a.less', 'a.vue', 'a.php', 'a.ts', 'a.tsx', 'a.py'].map(webTextKind)).toEqual(['css', 'scss', 'html', 'php', 'js', 'jsx', undefined]);
  });

  it('readJsText keeps every offset; jsStringText masks holes and escapes', () => {
    const src = 'f(`a${x}b`, "c\\"d") // e';
    const js = readJsText(src);
    expect(js.code).toHaveLength(src.length);
    expect(js.code.endsWith('    ')).toBe(true);
    expect(js.strings.map((s) => jsStringText(src, s))).toEqual([`a${HOLE.repeat(4)}b`, 'c "d']);
  });

  it('webTargetOf reads .x, #x and [data-x]; a path stays code; a bad name is refused', () => {
    expect(webTargetOf('.promo-card')).toMatchObject({ type: 'class', name: 'promo-card' });
    expect(webTargetOf('#hero')).toMatchObject({ type: 'id', name: 'hero' });
    expect(webTargetOf('[data-promo-id]')).toMatchObject({ type: 'data', name: 'data-promo-id', label: '[data-promo-id]' });
    expect(webTargetOf('./src/a.ts#f')).toBeUndefined();
    expect(webTargetOf('createOrder')).toBeUndefined();
    expect(() => webTargetOf('#a b')).toThrow(/is not an id/);
  });
});

describe('refs for web names', () => {
  const repo = makeTree(tmpDir('c4mp-webnames-'), {
    'style.css': '.promo-card { color: red; }\n#hero {}\n',
    'page.html': '<div class="promo-card" id="hero" data-promo-id="1"></div>\n<!-- promo-card -->\n',
    'app.ts': "export function f(el: HTMLElement, size: string) {\n  el.classList.add('promo-card');\n  el.classList.add('promo-' + size);\n  return el.dataset.promoId;\n}\nexport const promoCard = 1;\n",
  });

  it('lists proven places by file, the rest as not proven; no code scan needed', () => {
    const base = openQueryBase(repo);
    const r = refsAnyOf(base, '.promo-card') as WebRefsResult;
    expect(r.target).toEqual({ name: '.promo-card', type: 'class', file: 'style.css', line: 1 });
    expect(r.refs.map((s) => `${s.file}:${s.line}:${s.column} ${s.kind} ${s.via}`)).toEqual([
      'app.ts:2:21 use classList.add', 'page.html:1:13 use class=', 'style.css:1:2 definition selector',
    ]);
    expect(r.unproven.map((s) => `${s.file}:${s.line} ${s.via}`)).toEqual(['app.ts:3 classList.add, built name: promo-...', 'page.html:2 text']);
    expect(r.total).toBe(3);
    expect(r.files).toBe(3);
    expect(formatRefs(r).split('\n')[0]).toBe('style.css:1  .promo-card  (class)');
  });

  it('finds a data- name as dataset writes it, filters by kind, and says when nothing is found', () => {
    const ctx = loadQueryContext(repo);
    const r = refsAnyOf(ctx, '[data-promo-id]') as WebRefsResult;
    expect(r.refs.map((s) => `${s.file}:${s.line} ${s.via}`)).toEqual(['app.ts:4 dataset promoId', 'page.html:1 attribute']);
    expect((refsAnyOf(ctx, '#hero', { kind: 'definition' }) as WebRefsResult).refs.map((s) => s.file)).toEqual(['style.css']);
    expect(() => refsAnyOf(ctx, '.nowhere')).toThrow(QueryError);
    expect(() => refsAnyOf(ctx, '#hero', { kind: 'link' as never })).toThrow(/kind must be one of/);
    const sites = webNameSitesOf(ctx, webTargetOf('[data-promo-id]')!);
    expect(sites.proven.find((s) => s.file === 'app.ts')).toMatchObject({ written: 'promoId', name: 'data-promo-id' });
  });

  it('CLI --json equals the MCP reply', async () => {
    const cli = runCli(['refs', '[data-promo-id]', '--repo', repo, '--json']);
    expect(cli.status).toBe(0);
    const tool = buildTools(repo, {}).find((t) => t.name === 'refs')!;
    const res = (await tool.handler({ function: '[data-promo-id]' })) as { content: { text: string }[] };
    expect(res.content[0].text).toBe(cli.stdout.trimEnd());
  });
});
