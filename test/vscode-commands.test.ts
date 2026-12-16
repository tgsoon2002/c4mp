// b1279 bugs 9 and 10: the command bodies of commands.ts with a mocked `vscode`, and the start gate.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mockCommands = new Map<string, (...a: unknown[]) => unknown>();
const mockSaid: string[] = [];
const mockUpdate = jest.fn();
const mockWorkspace: { workspaceFolders?: { uri: { fsPath: string } }[]; workspaceFile?: unknown } = {};
let mockPick: string | undefined;

jest.mock(
  'vscode',
  () => ({
    window: {
      showErrorMessage: async (m: string) => void mockSaid.push('error: ' + m),
      showInformationMessage: async (m: string, ...rest: unknown[]) => (mockSaid.push(m), rest.includes('Create') ? 'Create' : undefined),
      showQuickPick: async () => (mockSaid.push('pick list'), mockPick === undefined ? undefined : { label: mockPick }),
      createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined }),
    },
    workspace: {
      get workspaceFolders() { return mockWorkspace.workspaceFolders; },
      get workspaceFile() { return mockWorkspace.workspaceFile; },
      getConfiguration: () => ({ update: mockUpdate }),
    },
    commands: { registerCommand: (id: string, f: (...a: unknown[]) => unknown) => (mockCommands.set(id, f), { dispose: () => undefined }) },
    ConfigurationTarget: { Workspace: 2 },
  }),
  { virtual: true },
);

import { registerCommands } from '../editors/vscode/src/commands';
import type { CommandDeps } from '../editors/vscode/src/commands';
import { startGate } from '../editors/vscode/src/startGate';

const context = { subscriptions: [], globalState: { get: (_k: string, d: unknown) => d, update: async () => undefined } } as never;
let project: unknown;
function register(over: Partial<CommandDeps> = {}): void {
  mockCommands.clear();
  const state = { get: () => ({ binary: 'ok', version: '0.12.0', project, settings: {} }) } as never;
  registerCommands(context, { state, refresh: async () => undefined, getCommand: () => ({ command: process.execPath, args: ['-e', '0', '--'] }) as never, extensionVersion: '1', ...over });
}
const none = { repo: null, reason: 'none', candidates: [], message: 'No .c4mp folder found.' };
let dir = '';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-cmd-'));
  fs.mkdirSync(path.join(dir, '.c4mp'));
  mockSaid.length = 0;
  mockUpdate.mockReset();
  delete mockWorkspace.workspaceFolders;
  delete mockWorkspace.workspaceFile;
  mockPick = dir;
  project = none;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('a window with no folder (bug 9)', () => {
  it('Set Project Folder says in one line that a folder must be open first, asks nothing and writes nothing', async () => {
    register();
    await mockCommands.get('c4mp.setProjectFolder')!();
    expect(mockSaid).toEqual(['error: Open a folder first (File > Open Folder...): the project folder is saved in its settings.']);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
  it('Init Plan Here: the same line, also when a plan was found above the active file', async () => {
    project = { repo: dir, dataDir: path.join(dir, '.c4mp'), legacy: false, source: 'above' };
    register();
    await mockCommands.get('c4mp.init')!();
    expect(mockSaid).toEqual(['error: Open a folder first (File > Open Folder...): the project folder is saved in its settings.']);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
  it('with a folder, or a saved workspace file, the setting is written as before', async () => {
    for (const open of [{ workspaceFolders: [{ uri: { fsPath: '/w' } }] }, { workspaceFile: {} }]) {
      delete mockWorkspace.workspaceFolders;
      Object.assign(mockWorkspace, open);
      mockUpdate.mockClear();
      register();
      await mockCommands.get('c4mp.setProjectFolder')!();
      expect(mockUpdate).toHaveBeenCalledWith('projectFolder', dir, 2);
    }
  });
});

describe('a command right after the start (bug 10)', () => {
  it('waits for the first refresh, then sees the project it found; the arguments arrive', async () => {
    let end: () => void = () => undefined;
    const got: unknown[] = [];
    register({ ready: () => new Promise<void>((r) => (end = r)), extraHandlers: { 'c4mp.openItem': (a) => void got.push(a, project) } });
    const done = mockCommands.get('c4mp.openItem')!('b1');
    await new Promise((r) => setImmediate(r));
    expect(got).toEqual([]);
    project = { repo: dir };
    end();
    await done;
    expect(got).toEqual(['b1', { repo: dir }]);
  });
});

describe('startGate', () => {
  it('opens when the first refresh ends', async () => {
    const log: string[] = [];
    await startGate(Promise.resolve(), 60000, (l) => log.push(l));
    expect(log).toEqual([]);
  });
  it('a failed refresh opens it too and is logged', async () => {
    const log: string[] = [];
    await startGate(Promise.reject(new Error('boom')), 60000, (l) => log.push(l));
    expect(log).toEqual(['the first refresh failed: boom']);
  });
  it('a refresh that never ends opens it after the limit', async () => {
    const log: string[] = [];
    await startGate(new Promise(() => undefined), 20, (l) => log.push(l));
    expect(log).toEqual(['the first refresh did not end in 0.02 s; commands go on']);
  });
});
