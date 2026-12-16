import type { QueryContext } from '../src/query/context';
import type { OutlineElement } from '../src/query/find';
import { ownerOfFileTarget } from '../src/query/planShow';

// Phase 17 N1: `path#name` with two functions of that name is `ambiguous`, also when both share one owner.

const mockOwner = { id: 'app.core', title: 'Core', kind: 'component' as const };
const mockEl = (name: string, startLine: number, endLine: number): OutlineElement => ({
  name, kind: 'function', startLine, endLine, lineCount: endLine - startLine + 1, owner: mockOwner,
});

jest.mock('../src/query/find', () => ({ outlineFile: () => ({ elements: [mockEl('dup', 1, 3), mockEl('dup', 5, 7)] }) }));

const ctx = {} as QueryContext;

describe('ownerOfFileTarget ambiguity (N1)', () => {
  it('two same-named elements with one owner: ambiguous with the candidates', () => {
    expect(() => ownerOfFileTarget(ctx, { file: 'src/x.ts', line: null, name: 'dup' })).toThrow(/matches 2 elements/);
    try {
      ownerOfFileTarget(ctx, { file: 'src/x.ts', line: null, name: 'dup' });
    } catch (err) {
      expect((err as { code: string }).code).toBe('ambiguous');
    }
  });
});
