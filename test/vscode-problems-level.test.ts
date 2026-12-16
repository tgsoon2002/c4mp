// Phase 17 E11 S2: level matrix, status bar text, Check Project message (no VS Code).
import { levelRank, visible } from '../editors/vscode/src/problemsLevel';
import type { Level, Sev } from '../editors/vscode/src/problemsLevel';
import { checkMessage, statusBarText } from '../editors/vscode/src/statusBarText';

describe('visible', () => {
  const levels: Level[] = ['critical', 'warning', 'info'];
  const sevs: Sev[] = [1, 2, 3];
  const expected: Record<Level, boolean[]> = {
    critical: [true, false, false],
    warning: [true, true, false],
    info: [true, true, true],
  };
  for (const l of levels) {
    it(`level ${l}`, () => {
      expect(sevs.map((s) => visible(s, l))).toEqual(expected[l]);
      expect(levelRank(l)).toBe(levels.indexOf(l) + 1);
    });
  }
});

describe('statusBarText', () => {
  const base = { binary: 'ok' as const, project: true, serve: { running: true, port: 4815 }, counts: { critical: 1, warning: 2 } };
  it('serve running with 3 problems', () => {
    expect(statusBarText(base)).toEqual({
      text: '$(check) C4MP serve :4815 | $(warning) 3',
      tooltip: 'C4MP: serve running on port 4815 | 3 problems at warning and up. Click to open Plan checks.',
      command: 'c4mp.showChecks',
    });
  });
  it('serve off, one problem (singular)', () => {
    expect(statusBarText({ ...base, serve: { running: false, port: null }, counts: { critical: 0, warning: 1 } })).toEqual({
      text: '$(circle-outline) C4MP serve off | $(warning) 1',
      tooltip: 'C4MP: serve off | 1 problem at warning and up. Click to open Plan checks.',
      command: 'c4mp.showChecks',
    });
  });
  it('zero problems is plural', () => {
    expect(statusBarText({ ...base, counts: { critical: 0, warning: 0 } }).tooltip).toContain('0 problems');
  });
  it('no project', () => {
    expect(statusBarText({ ...base, project: false })).toMatchObject({ text: '$(warning) C4MP: no plan', command: 'c4mp.setProjectFolder' });
  });
  it('b1286: the engine is off: a click starts it; a running serve is named', () => {
    const off = { ...base, binary: 'off' as const, project: false };
    expect(statusBarText({ ...off, serve: { running: false, port: null } })).toEqual({ text: '$(circle-slash) C4MP: off', tooltip: 'C4MP is off in this window. Click to start it.', command: 'c4mp.start' });
    expect(statusBarText(off).tooltip).toBe('C4MP is off in this window. The live serve still runs on port 4815. Click to start it.');
  });
  it('missing and too-old binary open the choose-file dialog, whatever the project', () => {
    expect(statusBarText({ ...base, binary: 'missing', project: false })).toMatchObject({ text: '$(error) C4MP: c4mp not found', command: 'c4mp.chooseBinary' });
    expect(statusBarText({ ...base, binary: 'too-old' })).toMatchObject({ text: '$(error) C4MP: c4mp too old', command: 'c4mp.chooseBinary' });
  });
});

describe('checkMessage', () => {
  const c = { total: 39, critical: 0, warning: 3, info: 36, ms: 1900 };
  it('counts what the level shows', () => {
    expect(checkMessage('warning', c)).toBe('3 findings at warning and up (0 critical, 3 warning, 36 info total) in 1.9 s');
    expect(checkMessage('critical', c)).toBe('0 findings at critical and up (0 critical, 3 warning, 36 info total) in 1.9 s');
    expect(checkMessage('info', c)).toBe('39 findings at info and up (0 critical, 3 warning, 36 info total) in 1.9 s');
    expect(checkMessage('warning', { ...c, warning: 1, info: 0 })).toContain('1 finding at');
  });
});
