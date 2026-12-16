// Phase 17 E10 S1: `C4MP: Check` shows why c4mp failed (first stderr line), not a JSON parse error. `vscode` is mocked.
const mockHandlers = new Map<string, () => Promise<void>>();
const mockShowError = jest.fn();
const mockShowInfo = jest.fn();

jest.mock(
  'vscode',
  () => ({
    commands: { registerCommand: (id: string, fn: () => Promise<void>) => (mockHandlers.set(id, fn), { dispose() {} }) },
    window: { showErrorMessage: (...a: unknown[]) => mockShowError(...a), showInformationMessage: (...a: unknown[]) => mockShowInfo(...a) },
    workspace: { workspaceFolders: [] },
  }),
  { virtual: true },
);
jest.mock('../editors/vscode/src/output', () => ({ log: jest.fn(), showLog: jest.fn() }));
const mockRun = jest.fn();
jest.mock('../editors/vscode/src/runC4mp', () => ({ ...jest.requireActual('../editors/vscode/src/runC4mp'), runC4mp: (...a: unknown[]) => mockRun(...a) }));

import { registerCommands } from '../editors/vscode/src/commands';
import type { CommandDeps } from '../editors/vscode/src/commands';
import { log } from '../editors/vscode/src/output';

const deps = {
  state: {
    get: () => ({
      binary: 'ok',
      version: '0.9.1',
      project: { repo: '/repo', message: '', candidates: [] },
      settings: { problemsLevel: 'warning', extraArgs: ['--lang', 'typescript'] },
    }),
  },
  refresh: async () => undefined,
  getCommand: () => ({ command: 'c4mp', args: [] }),
  extensionVersion: '0.1.0',
} as unknown as CommandDeps;

beforeAll(() => registerCommands({ subscriptions: [], globalState: { get: () => [], update: async () => undefined } } as never, deps));
beforeEach(() => {
  mockRun.mockReset();
  mockShowError.mockReset().mockResolvedValue(undefined);
  mockShowInfo.mockReset();
});

const check = (): Promise<void> => mockHandlers.get('c4mp.check')!();

describe('c4mp.check command', () => {
  it('a failing c4mp with empty stdout shows the first stderr line', async () => {
    mockRun.mockResolvedValue({ code: 2, stdout: '', stderr: '\nerror: unknown option --lang\nmore\n' });
    await check();
    expect(mockShowError).toHaveBeenCalledWith('error: unknown option --lang', 'Show log');
    expect(mockShowInfo).not.toHaveBeenCalled();
  });
  it('stdout that is not JSON shows the first stderr line too', async () => {
    mockRun.mockResolvedValue({ code: 1, stdout: 'oops', stderr: 'no .c4mp here' });
    await check();
    expect(mockShowError).toHaveBeenCalledWith('no .c4mp here', 'Show log');
  });
  it('b1285: a reason on stdout is in the log too, where Show log leads', async () => {
    mockRun.mockResolvedValue({ code: 1, stdout: 'no plan here\n', stderr: '' });
    await check();
    expect(mockShowError).toHaveBeenCalledWith('no plan here', 'Show log');
    expect(log).toHaveBeenLastCalledWith('no plan here');
  });
  it('JSON findings are counted, and extraArgs are passed to runC4mp', async () => {
    mockRun.mockResolvedValue({ code: 1, stdout: JSON.stringify([{ severity: 'critical' }, { severity: 'warning' }]), stderr: '' });
    await check();
    expect(mockShowInfo).toHaveBeenCalledWith('2 findings at warning and up (1 critical, 1 warning)');
    expect(mockRun.mock.calls[0][2].extraArgs).toEqual(['--lang', 'typescript']);
  });
});
