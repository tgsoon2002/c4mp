import * as path from 'path';
import { parsePageMessage, hereFor, openMapMode, hereMessage, revealMessage, settingMessage } from '../editors/vscode/src/mapMessages';

const repo = path.resolve('/tmp/proj');
const ed = (scheme: string, fsPath: string) => ({ uri: { scheme, fsPath } });

describe('parsePageMessage', () => {
  it('accepts the four shapes and drops extra keys', () => {
    expect(parsePageMessage({ c4mp: 'open', file: 'a.ts', line: 3, x: 1 })).toEqual({ c4mp: 'open', file: 'a.ts', line: 3 });
    expect(parsePageMessage({ c4mp: 'ready', x: 1 })).toEqual({ c4mp: 'ready' });
    expect(parsePageMessage({ c4mp: 'banner', action: 'startServe' })).toEqual({ c4mp: 'banner', action: 'startServe' });
    expect(parsePageMessage({ c4mp: 'banner', action: 'rebuild' })).toEqual({ c4mp: 'banner', action: 'rebuild' });
    expect(parsePageMessage({ c4mp: 'banner', action: 'useStatic' })).toEqual({ c4mp: 'banner', action: 'useStatic' });
    expect(parsePageMessage({ c4mp: 'revealFailed', id: 'f1' })).toEqual({ c4mp: 'revealFailed', id: 'f1' });
  });
  it('rejects everything else', () => {
    for (const bad of [null, undefined, 'x', 3, [], {}, { c4mp: 'exec' }, { c4mp: 'open', file: 1, line: 1 }, { c4mp: 'open', file: 'a' }, { c4mp: 'banner', action: 'rm' }, { c4mp: 'revealFailed' }]) {
      expect(parsePageMessage(bad)).toBeNull();
    }
  });
  it('openUrl accepts an https address, as the URL parser reads it, and drops extra keys', () => {
    const url = 'https://github.com/o/r/releases/tag/v1.0.0';
    expect(parsePageMessage({ c4mp: 'openUrl', url, x: 1 })).toEqual({ c4mp: 'openUrl', url });
    expect(parsePageMessage({ c4mp: 'openUrl', url: 'HTTPS://Example.com' })).toEqual({ c4mp: 'openUrl', url: 'https://example.com/' });
  });
  it.each([
    'http://example.com/', 'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'vscode://file/a', 'command:workbench.action.quit',
    '//example.com/a', 'example.com', 'https://', '', 5, null, undefined, ['https://example.com/'],
  ])('openUrl refuses %p', (url) => {
    expect(parsePageMessage({ c4mp: 'openUrl', url })).toBeNull();
  });
});

describe('hereFor: a file named ..x', () => {
  it('is inside the repo', () => {
    const repo = path.resolve('/w/repo');
    expect(hereFor(repo, { uri: { scheme: 'file', fsPath: path.join(repo, '..x') } })).toBe('..x');
  });
});

describe('hereFor', () => {
  it('a file in the repo is repo-relative with /', () => {
    expect(hereFor(repo, ed('file', path.join(repo, 'src', 'a.ts')))).toBe('src/a.ts');
  });
  it('outside, untitled, output, none and the repo itself are null', () => {
    expect(hereFor(repo, ed('file', path.resolve('/tmp/other/a.ts')))).toBeNull();
    expect(hereFor(repo, ed('untitled', 'Untitled-1'))).toBeNull();
    expect(hereFor(repo, ed('output', path.join(repo, 'a.ts')))).toBeNull();
    expect(hereFor(repo, undefined)).toBeNull();
    expect(hereFor(repo, ed('file', repo))).toBeNull();
  });
});

describe('openMapMode', () => {
  it('all 2 x 2 x 2 inputs', () => {
    for (const running of [false, true]) {
      for (const embedded of [false, true]) {
        for (const autoStart of [false, true]) {
          const want = running ? (embedded ? 'live' : 'static') : autoStart ? 'start-then-live' : 'static';
          expect(openMapMode({ running, embedded }, autoStart, false)).toBe(want);
          expect(openMapMode({ running, embedded }, autoStart, true)).toBe('static');
        }
      }
    }
  });
  it('named cases', () => {
    expect(openMapMode({ running: false, embedded: false }, false, false)).toBe('static');
    expect(openMapMode({ running: false, embedded: false }, true, false)).toBe('start-then-live');
    expect(openMapMode({ running: true, embedded: true }, false, false)).toBe('live');
    expect(openMapMode({ running: true, embedded: false }, true, false)).toBe('static');
  });
});

describe('builders', () => {
  it('shapes', () => {
    expect(hereMessage(null)).toEqual({ c4mp: 'here', file: null });
    expect(hereMessage('a.ts')).toEqual({ c4mp: 'here', file: 'a.ts' });
    expect(revealMessage('x')).toEqual({ c4mp: 'reveal', id: 'x' });
    expect(settingMessage('theme', 'dark')).toEqual({ c4mp: 'setting', key: 'theme', value: 'dark' });
  });
  it('system is refused at run time', () => {
    expect(() => settingMessage('theme', 'system' as unknown as 'dark')).toThrow();
  });
});
