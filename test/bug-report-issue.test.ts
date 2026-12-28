import { ISSUES_URL } from '../src/constants';
import { issueUrl } from '../src/services/bugReport';
import pkg from '../package.json';

const report = { version: '0.13.0', os: 'darwin arm64', node: 'v20.0.0', message: 'boom\nat stack line one\nat stack line two', argv: ['show', 'x'] };
const decode = (url: string): { title: string; body: string } => {
  const u = new URL(url);
  return { title: u.searchParams.get('title') ?? '', body: u.searchParams.get('body') ?? '' };
};

describe('ISSUES_URL (b776)', () => {
  it('is the one constant: package.json bugs.url holds the same text', () => {
    expect(ISSUES_URL).toBe('https://github.com/tgsoon2002/c4mp/issues');
    expect(pkg.bugs.url).toBe(ISSUES_URL);
  });
});

describe('issueUrl (b776)', () => {
  it('prefilled new-issue link: title, short body with the version, no stack lines', () => {
    const { url, truncated } = issueUrl(report);
    expect(url.startsWith('https://github.com/tgsoon2002/c4mp/issues/new?title=')).toBe(true);
    expect(truncated).toBe(false);
    const { title, body } = decode(url);
    expect(title).toBe('Bug: boom');
    expect(body).toContain('c4mp 0.13.0');
    expect(body).toContain('command: show x');
    expect(body).not.toContain('stack line');
  });
  it('no message: a title with the version', () => {
    expect(decode(issueUrl({ version: '1.2.3', os: 'o', node: 'n' }).url).title).toBe('Bug report from c4mp 1.2.3');
  });
  it('a 20 KB message: url within maxLength, truncated', () => {
    const r = issueUrl({ ...report, message: 'x'.repeat(20000) });
    expect(r.url.length).toBeLessThanOrEqual(6000);
    expect(r.truncated).toBe(true);
    expect(issueUrl({ ...report, message: 'y'.repeat(300) }, { maxLength: 400 }).url.length).toBeLessThanOrEqual(400);
  });
  it('a token and a path are cleaned; the title is at most 80 chars', () => {
    const { title, body } = decode(issueUrl({ ...report, message: `bad ghp_${'a'.repeat(36)} in /etc/passwd ${'z'.repeat(200)}` }).url);
    expect(body).toContain('<redacted>');
    expect(body).toContain('<path>');
    expect(body).not.toContain('ghp_');
    expect(title.length).toBeLessThanOrEqual(80);
  });
  it('baseUrl override', () => {
    expect(issueUrl(report, { baseUrl: 'https://example.test/r/issues' }).url.startsWith('https://example.test/r/issues/new?title=')).toBe(true);
  });
});

describe('issueUrl with half an emoji (QA)', () => {
  it('a cut inside an emoji never throws (title at 80 chars, body truncation)', () => {
    expect(() => issueUrl({ ...report, message: `${'a'.repeat(74)}😀` })).not.toThrow();
    const r = issueUrl({ ...report, message: '😀'.repeat(3000) });
    expect(r.truncated).toBe(true);
    expect(r.url.length).toBeLessThanOrEqual(6000);
    expect(() => decodeURIComponent(r.url)).not.toThrow();
  });
});
