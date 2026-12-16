// The side views and the serve adapter with a mocked `vscode`: what a click in a section does (b1285).
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const mockSaid: string[] = [];
const mockUpdate = jest.fn();
const mockProviders = new Map<string, Any>();
const mockWorkspace: { workspaceFolders?: { uri: { fsPath: string } }[]; workspaceFile?: unknown } = {};
const mockNone = { dispose: () => undefined };

jest.mock(
  'vscode',
  () => {
    const event = () => mockNone;
    const watcher = () => ({ ...mockNone, onDidChange: event, onDidCreate: event, onDidDelete: event });
    return {
      window: {
        showErrorMessage: async (m: string) => void mockSaid.push('error: ' + m),
        showInformationMessage: async (m: string) => void mockSaid.push(m),
        showInputBox: async () => (mockSaid.push('input box'), '4999'),
        createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined }),
        registerWebviewViewProvider: (id: string, p: unknown) => (mockProviders.set(id, p), mockNone),
        onDidChangeActiveTextEditor: event,
        onDidChangeActiveColorTheme: event,
      },
      workspace: {
        get workspaceFolders() { return mockWorkspace.workspaceFolders; },
        get workspaceFile() { return mockWorkspace.workspaceFile; },
        getConfiguration: () => ({ update: mockUpdate, get: (_k: string, d: unknown) => d }),
        createFileSystemWatcher: watcher,
        onDidSaveTextDocument: event,
        registerTextDocumentContentProvider: event,
      },
      commands: { executeCommand: async () => undefined, registerCommand: event },
      env: {},
      EventEmitter: class { event = event; fire(): void {} dispose(): void {} },
      ConfigurationTarget: { Workspace: 2 },
    };
  },
  { virtual: true },
);

import { createServeAdapter } from '../editors/vscode/src/serveAdapter';
import { registerSideViews } from '../editors/vscode/src/side/sideViews';
import { readSettings } from '../editors/vscode/src/settings';

const tick = () => new Promise<void>((r) => setImmediate(r));
const snapshot = { binary: 'missing', version: null, project: { repo: null, reason: 'none', candidates: [], message: 'No .c4mp folder found.' }, settings: readSettings(() => undefined) };
const state = { get: () => snapshot, onDidChange: () => mockNone } as Any;
const context = { subscriptions: [], globalState: { get: (_k: string, d: unknown) => d, update: async () => undefined } } as Any;

/** Opens one section and returns what a message of its page does. */
function section(id: string, over: Record<string, unknown> = {}): { send(m: unknown): Promise<void>; html(): string } {
  registerSideViews(context, { state, getCommand: () => null, extensionVersion: '1', ...over } as Any);
  let receive: (m: unknown) => void = () => undefined;
  const view = { webview: { options: {}, html: '', onDidReceiveMessage: (f: typeof receive) => ((receive = f), mockNone) }, onDidDispose: () => mockNone } as Any;
  mockProviders.get(id).resolveWebviewView(view);
  return { send: async (m) => { receive(m); await tick(); }, html: () => view.webview.html };
}

beforeEach(() => {
  mockSaid.length = 0;
  mockUpdate.mockReset();
  mockProviders.clear();
  delete mockWorkspace.workspaceFolders;
  delete mockWorkspace.workspaceFile;
});

describe('a window with no folder has no settings to write to (b1285)', () => {
  const LEVEL = 'error: Open a folder first (File > Open Folder...): the problems level is saved in its settings.';
  const PORT = 'error: Open a folder first (File > Open Folder...): the port is saved in its settings.';
  it('a Problems level button says so and writes nothing', async () => {
    await section('c4mp.settings').send({ c4mp: 'level', value: 'info' });
    expect(mockSaid).toEqual([LEVEL]);
    expect(mockUpdate).not.toHaveBeenCalled();
  });
  it('Change port: the palette command asks nothing, the side bar restarts nothing', async () => {
    const serve = createServeAdapter({ state, getCommand: () => null, log: () => undefined });
    const restart = jest.spyOn(serve.controller, 'restart');
    await serve.handlers['c4mp.changePort']();
    expect(mockSaid).toEqual([PORT]);
    await serve.applyPort(4999);
    expect(mockSaid).toEqual([PORT, PORT]);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
  });
  it('with a folder, or a saved workspace file, both are written as before', async () => {
    for (const open of [{ workspaceFolders: [{ uri: { fsPath: '/w' } }] }, { workspaceFile: {} }]) {
      delete mockWorkspace.workspaceFolders;
      Object.assign(mockWorkspace, open);
      mockUpdate.mockClear();
      await section('c4mp.settings').send({ c4mp: 'level', value: 'info' });
      await createServeAdapter({ state, getCommand: () => null, log: () => undefined }).handlers['c4mp.changePort']();
      expect(mockUpdate.mock.calls).toEqual([['problems.level', 'info', 2], ['serve.port', 4999, 2]]);
    }
    expect(mockSaid.filter((s) => s.startsWith('error'))).toEqual([]);
  });
});
