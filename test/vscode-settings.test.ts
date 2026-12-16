import { readSettings } from '../editors/vscode/src/settings';

const from = (m: Record<string, unknown>) => (key: string) => m[key];

describe('readSettings', () => {
  it('has the documented defaults', () => {
    const s = readSettings(from({}));
    expect(s.serveStopOnClose).toBe(true);
    expect(s.serveAutoStart).toBe(false);
    expect(s.servePort).toBe(0);
    expect(s.problemsLevel).toBe('warning');
    expect(s.extraArgs).toEqual([]);
    expect(s.lspEnabled).toBe(true);
    expect(s.codeLensEnabled).toBe(true);
    expect(s.mapOpenBeside).toBe(true);
  });
  it('a non-boolean serve.autoStart is false', () => {
    expect(readSettings(from({ 'serve.autoStart': 'yes' })).serveAutoStart).toBe(false);
  });
  it('port 70000 -> 0 and logs a line', () => {
    const lines: string[] = [];
    expect(readSettings(from({ 'serve.port': 70000 }), (l) => lines.push(l)).servePort).toBe(0);
    expect(lines).toHaveLength(1);
  });
  it('level loud -> warning', () => {
    expect(readSettings(from({ 'problems.level': 'loud' })).problemsLevel).toBe('warning');
    expect(readSettings(from({ 'problems.level': 'info' })).problemsLevel).toBe('info');
  });
  it('extraArgs not an array -> []', () => {
    expect(readSettings(from({ extraArgs: '--lang' })).extraArgs).toEqual([]);
  });
  it('never throws', () => {
    expect(() =>
      readSettings(() => {
        throw new Error('boom');
      }),
    ).not.toThrow();
  });
});
