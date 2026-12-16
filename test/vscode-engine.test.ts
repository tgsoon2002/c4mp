// b1286: the setting c4mp.autoStart. The engine rules alone, then the whole extension (activate) with a mocked `vscode`:
// every c4mp run is recorded, so "off" is proved as "no run at all".
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const mockNone = { dispose: () => undefined };
const mockRuns: string[] = [];
const mockSaved: unknown[][] = [];
const mockSettings: Record<string, unknown> = {};
const mockInspect: { workspaceValue?: boolean } = {};
const mockCommands = new Map<string, (...a: unknown[]) => unknown>();
const mockProviders = new Map<string, Any>();
const mockConfigListeners: Array<(e: unknown) => void> = [];
const mockLens: { provider?: Any } = {};
const mockStatus = { text: '', tooltip: '', command: '', show: () => undefined, dispose: () => undefined };
const mockState = { folder: '', asked: 0, lsp: 0, lspStopped: 0, hold: null as Promise<void> | null };

jest.mock(
  'vscode',
  () => {
    const event = () => mockNone;
    const watcher = () => ({ ...mockNone, onDidChange: event, onDidCreate: event, onDidDelete: event });
    return {
      window: {
        showErrorMessage: async () => undefined,
        showWarningMessage: async () => undefined,
        showInformationMessage: async () => undefined,
        createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined, dispose: () => undefined }),
        createStatusBarItem: () => mockStatus,
        createQuickPick: () => {
          mockState.asked++;
          let hide: () => void = () => undefined;
          return { onDidChangeValue: event, onDidAccept: event, onDidHide: (f: () => void) => (hide = f), show: () => hide(), dispose: () => undefined };
        },
        registerWebviewViewProvider: (id: string, p: unknown) => (mockProviders.set(id, p), mockNone),
        onDidChangeActiveTextEditor: event,
        onDidChangeActiveColorTheme: event,
      },
      workspace: {
        get workspaceFolders() { return [{ uri: { fsPath: mockState.folder } }]; },
        getConfiguration: () => ({
          get: (k: string, d: unknown) => mockSettings[k] ?? d,
          inspect: () => mockInspect,
          update: async (...a: unknown[]) => void mockSaved.push(a),
        }),
        createFileSystemWatcher: watcher,
        onDidSaveTextDocument: event,
        onDidChangeConfiguration: (f: (e: unknown) => void) => (mockConfigListeners.push(f), mockNone),
        registerTextDocumentContentProvider: event,
      },
      commands: {
        executeCommand: async (id: string, ...a: unknown[]) => mockCommands.get(id)?.(...a),
        registerCommand: (id: string, f: (...a: unknown[]) => unknown) => (mockCommands.set(id, f), mockNone),
      },
      languages: {
        createDiagnosticCollection: () => ({ clear: () => undefined, set: () => undefined, dispose: () => undefined }),
        registerCodeLensProvider: (_s: unknown, p: unknown) => ((mockLens.provider = p), mockNone),
      },
      extensions: { getExtension: () => ({ packageJSON: { version: '0.12.0' } }) },
      env: {},
      EventEmitter: class {
        private fns: Array<(v: unknown) => void> = [];
        event = (f: (v: unknown) => void) => (this.fns.push(f), mockNone);
        fire(v: unknown): void { this.fns.forEach((f) => f(v)); }
        dispose(): void {}
      },
      StatusBarAlignment: { Left: 1 },
      DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2 },
      ConfigurationTarget: { Global: 1, Workspace: 2 },
    };
  },
  { virtual: true },
);
jest.mock('../editors/vscode/src/runC4mp', () => ({
  ...jest.requireActual('../editors/vscode/src/runC4mp'),
  runC4mp: async (_cmd: unknown, args: string[]) => {
    mockRuns.push(args[0]);
    if (args[0] === '--version') {
      if (mockState.hold) await mockState.hold;
      return { code: 0, stdout: 'c4mp 99.0.0\n', stderr: '' };
    }
    if (args[0] === 'board') return { code: 0, stdout: '{"boards":[]}', stderr: '' };
    if (args[0] === 'config') return { code: 0, stdout: '{"me":null,"source":"none"}', stderr: '' };
    return { code: 1, stdout: '', stderr: 'error: not in this test' };
  },
}));
jest.mock('../editors/vscode/src/lspSession', () => ({
  startLspSession: () => {
    mockState.lsp++;
    return { stop: async () => void mockState.lspStopped++, didSave: () => undefined, check: async () => (mockRuns.push('check'), { total: 0, critical: 0, warning: 0, info: 0, ms: 1 }) };
  },
}));

import { createEngine } from '../editors/vscode/src/engine';

const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

describe('createEngine', () => {
  function setup(): { e: ReturnType<typeof createEngine>; seen: boolean[]; end: Array<() => void> } {
    const seen: boolean[] = []; // what running() says at each refresh
    const end: Array<() => void> = [];
    const e: ReturnType<typeof createEngine> = createEngine({ refresh: () => (seen.push(e.running()), new Promise<void>((r) => end.push(r))), maxMs: 60000, log: () => undefined });
    return { e, seen, end };
  }
  it('on: runs from the first moment; a command waits for that first refresh and starts no second one', async () => {
    const { e, seen, end } = setup();
    void e.settingsChanged(true);
    let go = false;
    const command = e.start().then(() => (go = true));
    await settle();
    expect([seen, go]).toEqual([[true], false]);
    end[0]();
    await command;
    expect(seen).toEqual([true]);
  });
  it('off: refreshes without running; a command starts it and goes on when that refresh ends, not at the time limit', async () => {
    const { e, seen, end } = setup();
    void e.settingsChanged(false);
    end[0]();
    expect(seen).toEqual([false]);
    const command = e.start();
    expect(seen).toEqual([false, true]);
    end[1]();
    await command;
    expect(e.running()).toBe(true);
  });
  it('started by hand: another setting changes, it stays on; the setting itself goes on and off: it follows', () => {
    const { e, seen, end } = setup();
    void e.settingsChanged(false);
    void e.start();
    void e.settingsChanged(false);
    expect(seen).toEqual([false, true, true]);
    void e.settingsChanged(true);
    void e.settingsChanged(false);
    expect(seen).toEqual([false, true, true, true, false]);
    void e.settingsChanged(true);
    expect(e.running()).toBe(true);
    end.forEach((f) => f()); // ends the time limits too
  });
});

describe('the extension', () => {
  let views: Record<string, { html(): string; send(m: unknown): void }>;
  const change = async (key: string, value: unknown): Promise<void> => {
    mockSettings[key] = value;
    mockConfigListeners.forEach((f) => f({ affectsConfiguration: () => true }));
    await settle();
  };
  /** A window opens on a folder with a plan; VS Code restores the side bar with every section open. */
  async function open(autoStart?: boolean): Promise<void> {
    if (autoStart !== undefined) mockSettings.autoStart = autoStart;
    const { activate } = require('../editors/vscode/src/extension');
    activate({ subscriptions: [], extensionUri: {}, globalStorageUri: { fsPath: mockState.folder }, globalState: { get: (_k: string, d: unknown) => d, update: async () => undefined } });
    views = {};
    for (const [id, p] of mockProviders) {
      let receive: (m: unknown) => void = () => undefined;
      const view = { webview: { options: {}, html: '', onDidReceiveMessage: (f: typeof receive) => ((receive = f), mockNone) }, onDidDispose: () => mockNone };
      p.resolveWebviewView(view);
      views[id] = { html: () => view.webview.html.replace(/<(style|script)[\s\S]*?<\/\1>/g, ''), send: (m) => receive(m) };
    }
    await settle();
  }

  beforeEach(() => {
    for (const k of Object.keys(mockSettings)) delete mockSettings[k];
    delete mockInspect.workspaceValue;
    mockRuns.length = mockSaved.length = mockConfigListeners.length = 0;
    mockCommands.clear();
    mockProviders.clear();
    mockState.folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-engine-'));
    Object.assign(mockState, { asked: 0, lsp: 0, lspStopped: 0, hold: null });
    fs.mkdirSync(path.join(mockState.folder, '.c4mp'));
    fs.writeFileSync(path.join(mockState.folder, 'cli.js'), '');
    mockSettings.path = path.join(mockState.folder, 'cli.js');
  });
  afterEach(() => fs.rmSync(mockState.folder, { recursive: true, force: true }));

  it('on (the default): it starts by itself', async () => {
    await open();
    expect(mockRuns).toEqual(expect.arrayContaining(['--version', 'board', 'config', 'plan']));
    expect([mockState.lsp, mockState.asked]).toEqual([1, 1]);
    expect(mockStatus.text).toContain('C4MP serve off');
    expect(views['c4mp.settings'].html()).toMatch(/<input type="checkbox"[^>]* checked> Start by itself/);
  });

  it('off: no c4mp run at all, no question, no code lines; every section shows one line and Start', async () => {
    await open(false);
    expect(await mockLens.provider.provideCodeLenses({ uri: { scheme: 'file', fsPath: path.join(mockState.folder, 'a.ts') } })).toEqual([]);
    await change('problems.level', 'info'); // another setting starts nothing
    expect([mockRuns, mockState.lsp, mockState.asked]).toEqual([[], 0, 0]);
    expect([mockStatus.text, mockStatus.command]).toEqual(['$(circle-slash) C4MP: off', 'c4mp.start']);
    for (const id of Object.keys(views)) {
      expect([id, views[id].html()]).toEqual([id, expect.stringContaining('C4MP is off in this window.')]);
      expect(views[id].html()).toContain('&quot;c4mp.start&quot;');
    }
    expect(views['c4mp.settings'].html()).toMatch(/<input type="checkbox"[^>]*"> Start by itself/);
    expect(Object.keys(views)).toHaveLength(6);
  });

  it('the Start button starts this window and does not change the setting', async () => {
    await open(false);
    views['c4mp.board'].send({ c4mp: 'command', id: 'c4mp.start' });
    await settle();
    expect(mockRuns).toEqual(expect.arrayContaining(['--version', 'board']));
    expect([mockState.lsp, mockState.asked, mockSaved]).toEqual([1, 1, []]);
    expect(views['c4mp.board'].html()).not.toContain('C4MP is off');
    await change('problems.level', 'info');
    expect([mockStatus.text, mockState.lspStopped]).toEqual([expect.stringContaining('C4MP serve off'), 0]);
  });

  it('a command while off starts it first, then does its work', async () => {
    await open(false);
    await mockCommands.get('c4mp.check')!();
    expect(mockRuns[0]).toBe('--version');
    expect(mockRuns).toContain('check');
  });

  it('switching off stops the language server at once and shows off; on starts it again at once', async () => {
    await open(true);
    await change('autoStart', false);
    expect([mockState.lspStopped, mockStatus.text]).toEqual([1, '$(circle-slash) C4MP: off']);
    expect(views['c4mp.you'].html()).toContain('C4MP is off');
    mockRuns.length = 0;
    await change('problems.level', 'info');
    expect(mockRuns).toEqual([]);
    await change('autoStart', true);
    expect([mockState.lsp, mockRuns[0]]).toEqual([2, '--version']);
    expect(mockStatus.text).toContain('C4MP serve off');
  });

  it('switched off while c4mp --version still answers: it stays off', async () => {
    let answer: () => void = () => undefined;
    mockState.hold = new Promise((r) => (answer = r));
    await open(true);
    await change('autoStart', false);
    answer();
    await settle();
    expect([mockRuns, mockState.lsp, mockStatus.text]).toEqual([['--version'], 0, '$(circle-slash) C4MP: off']);
  });

  it('c4mp.lsp.enabled keeps its meaning: started, without the language server', async () => {
    mockSettings['lsp.enabled'] = false;
    await open(true);
    expect([mockState.lsp, mockRuns.includes('board')]).toEqual([0, true]);
  });

  it('the checkbox saves for the user, or in the workspace when the value is set there', async () => {
    await open(true);
    views['c4mp.settings'].send({ c4mp: 'autoStart', on: false });
    await settle();
    mockInspect.workspaceValue = true;
    views['c4mp.settings'].send({ c4mp: 'autoStart', on: false });
    views['c4mp.settings'].send({ c4mp: 'autoStart', on: 'no' });
    await settle();
    expect(mockSaved).toEqual([['autoStart', false, 1], ['autoStart', false, 2]]);
  });
});
