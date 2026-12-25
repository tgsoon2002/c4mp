import { blankMatches, dropDeadBranches, firstBranchOnly } from './cfamily/preproc';

// Likely macros of a C file with parse errors (define.ts retryMacros, only for a file whose first parse has errors; the
// parse with the fewest errors is kept). There is no preprocessor, so the retry does what one would do: `__cplusplus` is
// never defined in C, so the branches for C++ go (the `extern "C" {` guard of nearly every header); and the macros the
// grammar cannot read in a declaration are blanked. Every line and column stays.

// Words that start a declaration: an ALL_CAPS word right before one is an attribute or export macro
// (`EXPORT_API static int f()`). `const` and `volatile` are here as the spec lists them: `FOO const x` is read as a macro.
const DECLARATION_START = 'static|inline|extern|typedef|struct|union|enum|void|char|short|int|long|float|double|signed|unsigned'
  + '|const|volatile|_Bool|bool';
const MACRO = '[A-Z][A-Z0-9_]*[A-Z0-9_]';   // ALL_CAPS, two characters or more
// `MACRO` or `MACRO(args)`, args on one line with at most one level of nested parentheses.
const MACRO_CALL = String.raw`${MACRO}(?:\((?:[^()\n]|\([^()\n]*\))*\))?`;
// A line that starts a declaration: a declaration word, or `type name(` / `type *name(` (a function).
const DECLARATION_LINE = String.raw`(?:(?:${DECLARATION_START})\b|[A-Za-z_]\w*[ \t*]+[A-Za-z_]\w*[ \t]*\()`;

// Not on a `#` line: `#define NO_SANITIZE(x) ...` and `#define EXPORT_API static` stay as written.
const NOT_DIRECTIVE = String.raw`(?<!^[ \t]*#[^\n]*)`;
// `EXPORT_API static void f(void)`: a macro before a declaration word.
const BEFORE_DECLARATION = String.raw`${NOT_DIRECTIVE}\b${MACRO}(?=[ \t]+(?:${DECLARATION_START})\b)`;
// `static void NO_SANITIZE("bounds") f(void)`: a macro between the type and the function name.
const BEFORE_FUNCTION_NAME = String.raw`${NOT_DIRECTIVE}(?<=[\w*][ \t]+)${MACRO_CALL}(?=[ \t]+[A-Za-z_]\w*[ \t]*\()`;
// A line holding only macros above a declaration, or above an empty, `#`, comment or other macro-only line. A trailing
// `//` comment stays.
const MACRO_LINE = String.raw`^[ \t]*${MACRO_CALL}(?:[ \t]+${MACRO_CALL})*`
  + String.raw`(?=[ \t]*(?://[^\n]*)?\r?\n[ \t]*(?:${DECLARATION_LINE}|\r?$|#|//|/\*|${MACRO_CALL}[ \t]*(?://[^\n]*)?\r?$))`;
// An attribute macro before a typed name, `ATTR_UNUSED Allocator alloc_;` (the type has a lower-case letter:
// `UINT32 MAX = 5;` is a type and a constant).
const BEFORE_TYPED_NAME = String.raw`^[ \t]*${MACRO}(?=[ \t]+[A-Za-z_]*[a-z]\w*[ \t*]+[A-Za-z_]\w*[ \t]*[;={[])`;

const RETRY_FORMS = new RegExp([BEFORE_DECLARATION, BEFORE_FUNCTION_NAME, MACRO_LINE, BEFORE_TYPED_NAME].join('|'), 'gm');

// C7 (b1374): the forms a real C project (the Redis proof run) uses where the grammar sees no macro. Each blanks only text
// that is not valid C as written, so a clean file reads the same; a form is used only by the retry text, which is kept
// only when it parses with fewer errors.
const KEYWORD = String.raw`(?:auto|break|case|char|const|continue|default|do|double|else|enum|extern|float|for|goto|if|inline|int`
  + String.raw`|long|register|restrict|return|short|signed|sizeof|static|struct|switch|typedef|union|unsigned|void|volatile|while`
  + String.raw`|_Alignas|_Alignof|_Atomic|_Bool|_Complex|_Generic|_Imaginary|_Noreturn|_Static_assert|_Thread_local|alignas`
  + String.raw`|alignof|bool|constexpr|false|nullptr|static_assert|thread_local|true|typeof|typeof_unqual)\b`;
const NAME = String.raw`(?!${KEYWORD})[A-Za-z_]\w*`;   // an identifier that is no keyword
const STORAGE = '(?:static|extern|inline|register|auto|_Thread_local|thread_local|const|volatile)';
const TYPE_WORD = '(?:void|char|short|int|long|float|double|signed|unsigned|_Bool|bool)';
// `(args)` on one line: string and character literals read whole (`TEST("a (b)")`), three levels of parentheses.
const LITERAL = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'`;
const ARGS_2 = String.raw`(?:${LITERAL}|[^()"'\n])*`;
const ARGS_1 = String.raw`(?:${LITERAL}|[^()"'\n]|\(${ARGS_2}\))*`;
const ARGS = String.raw`\((?:${LITERAL}|[^()"'\n]|\(${ARGS_1}\))*\)`;
const ARGS_LINES = ARGS.split(String.raw`'\n]`).join(String.raw`']`);   // the same over several lines
// Each form starts with a cheap test (`\b(?=...)`) so the look-behinds run only where a name starts.
// 1. A name where a type qualifier or storage class goes: `X int a;`, `static X size_t n = 0;`, `X uint32_t y;`,
//    `X node_t *f(`, `X node_t *(*fp)(`, `f(ctx_t *c, X str_t **argv)`. Two names and a declarator in a row are no C.
const QUALIFIER_NAME = String.raw`\b(?=[A-Za-z_])${NOT_DIRECTIVE}(?<=(?:^|[;{}(,])[ \t]*(?:${STORAGE}[ \t]+)*)${NAME}`
  + String.raw`(?=[ \t]+(?:(?:static|extern|inline|register|_Thread_local|struct|union|enum|${TYPE_WORD})\b`
  + String.raw`|${NAME}(?:[ \t]+|[ \t]*\*[ \t*]*)(?:${NAME}[ \t]*[;=,(\[)]|\([ \t]*\*)))`;
// 2. Attribute groups: `__attribute__ ((x))` anywhere; `NAME((x))` (ALL_CAPS or `__name`) next to a declarator.
const ATTRIBUTE = String.raw`${NOT_DIRECTIVE}\b__attribute(?:__)?[ \t]*\(${ARGS}\)`;
const ATTRIBUTE_MACRO = String.raw`\b(?=[A-Z_])${NOT_DIRECTIVE}(?<=(?:^|[\w)*])[ \t]*)(?<!\breturn[ \t]+)(?:${MACRO}|__\w+)[ \t]*\(${ARGS}\)`
  + String.raw`(?=[ \t]*(?:[;{,=]|$|[A-Za-z_*]))`;
// 3. A macro after a declarator: after its name (`const void *key __attr)`, `int n UNUSED;`) or after its parameters on a
//    line without `=` (`int f(void) ATTR ATTR_FMT(1, 2);`). Not a cast: `(int) MAX_N;` has a `=` or no name before it.
const AFTER_NAME = String.raw`\b(?=[A-Z_])${NOT_DIRECTIVE}(?<=(?:\*|\b${TYPE_WORD}|(?<!\w)${NAME})(?:[ \t]+|[ \t]*\*[ \t*]*)${NAME}[ \t]+)`
  + String.raw`(?:${MACRO}(?:${ARGS})?|__\w+)(?=[ \t]*[,;)={])`;
const AFTER_PARAMETERS = String.raw`\b(?=[A-Z_])${NOT_DIRECTIVE}(?<=^[^=\n]*\)[ \t]+)(?<!\breturn\b[^\n]*)`
  + String.raw`(?:${MACRO}(?:${ARGS})?|__\w+)(?:[ \t]+(?:${MACRO}(?:${ARGS})?|__\w+))*(?=[ \t]*[;{])`;
// 4. A call-like macro at statement level, on an indented line after the end of a statement (a function head is never
//    indented, a continued expression never follows `;`): `name(args) {` (args may span lines), `name(args)` alone
//    above `{`, `name(args) stmt;`, `name(args)` alone above a statement. Blank lines, comments and `#` lines may come between.
const LINE_END = String.raw`[ \t]*(?:(?://|#|/\*|\*)[^\n]*)?\r?\n`;
const AFTER_STATEMENT = String.raw`(?<=^[ \t]+)(?<=[;{}:]${LINE_END}(?:${LINE_END})*[ \t]+)`;
const BLOCK_MACRO = String.raw`${AFTER_STATEMENT}${NAME}[ \t]*${ARGS_LINES}(?=[ \t]*(?://[^\n]*)?(?:\r?\n[ \t]*)?\{)`;
const STATEMENT_MACRO = String.raw`${AFTER_STATEMENT}${NAME}[ \t]*${ARGS}`
  + String.raw`(?=[ \t]*(?:[A-Za-z_]\w*[ \t]*[\w(=]|(?://[^\n]*)?\r?\n[ \t]*[A-Za-z_]))`;
// 5. A type as the last argument of a macro call: `va_arg(ap, char *)`, `f(x, unsigned int)` (`b *)` is no expression).
const TYPE_ARGUMENT = String.raw`${NOT_DIRECTIVE},[ \t]*(?:(?:const|volatile|struct|union|enum|signed|unsigned)[ \t]+)*`
  + String.raw`(?:${TYPE_WORD}(?:[ \t]+${TYPE_WORD})*(?:[ \t]*\*)*|[A-Za-z_]\w*(?:[ \t]*\*)+)[ \t]*(?=\))`;
// 6. Macros after a string literal, the same line or the next: `"%" PRIu64 "\n"`, `"x" STR(N) PRIx64,`. The quote before
//    them closes a string (the line up to it holds whole literals), so the words of a string (`"a b"`) stay.
const QUOTED = String.raw`"(?:[^"\\\n]|\\.)*"`;
const STRING_END = String.raw`^[^"\n]*(?:${QUOTED}[^"\n]*)*${QUOTED}[ \t]*`;
const STRING_MACRO = String.raw`(?<=${STRING_END}(?:\r?\n[ \t]*)?)${NOT_DIRECTIVE}(?:[A-Za-z_]\w*(?!\w)(?:${ARGS})?[ \t]*)+(?=[,;)"])`;
// 7. A one-line comment on a continued `#define` line (the grammar ends the macro body at it).
const CONTINUED_COMMENT = String.raw`/\*(?:[^*\n]|\*(?!/))*\*/(?=[^\n]*\\\r?$)`;
const C_FORMS = [CONTINUED_COMMENT, QUALIFIER_NAME, ATTRIBUTE, ATTRIBUTE_MACRO, AFTER_NAME, AFTER_PARAMETERS, BLOCK_MACRO,
  STATEMENT_MACRO, TYPE_ARGUMENT, STRING_MACRO].map((source) => new RegExp(source, 'gm'));

// foldSplitBranches: a conditional directive line and its word; the characters that end a statement or a label.
const CONDITIONAL = /^[ \t]*#[ \t]*(if|ifdef|ifndef|elif|else|endif)\b/;
const BOUNDARY = /[;{}:]/;

/** The names a C compiler never defines but C++ does: the `#ifdef __cplusplus` branches go. */
const CPLUSPLUS = new Set(['__cplusplus']);

/** Each line's code: comments gone, string and character literals as `""` / `''`, directive lines (and their `\` continuations) marked. */
function codeLines(lines: string[]): { directive: boolean; code: string }[] {
  let inComment = false;
  let continued = false;
  return lines.map((line) => {
    if (continued || (!inComment && /^[ \t]*#/.test(line))) {
      continued = /\\\r?$/.test(line);
      return { directive: true, code: '' };
    }
    let code = '';
    for (let i = 0; i < line.length; i++) {
      if (inComment) {
        if (line.startsWith('*/', i)) { inComment = false; i++; }
        continue;
      }
      if (line.startsWith('/*', i)) { inComment = true; i++; continue; }
      if (line.startsWith('//', i)) break;
      const ch = line[i];
      if (ch === '"' || ch === "'") {
        let j = i + 1;
        while (j < line.length && line[j] !== ch) j += line[j] === '\\' ? 2 : 1;
        code += ch + ch;
        i = j;
        continue;
      }
      code += ch;
    }
    return { directive: false, code: code.trim() };
  });
}

/**
 * C7 (b1374): an `#if` group that splits one statement or expression keeps only its first branch: the directive lines and
 * everything from the first `#else` / `#elif` to the `#endif` are blanked. Split means: a branch does not balance its
 * braces (b1107), or a branch starts where no statement can (`else`, `}`, an operator, a string: `} else if (x) {`), or
 * the code before the `#if` is unfinished (`a ||`, `"text"`, `if (x)`). A group without `#else` is also split when its
 * branch does not end a statement (`__attribute__((aligned(64)))` above a function); blanking its directive lines loses
 * nothing. A group with `#else` whose code before it ends in a name or `)` stays (`void f(void) BODY_MACRO` above it):
 * folding that would blank the `#else` code. Every line and column stays.
 */
export function foldSplitBranches(code: string): string {
  if (!code.includes('#')) return code;
  const lines = code.split('\n');
  type Branch = { net: number; first: string | null; last: string | null };
  type Group = { ifLine: number; elseLine: number | null; before: string; beforeLine: string; branches: Branch[] };
  const stack: Group[] = [];
  const blank = new Set<number>();
  let before = '';   // the last code character so far
  let beforeLine = '';   // the last code line so far
  codeLines(lines).forEach(({ directive, code: c }, i) => {
    const d = directive ? CONDITIONAL.exec(lines[i]) : null;
    if (!d) {
      if (c === '') return;
      for (const g of stack) {
        const b = g.branches[g.branches.length - 1];
        b.first ??= c;
        b.last = c[c.length - 1];
      }
      const top = stack[stack.length - 1];
      if (top) top.branches[top.branches.length - 1].net += (c.match(/\{/g) ?? []).length - (c.match(/\}/g) ?? []).length;
      before = c[c.length - 1];
      beforeLine = c;
      return;
    }
    const word = d[1];
    if (word === 'if' || word === 'ifdef' || word === 'ifndef') {
      stack.push({ ifLine: i, elseLine: null, before, beforeLine, branches: [{ net: 0, first: null, last: null }] });
      return;
    }
    const g = stack[stack.length - 1];
    if (!g) return;   // an #else / #endif without its #if (a slice of a file): left as it is
    if (word === 'elif' || word === 'else') {
      g.elseLine ??= i;
      g.branches.push({ net: 0, first: null, last: null });
      return;
    }
    stack.pop();   // #endif
    const noElse = g.elseLine === null;
    const unfinished = g.before !== '' && !BOUNDARY.test(g.before)
      && (noElse || !/[\w)\]]/.test(g.before) || /^(?:\}[ \t]*)?(?:else|(?:if|while|for|switch)[ \t]*\(.*\))$/.test(g.beforeLine));
    const split = unfinished
      || g.branches.some((b) => b.net !== 0 || (b.first !== null && /^(?:else\b|[^A-Za-z_(*{])/.test(b.first)))
      || (noElse && g.branches[0].last !== null && !BOUNDARY.test(g.branches[0].last));
    if (split) {
      blank.add(g.ifLine);
      for (let k = g.elseLine ?? i; k <= i; k++) blank.add(k);
    }
    const parent = stack[stack.length - 1];
    if (parent) parent.branches[parent.branches.length - 1].net += g.branches[0].net;   // the branch that is read
  });
  if (blank.size === 0) return code;
  return lines.map((line, i) => (blank.has(i) ? line.replace(/[^\r]/g, ' ') : line)).join('\n');
}

/**
 * The retry texts of a C file with parse errors (define.ts keeps the parse with the fewest):
 * 1. the `__cplusplus` branches dropped (`#ifdef __cplusplus` / `#if defined(__cplusplus)` blanked, its `#else` kept;
 *    `#ifndef __cplusplus` keeps its first branch),
 * 2. text 1 with its unbalanced `#if` branches folded to the first one (b1107, shared),
 * 3. text 1 with the signature macro forms (RETRY_FORMS) blanked,
 * 4. text 3 with the `#if` groups that split a statement folded (foldSplitBranches) and the C7 forms (C_FORMS) blanked.
 */
export function cRetryTexts(code: string): string[] {
  const noCpp = dropDeadBranches(code, CPLUSPLUS);
  const signatureMacros = blankMatches(RETRY_FORMS, noCpp);
  const all = C_FORMS.reduce((text, form) => blankMatches(form, text), foldSplitBranches(signatureMacros));
  return [noCpp, firstBranchOnly(noCpp), signatureMacros, all];
}
