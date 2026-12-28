import { boardPage, sampleBoard, TODAY } from './helpers/viewer-board-fixture';
import type { BoardPage } from './helpers/viewer-board-fixture';
import { all, byClass, serializeText } from './helpers/viewer-harness';
import type { ViewReleases } from '../src/types';

// b1373 R8: the Releases view of the board drawer (fake DOM).

const RELEASES: ViewReleases = {
  branch: 'claude/x',
  notesFile: 'CHANGELOG.md',
  cut: { kind: 'tag', ref: 'v1.0.0', date: '2026-12-01T10:00:00Z' },
  commitsLeft: 0,
  problems: ['CHANGELOG.md:3: heading "## Soon" names no version; skipped'],
  releases: [
    {
      key: 'next', version: null, title: 'Next', status: 'next', date: null,
      sections: [{
        heading: 'Added',
        lines: [
          '- <img src=x onerror=alert(1)> with `code b1` for b1 and b999,',
          '  wrapped onto a second line',
          '- see https://example.com/a_(b). Not [this](javascript:alert(1)) either',
          '```',
          '<script>x</script>',
          '```',
        ],
      }],
      items: [
        { ref: 'b1', kind: 'board', title: 'Quiz generator', status: 'done', from: ['notes'], commits: ['aaaa1111'] },
        { ref: 'b2', kind: 'board', title: '<b>not markup</b>', status: 'done', from: ['branch'], mark: 'skip' },
        { ref: 'commit:bbbb2222', kind: 'commit', title: 'tidy', from: ['branch'] },
      ],
      mentioned: [{ ref: 'b3', kind: 'board', title: 'Build makeQuiz', status: 'planned', from: ['branch'], commits: ['cccc3333'] }],
      targets: [
        { id: 'engine', kind: 'repo', where: 'someone/engine', url: 'https://github.com/someone/engine' },
        { id: 'bad', kind: 'other', where: 'javascript:alert(1)' },
      ],
    },
    { key: 'board:b9', version: null, title: 'Later', status: 'planned', date: '2027-01-05', sections: [], items: [], targets: [] },
    {
      key: '1.0.0', version: '1.0.0', title: '1.0.0', status: 'past', date: '2026-12-01', url: 'javascript:alert(1)', tag: { name: 'v1.0.0', commit: 'abc' },
      sections: [], items: [], targets: [],
    },
  ],
};

let p: BoardPage;
let B: any;

function load(opts: { board?: boolean; releases?: boolean } = {}) {
  p = boardPage({
    board: m => {
      if (opts.releases !== false) m.releases = JSON.parse(JSON.stringify(RELEASES));
      return (opts.board === false ? undefined : sampleBoard(m)) as any;
    },
  });
  B = p.sandbox.C4PM_BOARD;
  if (B) B.setToday(TODAY);
}

const $ = (id: string) => (p.sandbox.document as any).getElementById(id);
const body = () => $('board-drawer-body');
const bar = () => $('board-drawer-bar');
const tabNames = () => byClass(bar(), 'bd-seg')[0].children.map((b: any) => b.textContent);
const releases = () => byClass(body(), 'brl-rel');
const toggleOf = (title: string): any => byClass(body(), 'brl-toggle').find((t: any) => byClass(t, 'brl-name')[0].textContent === title);
const anchors = () => all(body(), (n: any) => n.tagName === 'A');
const refs = () => byClass(body(), 'brl-ref');
const openReleases = () => { B.open(); B.setView('releases'); };

describe('b1408 the release reader of Lite', () => {
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const message = () => byClass(body(), 'bd-empty').map((e: any) => e.textContent);
  /** A page with no release data; `answer` is what its reader gives. */
  function lite(answer: () => Promise<unknown>, board = true): { calls: number } {
    const seen = { calls: 0 };
    p = boardPage({
      board: board ? m => sampleBoard(m) as any : false,
      prelude: 'window.C4MP_RELEASES_LOAD = function () { return window.__releases(); };',
    });
    (p.sandbox as any).__releases = () => { seen.calls++; return answer(); };
    B = p.sandbox.C4PM_BOARD;
    return seen;
  }

  it('offers the tab before any data, reads once on the first open and then draws the result', async () => {
    const seen = lite(async () => JSON.parse(JSON.stringify(RELEASES)));
    B.open();
    expect(tabNames()).toEqual(['Timeline', 'Kanban', 'List', 'Dashboard', 'Releases']);
    expect(seen.calls).toBe(0);
    B.setView('releases');
    expect(message()).toEqual(['Loading releases…']);
    await settle();
    expect(seen.calls).toBe(1);
    expect(releases().length).toBe(3);
    B.setView('list');
    B.setView('releases');
    expect(releases().length).toBe(3);
    expect(seen.calls).toBe(1);
  });

  it('works on a page without a board', async () => {
    lite(async () => JSON.parse(JSON.stringify(RELEASES)), false);
    B.open();
    expect(tabNames()).toEqual(['Releases']);
    await settle();
    expect(releases().length).toBe(3);
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ['a failed read', async () => { throw new Error('GitHub\'s limit is used up.'); }, 'Releases not loaded: GitHub\'s limit is used up.'],
    ['a repo with nothing to show', async () => null, 'No releases: this repo has no release notes file, releases board or version tag.'],
  ])('%s is one line, and is not read again', async (_name, answer, line) => {
    const seen = lite(answer);
    openReleases();
    await settle();
    expect(message()).toEqual([line]);
    B.setView('list');
    B.setView('releases');
    await settle();
    expect([message(), seen.calls]).toEqual([[line], 1]);
  });
});

describe('b1373 R8 releases view', () => {
  beforeEach(() => load());

  it('is the tab after Dashboard, hides the board picker and lists next, planned, past', () => {
    B.open();
    expect(tabNames()).toEqual(['Timeline', 'Kanban', 'List', 'Dashboard', 'Releases']);
    const select = all(bar(), (n: any) => n.tagName === 'SELECT')[0];
    expect(select.hidden).toBeFalsy();
    B.setView('releases');
    expect(select.hidden).toBe(true);
    expect(releases().map((r: any) => byClass(r, 'brl-name')[0].textContent)).toEqual(['Next', 'Later', '1.0.0']);
    expect(releases().map((r: any) => byClass(r, 'brl-count')[0].textContent)).toEqual(['2 in · 1 skipped', '0 in', '0 items']);
    expect(serializeText(byClass(body(), 'brl-strip')[0])).toContain('claude/x');
    expect(serializeText(byClass(body(), 'brl-strip')[0])).toContain('since 1.0.0 (tag v1.0.0, 2026-12-01) · 1 item, 2 commits ready');
  });

  it('a click opens a release and a second click closes it; problems open the same way', () => {
    openReleases();
    expect(byClass(body(), 'brl-body')).toEqual([]);
    toggleOf('Next').click();
    expect(byClass(body(), 'brl-body').length).toBe(1);
    expect(byClass(body(), 'brl-item').length).toBe(4);
    expect(byClass(body(), 'brl-item')[1].classList.contains('skip')).toBe(true);
    expect(byClass(body(), 'brl-mark').map((m: any) => m.textContent)).toEqual(['in', 'skip', 'in']);   // none on a mentioned item
    toggleOf('Next').click();
    expect(byClass(body(), 'brl-body')).toEqual([]);
    byClass(body(), 'brl-problems-toggle')[0].click();
    expect(serializeText(byClass(body(), 'brl-problems')[0])).toContain('names no version');
  });

  it('note lines and titles are text only; a wrapped bullet is one line; only code, board ids and http(s) are live', () => {
    openReleases();
    toggleOf('Next').click();
    const tags = all(body(), () => true).map((n: any) => n.tagName);
    expect(tags.filter((t: string) => t === 'IMG' || t === 'SCRIPT')).toEqual([]);
    expect(all(body(), (n: any) => n.innerHTML !== undefined && n.innerHTML !== '')).toEqual([]);
    const bullets = byClass(body(), 'brl-li');
    expect(bullets.length).toBe(2);
    expect(serializeText(bullets[0])).toContain('<img src=x onerror=alert(1)>');
    expect(serializeText(bullets[0])).toContain('wrapped onto a second line');
    expect(all(bullets[0], (n: any) => n.tagName === 'CODE')[0].textContent).toBe('code b1');   // no link inside code
    expect(byClass(bullets[0], 'brl-ref').map((r: any) => r.textContent)).toEqual(['b1']);       // b999 is no board item
    expect(byClass(body(), 'brl-code')[0].textContent).toBe('<script>x</script>');
    expect(anchors().map((a: any) => a.href)).toEqual(['https://github.com/someone/engine', 'https://example.com/a_(b)']);
    expect(byClass(body(), 'brl-chip').map((c: any) => c.tagName)).toEqual(['A', 'SPAN']);
  });

  it('a past release with a javascript: url gets no link, only its tag name', () => {
    openReleases();
    expect(anchors().map((a: any) => a.href)).toEqual(['https://github.com/someone/engine']);
    expect(serializeText(releases()[2])).toContain('v1.0.0');
  });

  it('a link goes through the host openUrl when it takes it, else window.open', () => {
    openReleases();
    const seen: string[] = [];
    (p.sandbox as any).open = (url: string) => seen.push('window ' + url);
    const click = () => anchors()[0].dispatch('click', { preventDefault: () => {} });
    click();
    (p.sandbox.C4PM_HOST as any).openUrl = (url: string) => { seen.push('host ' + url); return true; };
    click();
    expect(seen).toEqual(['window https://github.com/someone/engine', 'host https://github.com/someone/engine']);
  });

  it('a click on an item or a board id selects the b-item and keeps the release open', () => {
    openReleases();
    toggleOf('Next').click();
    byClass(body(), 'brl-item-main')[0].click();
    expect(B.selectedId()).toBe('b1');
    expect(byClass(body(), 'brl-item')[0].classList.contains('sel')).toBe(true);
    B.select(null);
    refs()[0].click();
    expect(B.selectedId()).toBe('b1');
    expect(byClass(body(), 'brl-body').length).toBe(1);
  });

  it('a page with releases and no board has the drawer with the Releases view only', () => {
    load({ board: false });
    expect($('btn-board').hidden).toBe(false);
    B.setView('list');
    B.open();
    expect(B.view()).toBe('releases');
    expect(tabNames()).toEqual(['Releases']);
    expect(releases().length).toBe(3);
    toggleOf('Next').click();
    expect(refs()).toEqual([]);   // no board: ids stay text
  });

  it('a page with a board and no releases has no Releases tab; with neither there is no drawer', () => {
    load({ releases: false });
    B.open();
    expect(tabNames()).toEqual(['Timeline', 'Kanban', 'List', 'Dashboard']);
    load({ releases: false, board: false });
    expect(B).toBeUndefined();
  });
});

describe('b1411 the in / skip toggles', () => {
  const PRELUDE = `window.__calls = [];
window.C4PM_LIVE = { generation: 1, stamps: { plan: 'p', board: 'b', marks: 'm1' }, settings: {}, error: null,
  dirty: function () {}, isDirty: function () { return false; },
  request: function (m, p, b) { return new Promise(function (res, rej) { window.__calls.push({ m: m, p: p, b: b, res: res, rej: rej }); }); } };`;
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const calls = (): any[] => (p.sandbox.__calls as any[]).filter(c => c.p === 'api/release-mark');
  const buttons = (root: any = body()) => byClass(root, 'brl-mark-btn');
  const rows = () => byClass(body(), 'brl-item');
  const error = () => byClass(body(), 'brl-mark-error').map((e: any) => e.textContent);

  /** A served page: the fixture plus a planned release with a version and a skipped target on Next. */
  function served() {
    const data: ViewReleases = JSON.parse(JSON.stringify(RELEASES));
    data.releases.splice(1, 0, { key: '2.0.0', version: '2.0.0', title: '2.0.0', status: 'planned', date: null, sections: [], targets: [],
      items: [{ ref: 'b5', kind: 'board', title: 'Batch translate', from: ['board'] }] });
    data.releases[0].skippedTargets = [{ id: 'tap', kind: 'homebrew-tap', where: 'o/tap' }];
    p = boardPage({ prelude: PRELUDE, board: m => { m.releases = data; return sampleBoard(m) as any; } });
    B = p.sandbox.C4PM_BOARD;
    openReleases();
  }

  it('a page that cannot write (c4mp view, VS Code static) draws none', () => {
    load();
    openReleases();
    toggleOf('Next').click();
    expect(buttons()).toEqual([]);
    expect(byClass(body(), 'brl-target')).toEqual([]);
  });

  it('served: next and a versioned planned release have them, past and a planned one without a version do not', () => {
    served();
    expect(buttons(releases()[0]).map((b: any) => b.textContent)).toEqual(['in', 'in', 'skip']);   // the targets, one skipped
    toggleOf('Next').click();
    toggleOf('2.0.0').click();
    toggleOf('Later').click();
    toggleOf('1.0.0').click();
    expect(rows().map((r: any) => buttons(r).map((b: any) => b.textContent))).toEqual([['in'], ['skip'], ['in'], ['in'], ['in']]);
    expect(serializeText(rows()[3])).toContain('takes effect once done');
    expect(buttons(releases()[2])).toEqual([]);
    expect(serializeText(releases()[2])).toContain('No version yet');
    expect(buttons(releases()[3])).toEqual([]);
  });

  it('a click sends the mark with the marks stamp; the answer changes the row and the stamp', async () => {
    served();
    toggleOf('Next').click();
    buttons(rows()[0])[0].click();
    expect(calls().map(c => [c.m, c.p, c.b])).toEqual([['POST', 'api/release-mark', { expect: 'm1', release: 'next', item: 'b1', mark: 'skip' }]]);
    expect(buttons().every((b: any) => b.disabled)).toBe(true);
    calls()[0].res({ status: 200, json: { ok: true, stamp: 'm2' } });
    await settle();
    expect(rows()[0].classList.contains('skip')).toBe(true);
    expect(buttons(rows()[0])[0].textContent).toBe('skip');
    expect(byClass(releases()[0], 'brl-count')[0].textContent).toBe('1 in · 2 skipped');
    buttons(rows()[0])[0].click();
    expect(calls()[1].b).toEqual({ expect: 'm2', release: 'next', item: 'b1', mark: 'in' });
  });

  it('a mentioned item and a skipped target toggle too', async () => {
    served();
    toggleOf('Next').click();
    buttons(rows()[3])[0].click();
    calls()[0].res({ status: 200, json: { ok: true, stamp: 'm2' } });
    await settle();
    expect(calls()[0].b).toMatchObject({ item: 'b3', mark: 'skip' });
    expect(buttons(rows()[3])[0].textContent).toBe('skip');
    const tap = byClass(releases()[0], 'brl-target').find((t: any) => serializeText(t).includes('tap'))!;
    buttons(tap)[0].click();
    expect(calls()[1].b).toEqual({ expect: 'm2', release: 'next', item: 'target:tap', mark: 'in' });
    calls()[1].res({ status: 200, json: { ok: true, stamp: 'm3' } });
    await settle();
    expect(byClass(releases()[0], 'brl-chip').filter((c: any) => c.classList.contains('skip'))).toEqual([]);
  });

  it.each<[string, (c: any) => void, string]>([
    ['a refusal', c => c.res({ status: 422, json: { ok: false, error: { code: 'not-found', message: 'release mark: b1 is not in release next' } } }),
      'Mark not saved: release mark: b1 is not in release next'],
    ['a busy lock', c => c.res({ status: 409, json: { message: 'another c4mp write is running' } }), 'Mark not saved: another c4mp write is running'],
    ['a stopped serve', c => c.rej(new Error('gone')), 'Mark not saved: c4mp serve is not running.'],
  ])('%s is one line and the row stays', async (_name, answer, line) => {
    served();
    toggleOf('Next').click();
    buttons(rows()[0])[0].click();
    answer(calls()[0]);
    await settle();
    expect(error()).toEqual([line]);
    expect(buttons(rows()[0])[0].textContent).toBe('in');
    expect((buttons(rows()[0])[0] as any).disabled).toBeFalsy();
  });
});
