import { dropDeadBranches, firstBranchOnly } from '../src/cfamily/preproc';

// C2 (b1366): the C-family code shared with the C pack. dropDeadBranches is used by C only; C++ does not call it.

const NOT_CPP = new Set(['__cplusplus']);
const drop = (code: string): string => dropDeadBranches(code, NOT_CPP);

describe('dropDeadBranches', () => {
  it('#ifdef __cplusplus ... #endif: three blank lines (the lines stay)', () => {
    const out = drop('#ifdef __cplusplus\nextern "C" {\n#endif');
    expect(out.split('\n')).toHaveLength(3);
    expect(out.trim()).toBe('');
    expect(out.split('\n').map((l) => l.length)).toEqual([18, 12, 6]);
  });

  it('#if defined(__cplusplus) keeps the #else branch, blanks the rest', () => {
    const out = drop('#if defined(__cplusplus)\nA\n#else\nB\n#endif').split('\n');
    expect(out.map((l) => l.trim())).toEqual(['', '', '', 'B', '']);
    expect(out.map((l) => l.length)).toEqual([24, 1, 5, 1, 6]);
  });

  it('#ifndef __cplusplus keeps its first branch, blanks the #else part', () => {
    const out = drop('#ifndef __cplusplus\nA\n#else\nB\n#endif').split('\n');
    expect(out.map((l) => l.trim())).toEqual(['', 'A', '', '', '']);
  });

  it('a group nested in a dropped branch goes with it; one in a kept branch stays as it is', () => {
    const dropped = drop('#ifdef __cplusplus\n#if X\nA\n#endif\n#else\nB\n#endif');
    expect(dropped.split('\n').map((l) => l.trim())).toEqual(['', '', '', '', '', 'B', '']);
    const kept = drop('#ifndef __cplusplus\n#if X\nA\n#endif\n#endif');
    expect(kept.split('\n').map((l) => l.trim())).toEqual(['', '#if X', 'A', '#endif', '']);
  });

  it('an #endif without its #if is left as it is; a group it does not decide is untouched', () => {
    expect(drop('A\n#endif\nB')).toBe('A\n#endif\nB');
    const open = '#if X\nA\n#else\nB\n#endif';
    expect(drop(open)).toBe(open);
    expect(drop('int x;')).toBe('int x;');
  });
});

describe('firstBranchOnly (moved to cfamily/preproc.ts)', () => {
  it('folds an unbalanced #if / #else group to its first branch, every line stays', () => {
    const code = '#ifdef W\nvoid f(int a) {\n#else\nvoid f(long a) {\n#endif\n}';
    const out = firstBranchOnly(code).split('\n');
    expect(out).toHaveLength(6);
    expect(out.map((l) => l.trim())).toEqual(['', 'void f(int a) {', '', '', '', '}']);
  });
});
