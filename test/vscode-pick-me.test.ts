// b1222: the "Who are you?" pick list accepts a typed name no row matches. `vscode` is mocked (a fake QuickPick).
type Item = { label: string };
type Fake = {
  title?: string;
  ignoreFocusOut?: boolean;
  placeholder?: string;
  items: Item[];
  selectedItems: Item[];
  value: string;
  changeValue: (v: string) => void;
  accept: () => void;
  hide: () => void;
  shown: boolean;
  disposed: boolean;
  onDidChangeValue: (f: (v: string) => void) => void;
  onDidAccept: (f: () => void) => void;
  onDidHide: (f: () => void) => void;
  show: () => void;
  dispose: () => void;
};
let mockQp: Fake;
const mockShowInput = jest.fn();

function mockMakeQp(): Fake {
  let onValue: (v: string) => void = () => undefined;
  let onAccept: () => void = () => undefined;
  let onHide: () => void = () => undefined;
  const qp: Fake = {
    items: [],
    selectedItems: [],
    value: '',
    shown: false,
    disposed: false,
    changeValue: (v) => ((qp.value = v), onValue(v)),
    accept: () => onAccept(),
    hide: () => onHide(),
    onDidChangeValue: (f) => void (onValue = f),
    onDidAccept: (f) => void (onAccept = f),
    onDidHide: (f) => void (onHide = f),
    show: () => void (qp.shown = true),
    dispose: () => void (qp.disposed = true),
  };
  return qp;
}

jest.mock(
  'vscode',
  () => ({
    window: {
      createQuickPick: () => (mockQp = mockMakeQp()),
      showInputBox: (...a: unknown[]) => mockShowInput(...a),
      showErrorMessage: jest.fn(),
    },
  }),
  { virtual: true },
);

import { pickMe } from '../editors/vscode/src/side/pickMe';
import type { RunFn } from '../editors/vscode/src/me';

const calls: string[][] = [];
const run: RunFn = async (args) => {
  calls.push(args);
  if (args[1] === 'get') return { code: 0, stdout: JSON.stringify({ me: 'Kien', source: 'file' }), stderr: '' };
  return { code: 0, stdout: '', stderr: '' };
};
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

beforeEach(() => {
  calls.length = 0;
  mockShowInput.mockReset();
});

describe('pickMe (b1222)', () => {
  it('b1279 bug 8: the list and the input box stay open when the focus moves; Esc in the box saves nothing', async () => {
    mockShowInput.mockResolvedValue(undefined);
    const done = pickMe(run, ['K'], { me: null, source: 'none' });
    await flush();
    expect(mockQp.ignoreFocusOut).toBe(true);
    mockQp.selectedItems = [{ label: 'Type a name...' }];
    mockQp.accept();
    expect(await done).toBeNull();
    expect(mockShowInput.mock.calls[0][0]).toMatchObject({ ignoreFocusOut: true });
    expect(calls).toEqual([]);
  });
  it('typing a new name puts `Use "<name>"` first; Enter with no row selected saves the typed name', async () => {
    const done = pickMe(run, ['K', 'Jay'], { me: null, source: 'none' });
    await flush();
    expect(mockQp.shown).toBe(true);
    expect(mockQp.title).toBe('Who are you?');
    expect(mockQp.placeholder).toBe('Type your name or pick one');
    mockQp.changeValue(' Kien ');
    expect(mockQp.items.map((i) => i.label)).toEqual(['Use "Kien"', 'Jay', 'K', 'Type a name...']);
    mockQp.accept();
    expect(await done).toEqual({ me: 'Kien', source: 'file' });
    expect(calls).toContainEqual(['config', 'set', 'me', 'Kien']);
    expect(mockQp.disposed).toBe(true);
    expect(mockShowInput).not.toHaveBeenCalled();
  });
  it('a value inside an owner name keeps the owner before the typed row', async () => {
    const done = pickMe(run, ['Kien', 'Jay'], { me: null, source: 'none' });
    await flush();
    mockQp.changeValue('Ki');
    expect(mockQp.items.map((i) => i.label)).toEqual(['Jay', 'Kien', 'Use "Ki"', 'Type a name...']);
    mockQp.changeValue('Zed');
    expect(mockQp.items[0].label).toBe('Use "Zed"');
    mockQp.hide();
    expect(await done).toBeNull();
  });
  it('the selected typed row saves the name inside it; an owner row saves the owner', async () => {
    let done = pickMe(run, ['K'], { me: 'Old', source: 'git' });
    await flush();
    expect(mockQp.placeholder).toBe('Now: Old. Type your name or pick one');
    mockQp.changeValue('Kien Nguyen');
    mockQp.selectedItems = [mockQp.items[0]];
    mockQp.accept();
    await done;
    expect(calls).toContainEqual(['config', 'set', 'me', 'Kien Nguyen']);
    calls.length = 0;
    done = pickMe(run, ['K'], { me: null, source: 'none' });
    await flush();
    mockQp.selectedItems = [{ label: 'K' }];
    mockQp.accept();
    await done;
    expect(calls).toContainEqual(['config', 'set', 'me', 'K']);
  });
  it('Enter on an empty value with no row keeps the list open; hiding cancels and saves nothing', async () => {
    const done = pickMe(run, ['K'], { me: null, source: 'none' });
    await flush();
    mockQp.accept();
    mockQp.hide();
    expect(await done).toBeNull();
    expect(calls).toEqual([]);
    expect(mockQp.disposed).toBe(true);
  });
  it('the "Type a name..." row still opens the input box', async () => {
    mockShowInput.mockResolvedValue(' Typed ');
    const done = pickMe(run, ['K'], { me: null, source: 'none' });
    await flush();
    mockQp.selectedItems = [{ label: 'Type a name...' }];
    mockQp.accept();
    await done;
    expect(mockShowInput).toHaveBeenCalled();
    expect(calls).toContainEqual(['config', 'set', 'me', 'Typed']);
  });
});
