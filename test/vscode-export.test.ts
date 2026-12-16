// Phase 17 E12c: Export Map... pure parts and the flow (editor calls injected).
import { exportChoices, exportArgv, defaultSavePath, saveFilters, exportMap } from '../editors/vscode/src/exportMap';
import type { ExportDeps } from '../editors/vscode/src/exportMap';

describe('exportChoices', () => {
  it('names and extensions', () => {
    expect(exportChoices().map((c) => [c.what, c.extension, c.defaultName])).toEqual([
      ['map', 'html', 'c4mp-map.html'],
      ['plan', 'zip', 'c4mp-plan.zip'],
      ['board', 'json', 'c4mp-board.json'],
    ]);
  });
  it('filters and default path', () => {
    const c = exportChoices()[1];
    expect(saveFilters(c)).toEqual({ 'Plan files (.c4) as zip': ['zip'] });
    expect(defaultSavePath('/my repo', c)).toBe('/my repo/c4mp-plan.zip');
  });
});

describe('exportArgv', () => {
  it.each(['map', 'plan', 'board'] as const)('builds an array for %s with spaces and #', (what) => {
    expect(exportArgv(what, '/tmp/a b/#x/out file.bin', '/r p#')).toEqual(['export', what, '--out', '/tmp/a b/#x/out file.bin', '--repo', '/r p#', '--yes']);
  });
});

describe('exportMap flow', () => {
  const mk = (over: Partial<ExportDeps> = {}) => {
    const calls: string[] = [];
    const deps: ExportDeps = {
      repo: '/repo',
      pickChoice: async (c) => c[0],
      pickFile: async () => '/out/m.html',
      run: async (a, p) => (calls.push(JSON.stringify([a, p])), { code: 0, stderr: '' }),
      showError: async (m) => void calls.push('err:' + m),
      showDone: async (f) => void calls.push('done:' + f),
      ...over,
    };
    return { deps, calls };
  };
  it('runs and reports done; progress only for map', async () => {
    const { deps, calls } = mk();
    await exportMap(deps);
    expect(calls).toEqual([JSON.stringify([['export', 'map', '--out', '/out/m.html', '--repo', '/repo', '--yes'], true]), 'done:/out/m.html']);
  });
  it('cancel does nothing', async () => {
    const { deps, calls } = mk({ pickFile: async () => undefined });
    await exportMap(deps);
    expect(calls).toEqual([]);
  });
  it('failure shows first stderr line', async () => {
    const { deps, calls } = mk({ run: async () => ({ code: 1, stderr: '\nno board\nmore' }) });
    await exportMap(deps);
    expect(calls).toEqual(['err:no board']);
  });
  it('no repo is an error', async () => {
    const { deps, calls } = mk({ repo: null });
    await exportMap(deps);
    expect(calls[0]).toMatch(/^err:/);
  });
});
