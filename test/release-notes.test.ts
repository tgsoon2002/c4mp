import * as fs from 'fs';
import * as path from 'path';
import { expandMentions, parseReleaseNotes } from '../src/release/notes';

const parse = (lines: string[]) => parseReleaseNotes(lines.join('\n'), 'CHANGELOG.md');

describe('parseReleaseNotes', () => {
  it.each([
    ['## [1.2.0] - 2026-12-26', '1.2.0', false, '2026-12-26'],
    ['## [Unreleased]', null, true, null],
    ['## 0.14.0 (2026-12-26)', '0.14.0', false, '2026-12-26'],
    ['## Unreleased', null, true, null],
    ['## UNRELEASED', null, true, null],
    ['## v1.2.0', '1.2.0', false, null],
    ['## 1.2.0 - 2026-12-26', '1.2.0', false, '2026-12-26'],
    ['## 1.2.0 \u2014 2026-12-26', '1.2.0', false, '2026-12-26'],
    ['## Version 1.2.0', '1.2.0', false, null],
    ['## 1.2.0', '1.2.0', false, null],
    ['## 1.2 (2026-01-01)', '1.2', false, '2026-01-01'],
    ['## [v2.0.0-rc.1] - 2026-01-01', '2.0.0-rc.1', false, '2026-01-01'],
  ])('reads %j', (heading, version, unreleased, date) => {
    const out = parse([heading, '- a']);
    expect(out.problems).toEqual([]);
    expect(out.releases).toEqual([{ version, unreleased, date, heading, line: 1, sections: [{ heading: '', lines: ['- a'] }] }]);
  });

  it('keeps sections as written, skips the intro, handles CRLF and a BOM', () => {
    const out = parseReleaseNotes(['\uFEFF# Changelog', '', 'What changed.', '', '## 1.0.0 (2026-01-01)', '',
      '### Added', '- one', '  more of one', '', '- two', '', '### Security ###', '- three', ''].join('\r\n'), 'CHANGELOG.md');
    expect(out.intro).toBe('# Changelog\n\nWhat changed.');
    expect(out.releases[0].line).toBe(5);
    expect(out.releases[0].sections).toEqual([
      { heading: 'Added', lines: ['- one', '  more of one', '', '- two'] },
      { heading: 'Security', lines: ['- three'] },
    ]);
  });

  it('skips a heading with no version, with a problem line, and its body', () => {
    const out = parse(['## 1.0.0', '- a', '## Upgrading from Node 18.1', '- not a note', '## 0.9.0', '- b']);
    expect(out.problems).toEqual(['CHANGELOG.md:3: heading "## Upgrading from Node 18.1" names no version; skipped']);
    expect(out.releases.map(r => [r.version, r.sections])).toEqual([
      ['1.0.0', [{ heading: '', lines: ['- a'] }]],
      ['0.9.0', [{ heading: '', lines: ['- b'] }]],
    ]);
  });

  it('does not read headings inside a code fence', () => {
    const out = parse(['## 1.0.0', '```md', '## 9.9.9', '```', '- a']);
    expect(out.releases.map(r => r.version)).toEqual(['1.0.0']);
    expect(out.releases[0].sections[0].lines).toEqual(['```md', '## 9.9.9', '```', '- a']);
  });

  it('gives a release the url of its link line and keeps the link lines out of the notes', () => {
    const out = parse(['## [Unreleased]', '- a', '## [1.2.0] - 2026-01-01', '- b', '',
      '[Unreleased]: https://example.com/compare/v1.2.0...HEAD', '[1.2.0]: https://example.com/releases/v1.2.0', '[docs]: https://example.com/docs']);
    expect(out.releases.map(r => r.url)).toEqual(['https://example.com/compare/v1.2.0...HEAD', 'https://example.com/releases/v1.2.0']);
    expect(out.releases[1].sections[0].lines).toEqual(['- b', '', '[docs]: https://example.com/docs']);
  });

  it('reports a range wider than 200 ids', () => {
    const out = parse(['## 1.0.0', '- all of b1-b1000']);
    expect(out.problems).toEqual(['CHANGELOG.md:2: b1-b1000 is wider than 200 ids; only its two ends are read']);
  });

  it('reads every version heading of this repo', () => {
    const text = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
    const headings = text.split('\n').filter(l => /^## (Unreleased\b|\d)/.test(l));
    const out = parseReleaseNotes(text, 'CHANGELOG.md');
    expect(out.problems).toEqual([]);
    expect(headings.length).toBeGreaterThan(1);
    expect(out.releases.map(r => r.heading)).toEqual(headings.map(l => l.trimEnd()));
    expect(out.releases.filter(r => !r.unreleased && (r.version === null || r.date === null))).toEqual([]);
    expect(out.releases[out.releases.length - 1]).toMatchObject({ version: '0.1.0', date: '2026-09-29' });
  });
});

describe('expandMentions', () => {
  it('reads ids and ranges, once each, in order', () => {
    expect(expandMentions('Fixed it (b1366), see b770-b777 and b1366.')).toEqual(
      ['b1366', 'b770', 'b771', 'b772', 'b773', 'b774', 'b775', 'b776', 'b777']);
  });
  it('ignores words that only look like ids', () => {
    expect(expandMentions('ab12 b12x b B12 sub_b12')).toEqual([]);
  });
  it('reads only the ends of a too wide or backwards range', () => {
    expect(expandMentions('b1-b1000')).toEqual(['b1', 'b1000']);
    expect(expandMentions('b9-b7')).toEqual(['b9', 'b7']);
    expect(expandMentions('b1-b200')).toHaveLength(200);
  });
});
