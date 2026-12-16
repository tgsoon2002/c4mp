import { buildViewModel } from '../src/view/model';
import { ViewNode, ViewModel } from '../src/types';
import { allNodes, fn, outline, planFrom, snapshotFor } from './helpers/viewModelBuild';

// P14-T6b: origins / emptyFiles / importedBy on shared + unassigned nodes, ViewFile.noFunctions.
const C4_FILE = 'c4/arch.c4';
const C4_TEXT = [
  'model {',
  "  app = system 'Claim App' {",
  "    web = container 'Web' {",
  "      auth = component 'Auth' {",
  '        link ../src/util.ts#formatDate',
  '      }',
  '    }',
  '  }',
  '}',
].join('\n');

function build(withEmpty: boolean): ViewModel {
  const plan = planFrom(C4_TEXT, C4_FILE);
  const outlines = [outline('src/util.ts', [fn('formatDate', 1, 5)]), outline('src/shared.ts', [fn('helper', 1, 5)]), outline('lib/lonely.ts', [fn('orphan', 1, 5)])];
  if (withEmpty) outlines.push(outline('src/types.ts', [], 3), outline('public/a.js', [], 3));
  return buildViewModel(snapshotFor(plan, { outlines, fileEdges: [{ from: 'src/util.ts', to: 'src/shared.ts' }] }), 's', plan);
}

const find = (n: ViewNode, pred: (x: ViewNode) => boolean): ViewNode | undefined => allNodes(n).find(pred);

describe('P14-T6b shared/unassigned data', () => {
  const m = build(true);
  const unassigned = find(m.root, (n) => n.kind === 'unassigned')!;
  const shared = find(m.root, (n) => n.kind === 'shared')!;

  it('(a) unassigned.emptyFiles lists zero-function files, sorted', () => {
    expect(unassigned.emptyFiles).toEqual(['public/a.js', 'src/types.ts']);
    expect(unassigned.detail).toBe('1 unassigned function, 2 files without functions');
  });

  it('(b) origins group by folder with sorted files', () => {
    expect(unassigned.origins).toEqual([
      { folder: 'lib', files: ['lib/lonely.ts'] },
      { folder: 'public', files: ['public/a.js'] },
      { folder: 'src', files: ['src/types.ts'] },
    ]);
    expect(shared.origins).toEqual([{ folder: 'src', files: ['src/shared.ts'] }]);
  });

  it('(c) shared child has importedBy with the claimed file and component id', () => {
    const child = shared.children[0];
    expect(child.importedBy).toEqual([{ file: 'src/util.ts', owner: expect.any(String) }]);
    expect(child.importedBy![0].owner).toMatch(/auth$/);
  });

  it('(d) usedBy unchanged and independent of importedBy', () => {
    const child = shared.children[0];
    expect(Array.isArray(child.usedBy)).toBe(true);
    expect(child.usedBy!.length).toBe(1);
    expect(child.usedBy![0]).toMatch(/auth$/);
  });

  it('(e) ViewFile.noFunctions only for empty files', () => {
    const flagged = m.files.filter((f) => f.noFunctions).map((f) => f.path);
    expect(flagged).toEqual(['public/a.js', 'src/types.ts']);
    expect(m.files.find((f) => f.path === 'src/util.ts')!.noFunctions).toBeUndefined();
  });

  it('(f) unassigned detail unchanged when no empty files; emptyFiles absent', () => {
    const u = find(build(false).root, (n) => n.kind === 'unassigned')!;
    expect(u.detail).toBe('1 unassigned function');
    expect(u.emptyFiles).toBeUndefined();
  });
});
