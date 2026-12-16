// Phase 17 E12c: Report a Problem... pure parts and the flow.
import { issuesUrl, newIssueUrl, reportBody, bugReportArgv, reportProblem, NO_BUG_REPORT_MESSAGE } from '../editors/vscode/src/reportProblem';
import type { ReportDeps, ReportInfo } from '../editors/vscode/src/reportProblem';

const info: ReportInfo = { extensionVersion: '0.12.0', c4mpVersion: '0.9.1', os: 'darwin arm64' };

describe('issue url', () => {
  it('base constant', () => expect(issuesUrl()).toBe('https://github.com/tgsoon2002/c4mp/issues'));
  it('carries versions and OS in the body', () => {
    const u = new URL(newIssueUrl(info));
    expect(u.origin + u.pathname).toBe('https://github.com/tgsoon2002/c4mp/issues/new');
    const body = u.searchParams.get('body') ?? '';
    expect(body).toContain('c4mp: 0.9.1');
    expect(body).toContain('extension: 0.12.0');
    expect(body).toContain('os: darwin arm64');
  });
  it('missing c4mp is named', () => expect(reportBody({ ...info, c4mpVersion: null })).toContain('c4mp: not found'));
});

describe('bugReportArgv', () => {
  it('array with spaces', () => expect(bugReportArgv('/a b', 'it #1 broke')).toEqual(['bug-report', '--repo', '/a b', '--text', 'it #1 broke']));
});

describe('reportProblem flow', () => {
  const mk = (code: number, over: Partial<ReportDeps> = {}) => {
    const calls: string[] = [];
    const deps: ReportDeps = {
      repo: '/repo',
      info,
      run: async (a) => (calls.push('run:' + a.join(' ')), a[0] === 'help' ? { code, stdout: '', stderr: '' } : a[1] === '--help' ? { code: 0, stdout: 'Usage: c4mp [options] [command]', stderr: '' } : { code: 0, stdout: '/r/report.md\nx', stderr: '' }),
      askText: async () => 'boom',
      offerIssues: async (m, u) => void calls.push('offer:' + m + '|' + u.slice(0, 45)),
      showError: async (m) => void calls.push('err:' + m),
      showSaved: async (p) => void calls.push('saved:' + p),
      ...over,
    };
    return { deps, calls };
  };
  it('no bug-report command: offers the issues page', async () => {
    const { deps, calls } = mk(1);
    await reportProblem(deps);
    expect(calls).toEqual(['run:help bug-report', 'offer:' + NO_BUG_REPORT_MESSAGE + '|https://github.com/tgsoon2002/c4mp/issues/new']);
  });
  it('with bug-report: asks, runs, shows path', async () => {
    const { deps, calls } = mk(0);
    await reportProblem(deps);
    expect(calls).toEqual(['run:help bug-report', 'run:bug-report --repo /repo --text boom', 'saved:/r/report.md']);
  });
  it('cancelled input does nothing more', async () => {
    const { deps, calls } = mk(0, { askText: async () => undefined });
    await reportProblem(deps);
    expect(calls).toEqual(['run:help bug-report']);
  });
  it('spawn failure on --help falls back to the issues page', async () => {
    const { deps, calls } = mk(0, { run: async () => Promise.reject(new Error('ENOENT')) });
    await reportProblem(deps);
    expect(calls[0]).toMatch(/^offer:/);
  });
});
