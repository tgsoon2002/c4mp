// The pack copy of the built-in Project/src/languages/cpp/macros.ts (b573, b1172). `blankMatches` is the core's helper
// of define.ts, a pure function, copied here (the pack requires nothing of c4mp at run time).

/** Every match of the global regex `re` turned into spaces, newlines kept: each line and column stays. */
function blankMatches(re: RegExp, code: string): string {
  return code.replace(re, (m) => m.replace(/[^\n]/g, ' '));
}

// Likely macros of a C++ file with parse errors (define.ts retryMacros, b573, b1172). There is no preprocessor, so
// the retry blanks (or, for a template parameter, replaces) what is most likely a macro, each form seen in fmt and
// nlohmann/json; every line and column stays. The retry tree is kept only when it has fewer errors.

// Words that start a declaration: an ALL_CAPS word right before one is an export / attribute macro (`FMT_EXPORT class`,
// `FMT_CONSTEXPR inline void f()`). Not `const`: `FOO const*` is a valid type.
const DECLARATION_START = 'template|class|struct|union|enum|namespace|inline|static|constexpr|consteval|extern|virtual|explicit'
  + '|friend|typedef|using|void|auto|bool|char|int|unsigned|signed|long|short|double|float';
const MACRO = '[A-Z][A-Z0-9_]*[A-Z0-9_]';   // ALL_CAPS, two characters or more (`GTEST_API_` ends in `_`)
// `MACRO` or `MACRO(args)`, args on one line with at most one level of nested parentheses.
const MACRO_CALL = String.raw`${MACRO}(?:\((?:[^()\n]|\([^()\n]*\))*\))?`;
// A line that starts a declaration: a declaration word, or `Type name(` / `Type<...>& name(` (a function).
const DECLARATION_LINE = String.raw`(?:(?:${DECLARATION_START})\b|[A-Za-z_][\w:]*(?:<[^\n;{}]*>)?[ \t*&]+~?[A-Za-z_]\w*[ \t]*\()`;

// The forms. Words matched by the ones marked "proves" are macros of this file: their other plain uses are blanked too.
const NAMESPACE_LINE = String.raw`^[ \t]*[A-Z_][A-Z0-9_]*_NAMESPACE_(?:BEGIN|END)(?=[ \t]*\r?$)`;   // X_NAMESPACE_BEGIN / END
// proves: `FMT_CONSTEXPR20 void f()`, `FMT_API auto f()`.
const BEFORE_DECLARATION = String.raw`\b${MACRO}(?=[ \t]+(?:${DECLARATION_START})\b)`;
// proves: `class JSON_API name`, `class FMT_SO_VISIBILITY("default") name`; not `class A final`.
const AFTER_CLASS_WORD = String.raw`(?<=\b(?:class|struct|union)[ \t]+)${MACRO_CALL}(?=[ \t]+(?!final\b)[A-Za-z_])`;
// proves: a line holding only macros above a declaration (`NLOHMANN_BASIC_JSON_TPL_DECLARATION` above `class`,
// `JSON_HEDLEY_NO_RETURN JSON_HEDLEY_NEVER_INLINE` above `void f()`, `JSON_HEDLEY_DEPRECATED_FOR(3.11.0, x)` above a
// template), or above an empty, `#`, comment or other macro-only line (`FMT_PRAGMA_CLANG(diagnostic push)`). Not above
// a `{` line: `TEST(Suite, Name)` is a gtest body. A trailing `//` comment stays.
const MACRO_LINE = String.raw`^[ \t]*${MACRO_CALL}(?:[ \t]+${MACRO_CALL})*`
  + String.raw`(?=[ \t]*(?://[^\n]*)?\r?\n[ \t]*(?:${DECLARATION_LINE}|\r?$|#|//|/\*|${MACRO_CALL}[ \t]*(?://[^\n]*)?\r?$))`;
// proves: an attribute macro before a member or variable, `FMT_NO_UNIQUE_ADDRESS Allocator alloc_;` (the type has a
// lower-case letter: `UINT32 MAX = 5;` is a type and a constant).
const BEFORE_TYPED_NAME = String.raw`^[ \t]*${MACRO}(?=[ \t]+[A-Za-z_]*[a-z][\w:]*(?:<[^\n;{}]*>)?[ \t*&]+[A-Za-z_]\w*[ \t]*[;={[])`;
// An access specifier macro alone on its line: `JSON_PRIVATE_UNLESS_TESTED:` (the colon too).
const ACCESS_MACRO = String.raw`^[ \t]*${MACRO}[ \t]*:(?!:)(?=[ \t]*(?://[^\n]*)?\r?$)`;

// A file that starts inside a block comment (a slice of a header: ` * text` lines, then ` */`): that comment tail.
const COMMENT_TAIL = /^(?:[ \t]*\*(?:(?!\*\/)[^\n])*\r?\n|[ \t]*\r?\n)*[ \t]*\*\//;

// An explicit instantiation declaration, `extern template FMT_API auto f<char>(locale_ref) -> R;`: it defines nothing and
// the grammar reads it badly (the error runs into the next definition).
const EXTERN_TEMPLATE = String.raw`^[ \t]*extern[ \t]+template\b[^;{}]*;`;

// An `#if` / `#endif` line inside a list (the line above ends in `,` `<` `(`): json.hpp `template < typename T,` then
// `#if defined(JSON_HAS_CPP_17)` around one parameter. Both lines go; the parameter stays.
const DIRECTIVE_IN_LIST = String.raw`(?<=[,<(][ \t]*(?://[^\n]*)?\r?\n)[ \t]*#[ \t]*(?:if|ifdef|ifndef|elif|else|endif)\b[^\n]*`;

const RETRY_FORMS = new RegExp([NAMESPACE_LINE, BEFORE_DECLARATION, AFTER_CLASS_WORD, MACRO_LINE, BEFORE_TYPED_NAME, ACCESS_MACRO,
  EXTERN_TEMPLATE, DIRECTIVE_IN_LIST]
  .join('|'), 'gm');
const PROVING_FORMS = new RegExp([BEFORE_DECLARATION, AFTER_CLASS_WORD, MACRO_LINE, BEFORE_TYPED_NAME].join('|'), 'gm');
// A function-like ALL_CAPS macro as the last template parameter: `template <typename T, FMT_ENABLE_IF(!x<T>::value)>`.
const TEMPLATE_PARAMETER_MACRO = new RegExp(String.raw`(?<=[<,][ \t\r\n]*)${MACRO}\(`, 'g');

/** The ALL_CAPS words the proving forms match in `code`: macros of this file. */
function provenMacros(code: string): Set<string> {
  const words = new Set<string>();
  for (const m of code.matchAll(PROVING_FORMS)) {
    const names = m[0].replace(/\((?:[^()]|\([^()]*\))*\)/g, ' ');   // not the words inside `X(args)`
    for (const word of names.matchAll(new RegExp(`\\b${MACRO}\\b`, 'g'))) words.add(word[0]);
  }
  return words;
}

/**
 * `FMT_ENABLE_IF(...)` closing a template parameter list replaced by `int` (an unnamed non-type parameter) and spaces:
 * the grammar cannot read a condition with `!` or `>` as a parameter. Only when the parentheses balance and `>` follows.
 */
function replaceTemplateParameterMacros(code: string): string {
  let out = '';
  let last = 0;
  for (const m of code.matchAll(TEMPLATE_PARAMETER_MACRO)) {
    const start = m.index!;
    if (start < last) continue;
    let depth = 0;
    let end = start + m[0].length - 1;   // the `(`
    for (; end < code.length; end++) {
      const ch = code[end];
      if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) break;
      else if (ch === ';' || ch === '{' || ch === '}') break;
    }
    if (depth !== 0 || code[end] !== ')' || !/^[ \t\r\n]*>/.test(code.slice(end + 1, end + 200))) continue;
    const call = code.slice(start, end + 1);
    // A `\` ending a line stays: the call can be inside a multi-line #define.
    out += code.slice(last, start) + 'int' + call.slice(3).replace(/\\(?=\r?\n)|[^\n]/g, (c) => (c === '\\' ? c : ' '));
    last = end + 1;
  }
  return out + code.slice(last);
}

// The b573 forms alone, as they were: the grammar's error recovery is not monotonic, so blanking more can still give
// more errors on some file (doctest.h: 366 with these, 755 with all). Tried second; the fewer errors win.
const B573_MACRO = '[A-Z][A-Z0-9_]*[A-Z0-9]';
const B573_FORMS = new RegExp([
  NAMESPACE_LINE,
  String.raw`\b${B573_MACRO}(?=[ \t]+(?:${DECLARATION_START})\b)`,
  String.raw`(?<=\b(?:class|struct|union)[ \t]+)${B573_MACRO}(?=[ \t]+(?!final\b)[A-Za-z_])`,
  String.raw`^[ \t]*${B573_MACRO}[ \t]*(?=\r?\n[ \t]*(?:template|class|struct)\b)`,
].join('|'), 'gm');

/**
 * The retry texts of a C++ file with parse errors (define.ts keeps the parse with the fewest): cppRetryText, the b573
 * forms, and (b1107) cppRetryText of the file with its unbalanced #if branches folded to the first one. A file without
 * such a branch gives the same text twice (define.ts parses it once).
 */
export function cppRetryTexts(code: string): string[] {
  return [cppRetryText(code), blankMatches(B573_FORMS, code), cppRetryText(firstBranchOnly(code))];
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

/**
 * The retry text of a C++ file with parse errors: a leading comment tail and the macro forms above blanked; every
 * other plain use of a word they prove a macro (`FMT_CONSTEXPR20 ~buffer()`, `if FMT_CONSTEXPR20 (x)`; not a call
 * `X(`, not on a `#` line, not after `::` `.` `->`); a function-like macro closing a template parameter list replaced
 * by `int`.
 */
export function cppRetryText(code: string): string {
  let text = blankMatches(RETRY_FORMS, blankMatches(COMMENT_TAIL, code));
  const proven = [...provenMacros(code)];
  if (proven.length > 0) {
    const uses = new RegExp(String.raw`(?<!^[ \t]*#[^\n]*)(?<![\w.:>]|->)\b(?:${proven.join('|')})\b(?!\()`, 'gm');
    text = blankMatches(uses, text);
  }
  return replaceTemplateParameterMacros(text);
}
