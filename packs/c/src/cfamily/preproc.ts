// Preprocessor text logic shared by the C-family packs. `blankMatches` is the core's helper of define.ts, a pure
// function, copied here (the pack requires nothing of c4mp at run time).

/** Every match of the global regex `re` turned into spaces, newlines kept: each line and column stays. */
export function blankMatches(re: RegExp, code: string): string {
  return code.replace(re, (m) => m.replace(/[^\n]/g, ' '));
}

// A conditional directive line and its word (`#ifdef X`, `#  else`, `#endif // X`).
const DIRECTIVE = /^[ \t]*#[ \t]*(if|ifdef|ifndef|elif|else|endif)\b/;
// What does not count when braces are counted on one line: string and character literals, a `//` comment.
const NOT_CODE = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\/.*$/g;

/**
 * b1107: an `#if` / `#ifdef` / `#ifndef` group with an `#else` or `#elif` whose branches do not each balance their
 * braces (`#ifdef WIN32` / `void f(int a) {` / `#else` / `void f(long a) {` / `#endif`: two heads for one body) keeps
 * only its first branch: the `#if` line and everything from the first `#else` / `#elif` to the `#endif` are blanked.
 * There is no preprocessor, and the grammar cannot read a body opened twice: the parse error lost the function and
 * everything after it. Groups whose branches balance stay as they are (the grammar reads those). Every line and column
 * stays; nested groups are counted into the branch that holds them.
 */
export function firstBranchOnly(code: string): string {
  if (!code.includes('#')) return code;
  const lines = code.split('\n');
  type Group = { ifLine: number; elseLine: number | null; nets: number[] };
  const stack: Group[] = [];
  const blank = new Set<number>();
  const addNet = (n: number) => { const g = stack[stack.length - 1]; if (g) g.nets[g.nets.length - 1] += n; };
  lines.forEach((line, i) => {
    const d = DIRECTIVE.exec(line);
    if (!d) {
      if (stack.length === 0) return;
      const c = line.replace(NOT_CODE, '');
      addNet((c.match(/\{/g) ?? []).length - (c.match(/\}/g) ?? []).length);
      return;
    }
    const word = d[1];
    if (word === 'if' || word === 'ifdef' || word === 'ifndef') { stack.push({ ifLine: i, elseLine: null, nets: [0] }); return; }
    const g = stack[stack.length - 1];
    if (!g) return;   // an #else / #endif without its #if (a slice of a file): left as it is
    if (word === 'elif' || word === 'else') { g.elseLine ??= i; g.nets.push(0); return; }
    stack.pop();   // #endif
    const fold = g.elseLine !== null && g.nets.some((n) => n !== 0);
    if (fold) {
      blank.add(g.ifLine);
      for (let k = g.elseLine!; k <= i; k++) blank.add(k);
    }
    addNet(g.nets[0]);   // the braces the parent sees: those of the branch that is read (the first)
  });
  if (blank.size === 0) return code;
  return lines.map((line, i) => (blank.has(i) ? line.replace(/[^\r]/g, ' ') : line)).join('\n');
}

// `defined(X)`, `defined X`, `!defined(X)` and nothing else on the line (a trailing comment is fine).
const DEFINED_TEST = /^[ \t]*#[ \t]*(?:if|elif)[ \t]+(!?)[ \t]*defined[ \t]*(?:\([ \t]*(\w+)[ \t]*\)|[ \t](\w+))[ \t]*(?:\/\/.*|\/\*.*)?$/;
const NAME_TEST = /^[ \t]*#[ \t]*(ifdef|ifndef)[ \t]+(\w+)/;

/**
 * What the condition of an `#if` / `#ifdef` / `#ifndef` / `#elif` line is when every name in `undefinedNames` is
 * undefined: true, false, or null (not decided: any other condition). Only `#ifdef X`, `#ifndef X`, `defined(X)`,
 * `defined X` and `!defined(X)` are understood.
 */
function conditionOf(line: string, undefinedNames: ReadonlySet<string>): boolean | null {
  const named = NAME_TEST.exec(line);
  if (named) return undefinedNames.has(named[2]) ? named[1] === 'ifndef' : null;
  const tested = DEFINED_TEST.exec(line);
  if (tested) {
    const name = tested[2] ?? tested[3];
    return undefinedNames.has(name) ? tested[1] === '!' : null;
  }
  return null;
}

/**
 * The text a preprocessor gives when every name in `undefinedNames` is undefined (C reading a header made for C++:
 * `__cplusplus`). A group whose first condition is decided (`#ifdef X`, `#ifndef X`, `#if defined(X)`,
 * `#if !defined(X)`) keeps only the branch that is taken: its directive lines and the other branches are blanked. A
 * group whose condition is not decided stays as it is. A group inside a dropped branch is dropped with it. An
 * `#else` / `#elif` / `#endif` without its `#if` (a slice of a file) is left as it is. Every line and column stays.
 */
export function dropDeadBranches(code: string, undefinedNames: ReadonlySet<string>): string {
  if (!code.includes('#')) return code;
  const lines = code.split('\n');
  // known: the first condition is decided (the directive lines go); live: this branch is read; taken: a branch was taken already.
  type Group = { known: boolean; live: boolean; taken: boolean; parentLive: boolean };
  const stack: Group[] = [];
  const blank = new Set<number>();
  const liveNow = (): boolean => stack.length === 0 || stack[stack.length - 1].live;
  lines.forEach((line, i) => {
    const d = DIRECTIVE.exec(line);
    if (!d) {
      if (!liveNow()) blank.add(i);
      return;
    }
    const word = d[1];
    if (word === 'if' || word === 'ifdef' || word === 'ifndef') {
      const parentLive = liveNow();
      const cond = conditionOf(line, undefinedNames);
      stack.push({ known: cond !== null, live: parentLive && cond !== false, taken: cond === true, parentLive });
      if (!parentLive || cond !== null) blank.add(i);
      return;
    }
    const g = stack[stack.length - 1];
    if (!g) return;   // an #else / #elif / #endif without its #if: left as it is
    if (!g.parentLive || g.known) blank.add(i);
    if (word === 'endif') { stack.pop(); return; }
    if (word === 'else') { g.live = g.parentLive && !g.taken; g.taken = true; return; }
    // #elif: decided like an #if line; an undecided one is read when no branch was taken before it
    const cond = conditionOf(line, undefinedNames);
    g.live = g.parentLive && !g.taken && cond !== false;
    if (cond === true) g.taken = true;
  });
  if (blank.size === 0) return code;
  return lines.map((line, i) => (blank.has(i) ? line.replace(/[^\r]/g, ' ') : line)).join('\n');
}
