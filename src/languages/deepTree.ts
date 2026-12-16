import type { Tree } from '../syntax';

// b1100: one source file with a very deep syntax tree (a 5,000-term expression, thousands of nested blocks) made the
// handlers' recursive tree walks (outline, nested functions, imports, calls, stubs, tests) overflow the JS stack, and the
// throw ended the whole command. The walks stay recursive (fast, and every normal file is far below the limit); the parse
// step (parseCache.ts extractParsed) catches the overflow and reads the file again from a shallow copy made here: every
// subtree that starts at DEEP_TREE_LIMIT levels is blanked (spaces, line ends kept, so every line and column stays), and
// the elements down there are skipped with a warning naming the file. Nothing is measured for a file that reads fine.

/** Levels of the syntax tree kept when a file is too deep to read (the walks overflow at about 3,000). */
export const DEEP_TREE_LIMIT = 1000;

/** The limits tried in turn when a file is too deep; a file that still overflows at the last is listed without elements. */
export const DEEP_TREE_LIMITS = [DEEP_TREE_LIMIT, DEEP_TREE_LIMIT / 4];

/**
 * True for the engine's stack overflow ('Maximum call stack size exceeded'), the throw of a too-deep walk. By name, not
 * `instanceof`: the error can come from another realm (jest runs tests in a vm context).
 */
export function isStackOverflow(err: unknown): boolean {
  const e = err as { name?: unknown; message?: unknown } | null;
  return !!e && e.name === 'RangeError' && typeof e.message === 'string' && /call stack/i.test(e.message);
}

/** The number of levels of a tree (the root alone is 0), counted with a cursor: no recursion, any depth. */
export function treeDepth(tree: Tree): number {
  const cursor = tree.walk();
  let depth = 0;
  let max = 0;
  try {
    for (;;) {
      if (cursor.gotoFirstChild()) {
        if (++depth > max) max = depth;
        continue;
      }
      while (!cursor.gotoNextSibling()) {
        if (!cursor.gotoParent()) return max;
        depth--;
      }
    }
  } finally {
    cursor.delete();
  }
}

/**
 * `code` with every subtree that starts at level `limit` of `tree` (a parse of `code`) blanked: each character but a line
 * end becomes a space, so the text keeps its length, lines and columns. Parsed again, the copy is at most about `limit`
 * levels deep where `code` was deeper; elements, imports and calls inside the blanked parts are gone.
 */
export function blankBelowDepth(tree: Tree, code: string, limit: number): string {
  const ranges: [number, number][] = [];
  const cursor = tree.walk();
  let depth = 0;
  try {
    for (;;) {
      if (depth === limit) ranges.push([cursor.startIndex, cursor.endIndex]);
      else if (cursor.gotoFirstChild()) {
        depth++;
        continue;
      }
      while (!cursor.gotoNextSibling()) {
        if (!cursor.gotoParent()) return blankRanges(code, ranges);
        depth--;
      }
    }
  } finally {
    cursor.delete();
  }
}

/** The scan's warning for a file read with `tooDeep` set (FileOutline.tooDeep). */
export function tooDeepWarning(file: string, tooDeep: { depth: number; limit: number }): string {
  return tooDeep.limit > 0
    ? `file too deep to read fully: ${file}: ${tooDeep.depth} levels; elements below depth ${tooDeep.limit} skipped`
    : `file too deep to read: ${file}: ${tooDeep.depth} levels; listed without elements`;
}

/** `code` with the (sorted, disjoint) ranges blanked, line ends kept. */
function blankRanges(code: string, ranges: [number, number][]): string {
  let out = '';
  let at = 0;
  for (const [start, end] of ranges) {
    out += code.slice(at, start) + code.slice(start, end).replace(/[^\r\n]/g, ' ');
    at = end;
  }
  return out + code.slice(at);
}
