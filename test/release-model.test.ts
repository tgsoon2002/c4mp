import * as fs from 'fs';
import * as path from 'path';
import { parseBoard } from '../src/board/parse';
import { buildReleases, ReleaseInput } from '../src/release/model';
import { parseReleaseNotes } from '../src/release/notes';
import { BoardItem } from '../src/types';

const item = (id: string, more: Partial<BoardItem> = {}): BoardItem =>
  ({ id, title: `title ${id}`, kind: 'task', status: 'done', closed: '2026-02-05', dependsOn: [], links: [], tags: [], ...more });

const boardOf = (work: BoardItem[], releases: BoardItem[] = []): ReleaseInput['board'] => ({
  schemaVersion: 1,
  boards: [{ id: 'work', name: 'Work', items: work }, { id: 'releases', name: 'Releases', items: releases }],
});

const input = (more: Partial<ReleaseInput> = {}): ReleaseInput => ({
  notes: null, board: null, tags: [], branch: 'main', cut: { kind: 'none', ref: null, date: null },
  commits: [], commitsLeft: 0, marksText: null, config: {}, ...more,
});

const notes = (...lines: string[]) => ({ file: 'CHANGELOG.md', text: lines.join('\n') });
const commit = (sha: string, subject: string) => ({ commit: sha.padEnd(40, '0'), date: '2026-02-06T00:00:00Z', subject, depth: 0 });
const cut = { kind: 'date' as const, ref: null, date: '2026-02-01' };
const release = (out: ReturnType<typeof buildReleases>, key: string) => out!.releases.find(r => r.key === key)!;
const refs = (out: ReturnType<typeof buildReleases>, key: string) => release(out, key).items.map(i => i.ref);

describe('buildReleases', () => {
  it('is null with no notes, no release on a board and no version tag, whatever work is done', () => {
    expect(buildReleases(input())).toBeNull();
    expect(buildReleases(input({
      board: boardOf([item('b1')]), commits: [commit('a', 'x')], tags: [{ name: 'nightly', commit: 'a' }],
    }))).toBeNull();
  });

  it('reads past releases from the notes, newest first, with the items they name', () => {
    const out = buildReleases(input({
      notes: notes('## 1.0.0 (2026-01-01)', '- a (b1)', '## 1.1.0 (2026-02-01)', '### Fixed', '- b b2 and b99', '## 1.1.0', '- twice'),
      board: boardOf([item('b1'), item('b2')]),
    }))!;
    expect(out.releases.map(r => [r.key, r.status, r.date])).toEqual([['1.1.0', 'past', '2026-02-01'], ['1.0.0', 'past', '2026-01-01']]);
    expect(out.releases[0].sections).toEqual([{ heading: 'Fixed', lines: ['- b b2 and b99'] }]);
    expect(out.releases[0].items).toEqual([{ ref: 'b2', kind: 'board', title: 'title b2', status: 'done', from: ['notes'] }]);
    expect(out.problems).toEqual(['CHANGELOG.md:6: a second section for 1.1.0; skipped']);
    expect(out).toMatchObject({ notesFile: 'CHANGELOG.md', branch: 'main', commitsLeft: 0 });
  });

  it('makes the next release from Unreleased, the done work after the cut and the commits, folded by b-id', () => {
    const out = buildReleases(input({
      notes: notes('## Unreleased', '- soon (b2)', '## 1.0.0 (2026-02-01)', '- shipped (b1)'),
      board: boardOf([
        item('b1'), item('b2', { status: 'in-progress', closed: undefined }), item('b3'), item('b4', { closed: '2026-01-31' }),
        item('b5', { kind: 'decision' }), item('b6', { status: 'planned', closed: undefined }), item('b7', { closed: undefined }),
      ], [item('b9', { title: 'Release 2.0.0', status: 'planned', dependsOn: ['b3'] })]),
      cut,
      commits: [commit('aaaaaaaa', 'b3: work'), commit('bbbbbbbb', 'b6 start, b3'), commit('cccccccc', 'tidy, see b9')],
      commitsLeft: 4,
    }))!;
    expect(out.releases.map(r => r.key)).toEqual(['next', '2.0.0', '1.0.0']);
    const next = out.releases[0];
    expect(next).toMatchObject({ version: null, title: 'Next', status: 'next', date: null });
    expect(next.sections).toEqual([{ heading: '', lines: ['- soon (b2)'] }]);
    expect(next.items.map(i => [i.ref, i.from, i.commits, i.plannedIn])).toEqual([
      ['b2', ['notes'], undefined, undefined],
      ['b3', ['branch'], ['aaaaaaaa', 'bbbbbbbb'], 'b9'],
      ['commit:cccccccc', ['branch'], undefined, undefined],
    ]);
    expect(next.items[2]).toMatchObject({ kind: 'commit', title: 'tidy, see b9' });
    // b6 is not done and only a commit names it; b2 is not done either, but the notes name it
    expect(next.mentioned).toEqual([
      { ref: 'b6', kind: 'board', title: 'title b6', status: 'planned', from: ['branch'], commits: ['bbbbbbbb'] },
    ]);
    expect(out).toMatchObject({ commitsLeft: 4, cut });
  });

  it('a mark on a mentioned item waits until it is done: no mark shown, no problem', () => {
    const out = buildReleases(input({
      board: boardOf([item('b1', { status: 'planned', closed: undefined })], [item('b9', { title: '2.0.0', status: 'planned' })]),
      commits: [commit('a', 'b1 start')], marksText: 'next b1 skip\n',
    }))!;
    expect(release(out, 'next').items).toEqual([]);
    expect(release(out, 'next').mentioned![0]).not.toHaveProperty('mark');
    expect(out.problems).toEqual([]);
  });

  it('takes planned and done releases from the releases board: version from the title, items from dependsOn and children', () => {
    const out = buildReleases(input({
      board: boardOf(
        [item('b1'), item('b2'), item('b3', { parent: 'b11', status: 'planned', closed: undefined }), item('b4')],
        [
          item('b10', { title: 'Release v1.0.0 (Thu)', closed: '2026-01-02', dependsOn: ['b1'] }),
          item('b11', { title: 'Release (Mon Dec 28): later', status: 'planned', due: '2026-12-28', dependsOn: ['b2', 'b10'] }),
          item('b12', { title: 'Release 1.1.0', status: 'planned', due: '2026-03-01' }),
          item('b13', { title: 'Again 1.1.0', status: 'planned' }),
        ],
      ),
    }))!;
    expect(out.releases.map(r => [r.key, r.version, r.status, r.date, r.boardItem])).toEqual([
      ['next', null, 'next', null, undefined],
      ['1.1.0', '1.1.0', 'planned', '2026-03-01', 'b12'],
      ['board:b11', null, 'planned', '2026-12-28', 'b11'],
      ['1.0.0', '1.0.0', 'past', '2026-01-02', 'b10'],
    ]);
    expect(release(out, 'board:b11').title).toBe('Release (Mon Dec 28): later');
    expect(release(out, '1.0.0').title).toBe('1.0.0');
    expect(refs(out, 'board:b11')).toEqual(['b2', 'b3']);
    expect(refs(out, 'next')).toEqual(['b2', 'b4']);   // b1 is released by the done release item
    expect(out.problems).toEqual(['releases board: b12 and b13 both name version 1.1.0; b13 is skipped']);
  });

  it('joins a board release, its notes section and its tag by version', () => {
    const out = buildReleases(input({
      notes: notes('## 1.0.0 (2026-01-01)', '- a (b1)'),
      board: boardOf([item('b1'), item('b2')], [item('b10', { title: 'Release 1.0.0', status: 'planned', dependsOn: ['b1', 'b2'] })]),
      tags: [{ name: 'v1.0.0', commit: 'abc', date: '2026-01-03T10:00:00Z' }, { name: '0.9.0', commit: 'def', date: '2025-12-01T10:00:00Z' }],
    }))!;
    const one = release(out, '1.0.0');
    expect(one).toMatchObject({ status: 'past', date: '2026-01-01', boardItem: 'b10', tag: { name: 'v1.0.0', commit: 'abc' } });
    expect(one.items.map(i => i.from)).toEqual([['notes', 'board'], ['board']]);
    expect(release(out, '0.9.0')).toMatchObject({ status: 'past', date: '2025-12-01', sections: [], items: [], tag: { name: '0.9.0' } });
  });

  it('matches only the configured tag pattern, and a tag makes a planned release past', () => {
    const out = buildReleases(input({
      board: boardOf([], [item('b10', { title: 'Release 2.0.0', status: 'planned' })]),
      tags: [{ name: 'app-2.0.0', commit: 'abc', date: '2026-04-01T00:00:00Z' }, { name: 'v9.0.0', commit: 'def' }],
      config: { tagPattern: 'app-{version}' },
    }))!;
    expect(out.releases.map(r => [r.key, r.status, r.title, r.date])).toEqual([['2.0.0', 'past', '2.0.0', '2026-04-01']]);
  });

  it('links a past release: the notes link line, else the config url, else the repo tag page', () => {
    const base = input({
      notes: notes('## 1.1.0', '## 1.0.0', '[1.0.0]: https://example.com/one'),
      tags: [{ name: 'v1.1.0', commit: 'a' }],
      repoUrl: 'https://github.com/o/r',
    });
    expect(buildReleases(base)!.releases.map(r => r.url)).toEqual(['https://github.com/o/r/releases/tag/v1.1.0', 'https://example.com/one']);
    const own = buildReleases({ ...base, tags: [], config: { url: 'https://dl.example/{tag}' } })!;
    expect(own.releases.map(r => r.url)).toEqual(['https://dl.example/v1.1.0', 'https://example.com/one']);
    expect(buildReleases({ ...base, tags: [], repoUrl: undefined })!.releases[0].url).toBeUndefined();
  });

  it('marks items of the next release (none = in) and leaves skipped targets out of their release', () => {
    const targets = [{ id: 'engine', kind: 'repo', where: 'o/e' }, { id: 'tap', kind: 'homebrew-tap', where: 'o/t' }];
    const out = buildReleases(input({
      notes: notes('## Unreleased', '## 1.0.0', '- (b3)'),
      board: boardOf([item('b1'), item('b2'), item('b3')]),
      commits: [commit('1a2b3c4d', 'no id')],
      config: { targets },
      marksText: [
        'next b1 skip # later', 'next commit:1a2b3c4d skip', 'next b3 skip', '1.0.0 target:tap skip', 'next target:nope skip',
        '1.0.0 b3 skip', '3.0.0 b1 in', 'bad line',
      ].join('\n'),
    }))!;
    const next = release(out, 'next');
    expect(next.items.map(i => [i.ref, i.mark])).toEqual([['b1', 'skip'], ['b2', undefined], ['commit:1a2b3c4d', 'skip']]);
    const paged = targets.map(t => ({ ...t, url: `https://github.com/${t.where}` }));   // b1408: the model names the page
    expect(next.targets).toEqual(paged);
    expect(release(out, '1.0.0').targets).toEqual([paged[0]]);
    expect(release(out, '1.0.0').items[0].mark).toBeUndefined();
    expect(out.problems).toEqual([
      'release-marks.txt:8: not "<release> <item> <in|skip>": "bad line"',
      'release-marks.txt: b3 is marked for next, but that release does not list it',
      'release-marks.txt: target:nope is marked for next, but releases.targets has no such id',
      'release-marks.txt: b1 is marked for 3.0.0, which is not a release here',
    ]);
  });

  const BOARD = path.resolve(__dirname, '../../.c4mp/projects/c4mp/board/board.json');
  (fs.existsSync(BOARD) ? it : it.skip)('reads the CHANGELOG and board of this repo', () => {
    const changelog = { file: 'Project/CHANGELOG.md', text: fs.readFileSync(path.resolve(__dirname, '../CHANGELOG.md'), 'utf8') };
    const board = parseBoard(fs.readFileSync(BOARD, 'utf8')).data!;
    const versions = parseReleaseNotes(changelog.text, changelog.file).releases.filter(r => r.version !== null);
    const listed = board.boards.find(b => b.id === 'releases')!.items;
    const ids = new Set(board.boards.flatMap(b => b.items.map(i => i.id)));

    const date = versions[0].date!;
    const out = buildReleases(input({ notes: changelog, board, cut: { kind: 'date', ref: null, date } }))!;

    const past = out.releases.filter(r => r.status === 'past');
    for (const n of versions) expect(past.map(r => r.version)).toContain(n.version);
    expect(out.releases.filter(r => r.boardItem).length).toBe(listed.length);
    expect(out.releases[0].status).toBe('next');
    expect(new Set(out.releases.map(r => r.key)).size).toBe(out.releases.length);
    for (const i of out.releases.flatMap(r => r.items)) expect(ids.has(i.ref)).toBe(true);
    expect(out.problems).toEqual([]);
  });
  it('marks the items of a planned release too; a mark never adds one', () => {
    const out = buildReleases(input({
      board: boardOf(
        [item('b1', { status: 'planned', closed: undefined }), item('b2', { status: 'planned', closed: undefined }), item('b3')],
        [item('b10', { title: 'Release 0.15.0', status: 'planned', dependsOn: ['b1', 'b2'] })],
      ),
      marksText: ['0.15.0 b1 skip', '0.15.0 b2 in', '0.15.0 b3 in'].join('\n'),
    }))!;
    expect(release(out, '0.15.0').items.map(i => [i.ref, i.mark])).toEqual([['b1', 'skip'], ['b2', 'in']]);
    expect(release(out, 'next').items.map(i => [i.ref, i.mark])).toEqual([['b3', undefined]]);
    expect(out.problems).toEqual(['release-marks.txt: b3 is marked for 0.15.0, but that release does not list it']);
  });
});
