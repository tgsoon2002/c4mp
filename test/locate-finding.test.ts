import * as path from 'path';
import { locateFinding, type LocateContext } from '../src/findings/locate';
import type { Plan, PlanElement, PlanFinding, Snapshot } from '../src/types';

// E3 (b813): one case per mapping of PHASE_17_PLAN 4.4, on a plan + snapshot built here (no scan, no fs).
const C4 = '../.c4mp/projects/p/plan/p.c4';
const el = (id: string, line: number, endLine?: number): PlanElement => ({
  id, kind: 'component', title: id, description: null, technology: null, links: [], metadata: {}, parent: null,
  source: { file: C4, line, ...(endLine !== undefined ? { endLine } : {}) },
});
const plan: Plan = { files: [C4, '../.c4mp/projects/p/plan/z.c4'], elements: [el('p.api', 4, 12), el('p.web', 14)], relations: [], issues: [] };
const snapshot = {
  files: [
    { file: 'src/a.ts', lineCount: 40, parseError: false, elements: [
      { name: 'login', kind: 'function', startLine: 7, endLine: 19, lineCount: 13 },
      { name: 'Auth.check', kind: 'method', startLine: 22, endLine: 30, lineCount: 9 },
    ] },
    { file: 'index.ts', lineCount: 3, parseError: false, elements: [] },
  ],
} as unknown as Snapshot;
const BOARD = '/abs/.c4mp/projects/p/board/board.json';
const SIM = '/abs/.c4mp/projects/p/sim';
const boardText = JSON.stringify({ schemaVersion: 1, boards: [{ id: 'main', items: [{ id: 'b1', title: 'x' }, { id: 'b12', title: 'y' }] }] }, null, 2);
const ctx: LocateContext = { plan, snapshot, boardFile: BOARD, boardText, simDir: SIM };
const finding = (rule: string, id: string, message = 'm'): PlanFinding => ({ severity: 'info', rule, id, message });
const at = (file: string, line: number, endLine: number | null = null) => ({ file, line, endLine });

describe('locateFinding (E3)', () => {
  it.each([
    ['a plan element: its .c4 line and endLine', finding('planned-not-built', 'p.api'), at(C4, 4, 12)],
    ['a one-line element: endLine null', finding('missing-store', 'p.web'), at(C4, 14)],
    ['a layer edge A -> B: the element A', finding('layer-upward', 'p.web -> p.api'), at(C4, 14)],
    ['parse-error: the file:line its message starts with', finding('parse-error', 'x/p.c4', 'x/p.c4:9 unexpected }'), at('x/p.c4', 9)],
    ['parse-error without a line: the id file, line 1', finding('parse-error', 'x/p.c4', 'cannot read'), at('x/p.c4', 1)],
    ['path#name: the function startLine .. endLine', finding('unassigned-code', 'src/a.ts#login'), at('src/a.ts', 7, 19)],
    ['path#Class.method: the method lines', finding('shared-auto', 'src/a.ts#Auth.check'), at('src/a.ts', 22, 30)],
    ['path#name not in the outline: the file, line 1', finding('unplanned-record', 'src/a.ts#Gone'), at('src/a.ts', 1)],
    ['a snapshot file: line 1', finding('unplanned-code', 'index.ts'), at('index.ts', 1)],
    ['a path to a file the scan did not read: line 1', finding('wireframe-orphan', '../.c4mp/projects/p/plan/io/old.html'), at('../.c4mp/projects/p/plan/io/old.html', 1)],
    ['b12: the line of its "id" in board.json', finding('late', 'b12'), at(BOARD, boardText.split('\n').findIndex((l) => l.includes('"b12"')) + 1)],
    ['a b-item not in the board text: board.json line 1', finding('late', 'b99'), at(BOARD, 1)],
    ['board.json (board-parse): line 1', finding('board-parse', 'board.json'), at(BOARD, 1)],
    ['s-3: its sim file', finding('sim-target-missing', 's-3'), at(path.join(SIM, 's-3.json'), 1)],
    ['s-1:2-3 (a step pair): the sim file', finding('sim-step-unconnected', 's-1:2-3'), at(path.join(SIM, 's-1.json'), 1)],
    ['sim-parse on a file name: that file', finding('sim-parse', 's-4.json'), at(path.join(SIM, 's-4.json'), 1)],
  ])('%s', (_name, f, want) => {
    expect(locateFinding(f, ctx)).toEqual(want);
  });

  it.each([
    ['an unknown id', finding('unplanned-store', 'prisma')],
    ['store-scan', finding('store-unreadable', 'store-scan')],
    ['the sim folder itself', finding('sim-parse', 'sim/')],
    ['an edge whose from is no element', finding('layer-upward', 'x.a -> p.api')],
  ])('%s: null (locateFindings falls back)', (_name, f) => {
    expect(locateFinding(f, ctx)).toBeNull();
  });

  it('no project: b-items and s-items are null; no plan: elements are not found', () => {
    const bare: LocateContext = { plan: null, snapshot, boardFile: null, boardText: null, simDir: null };
    expect(locateFinding(finding('late', 'b12'), bare)).toBeNull();
    expect(locateFinding(finding('sim-target-missing', 's-3'), bare)).toBeNull();
    expect(locateFinding(finding('missing-store', 'p.api'), bare)).toBeNull();
    expect(locateFinding(finding('unplanned-code', 'index.ts'), bare)).toEqual(at('index.ts', 1));
  });
});
