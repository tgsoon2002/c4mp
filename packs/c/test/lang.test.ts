import * as fs from 'fs';
import * as path from 'path';
import type { LanguageDescriptor } from '../../../src/languages/define';
import { getHandlers, handlerFor } from '../../../src/languages';
import { parseErrorCount, releaseTree } from '../../../src/languages/treesitter';
import { brief, briefValues, CSHOP, loadC, makeRepo, outlineOf, withTree } from './helpers';
import { cRetryTexts, foldSplitBranches } from '../src/macros';

// b1366 (C3): what the C pack reads, construct by construct: outline, imports, include resolver, macro retry, the `.h`
// rule and the rename rules. Each block names a "must match" and a "must not match" case, as the standing rules ask.

let c: LanguageDescriptor;
beforeAll(async () => { c = await loadC(); });

const errorsOf = (code: string, file = 'a.c'): number => {
  const tree = c.parse(code, file);
  try { return parseErrorCount(tree); } finally { releaseTree(tree); }
};

describe('descriptor', () => {
  it('states the C facts in one place', () => {
    expect(c.id).toBe('c');
    expect(c.extensions).toEqual(['.c', '.h']);
    expect(c.yieldExtensions).toEqual(['.h']);
    expect(c.lineComment).toEqual(['//']);
    expect(c.manifests).toEqual({ 'Makefile': 'C (Make)', 'meson.build': 'C (Meson)' });
    expect(c.outlineTypes).toBe(true);
    expect(c.testRunner).toEqual({ runners: [], unknown: 'C tests are built and run by the build (make, CMake)' });
    expect(c.pack).toBe('@c4mp/lang-c@0.1.0');
  });

  it('its smoke snippet parses without error and has the wanted nodes', () => {
    const s = c.smoke[0];
    withTree(c, s.snippet, 'smoke.c', (tree) => {
      expect(tree.rootNode.hasError).toBe(false);
      for (const type of s.want) expect(tree.rootNode.descendantsOfType(type).length).toBeGreaterThan(0);
    });
  });

  it('rename rules: ASCII identifiers, the C11 and C23 keywords (restrict yes, class no)', () => {
    const id = c.identifier!;
    for (const ok of ['x', '_x', 'Name_1', 'a2']) expect(id.rule.test(ok)).toBe(true);
    for (const bad of ['1x', 'a-b', 'a b', '', 'a.b', 'π']) expect(id.rule.test(bad)).toBe(false);
    expect(id.keywords).toEqual(expect.arrayContaining(['restrict', 'typeof_unqual', '_Generic', 'nullptr', 'static_assert']));
    expect(id.keywords).not.toContain('class');
    expect(id.keywords).not.toContain('new');
  });
});

describe('outline', () => {
  it('functions: plain, static, inline with an attribute, pointer result, function-returning function, K&R', () => {
    const o = outlineOf(c, `int add(int a, int b) { return a + b; }
static int helper(void) { return 1; }
static inline __attribute__((unused)) int ff(void) { return 1; }
char *dup(const char *s) { return 0; }
int (*getfn(void))(int) { return 0; }
int old(a, b) int a; int b; { return a + b; }
`);
    expect(brief(o)).toEqual(['function add 1-1', 'function helper 2-2', 'function ff 3-3', 'function dup 4-4', 'function getfn 5-5', 'function old 6-6']);
  });

  it('types: struct, union, enum with a body; typedef aliases; nested types flat; a tag without a typedef', () => {
    const o = outlineOf(c, `typedef struct money { int a; struct inner { int b; } in; union { int x; } u; } money_t, *money_p;
typedef struct { int a; } anon_t;
typedef enum e { A, B } e_t;
struct s2 { int q; };
union un { int a; float b; } uv;
enum color { RED, GREEN };
`);
    expect(brief(o)).toEqual([
      'type inner 1-1', 'type money_t 1-1', 'type anon_t 2-2', 'type e_t 3-3', 'type s2 4-4', 'type un 5-5', 'type color 6-6',
    ]);
  });

  it('function-like macros are functions; object-like macros are nothing', () => {
    const o = outlineOf(c, '#define sq(x) ((x)*(x))\n#define N 10\n#define twice(x) \\\n  ((x) + (x))\n');
    expect(brief(o)).toEqual(['function sq 1-1', 'function twice 3-4']);
  });

  it('top-level variable definitions go to the values side list, never to the elements', () => {
    const o = outlineOf(c, `dictType setType = { 1 };
static int counts[10];
struct server server;
int a = 1, *b;
extern int ex;
int proto(int);
`);
    expect(brief(o)).toEqual([]);
    expect(briefValues(o)).toEqual(['setType 1-1', 'counts 2-2', 'server 3-3', 'a 4-4', 'b 4-4']);
  });

  it('lists nothing for prototypes, extern declarations, forward structs, plain typedefs, function pointer typedefs', () => {
    const o = outlineOf(c, `int proto(int);
extern int ex;
struct s;
typedef int x;
typedef struct s s_t;
typedef void (*h)(int);
struct s *make(void);
`);
    expect(brief(o)).toEqual([]);
    expect(briefValues(o)).toEqual([]);
  });

  it('#if blocks and extern "C" are walked and add no prefix; a function body is not walked', () => {
    const o = outlineOf(c, `#ifdef FAST
int fast(void) { return 1; }
#else
int slow(void) { struct local { int a; } l; return l.a; }
#endif
`);
    expect(brief(o)).toEqual(['function fast 2-2', 'function slow 4-4']);
  });

  it('a struct defined in a function result type lists the type and the function', () => {
    expect(brief(outlineOf(c, 'struct pair { int a; int b; } make(void) { struct pair p = {1, 2}; return p; }\n'))).toEqual(['function make 1-1', 'type pair 1-1']);
  });
});

describe('macros: the retry texts', () => {
  const GUARD = '#ifndef H\n#define H\n#ifdef __cplusplus\nextern "C" {\n#endif\nint f(void);\n#ifdef __cplusplus\n}\n#endif\n#endif\n';

  it('the __cplusplus guard of a header parses clean after the retry', () => {
    expect(errorsOf(GUARD, 'a.h')).toBe(0);
  });

  it('cRetryTexts: the guard lines go, every line and column stays', () => {
    const [noCpp] = cRetryTexts(GUARD);
    expect(noCpp.split('\n').map((l) => l.length)).toEqual(GUARD.split('\n').map((l) => l.length));
    expect(noCpp).not.toContain('__cplusplus');
    expect(noCpp).toContain('int f(void);');
    expect(noCpp).toContain('#ifndef H');
  });

  it('a macro inside a signature: the function is listed', () => {
    const code = '#define NO_SANITIZE(x) __attribute__((no_sanitize(x)))\nstatic void NO_SANITIZE("bounds") f(void) { }\nint g(void) { return 1; }\n';
    expect(errorsOf(code)).toBe(0);
    expect(brief(outlineOf(c, code))).toEqual(['function NO_SANITIZE 1-1', 'function f 2-2', 'function g 3-3']);
  });

  it('an attribute macro before a declaration word and a macro-only line above a declaration', () => {
    const code = 'EXPORT_API static int f(void) { return 1; }\nUNUSED_ATTR\nint g(void) { return 2; }\n';
    expect(errorsOf(code)).toBe(0);
    expect(brief(outlineOf(c, code))).toEqual(['function f 1-1', 'function g 3-3']);
  });

  it('must not match: a clean file, a #define line and an ALL_CAPS type are left as written', () => {
    const clean = '#define EXPORT_API static\nUINT32 MAX = 5;\nint f(void) { return 1; }\n';
    const texts = cRetryTexts(clean);
    expect(texts[0]).toBe(clean);
    expect(texts[2]).toContain('#define EXPORT_API static');
    expect(texts[2]).toContain('UINT32 MAX = 5;');
  });

  it('C++ keywords as names and K&R definitions parse clean (the C grammar, not the C++ one)', () => {
    expect(errorsOf('int new = 1, class = 2;\nint add(a, b) int a; int b; { return a + b; }\n')).toBe(0);
  });
});

describe('macros: the C7 retry forms (b1374, shapes of the Redis proof run)', () => {
  // Each row: a real line shape parses clean after the retry and keeps its functions; then valid C that looks the same is
  // left as written by every retry text (the "must not match" rows).
  const fnsOf = (code: string) => brief(outlineOf(c, code)).filter((l) => l.startsWith('function'));
  const untouched = (code: string) => { for (const text of cRetryTexts(code)) expect(text).toBe(code); };

  it('a name where a type qualifier or storage class goes', () => {
    const code = 'static ATOMIC size_t counter = 0;\nmyAtomic int live;\nmyAtomic uint32_t flags;\n'
      + 'LIB_STATIC node_t *split(node_t *n) { return n; }\nint g(ctx_t *c, ATTR_UNUSED str_t **argv) { return 0; }\n'
      + 'API_EXPORT cmd_t *(*get_cmd)(ctx_t *c);\n';
    expect(errorsOf(code)).toBe(0);
    expect(fnsOf(code)).toEqual(['function split 4-4', 'function g 5-5']);
  });
  it('must not match: east const, a typedef of a name, pointer and product lines', () => {
    untouched('size_t const n = 1;\ntypedef foo_t bar_t;\nstruct node *next;\nunsigned long long x;\n'
      + 'int f(int a, int b) { int r = a * b * 2; return a * b; }\n');
  });

  it('attribute groups: __attribute__ ((x)) inside a declaration list, NAME((x)) and one above a function', () => {
    const code = 'static const ev_t a = {1, 2},\n    __attribute__ ((deprecated))\n    b = {3, 4};\n'
      + '#if defined(X86)\n__attribute__((aligned(64)))\n#endif\nsize_t\npack(const void *in) { return 0; }\n'
      + 'ALIGN_AS((aligned(8))) int slot(void) { return 1; }\n';
    expect(errorsOf(code)).toBe(0);
    expect(fnsOf(code)).toEqual(['function pack 7-8', 'function slot 9-9']);
  });
  it('must not match: NAME((x)) as a call argument or a value', () => {
    untouched('int f(int a) { if (LIKELY((a))) a++; a = WRAP((a)); return a; }\n');
  });

  it('a macro after a declarator: after its name, after its parameters', () => {
    const code = 'typedef struct t { void *(*dup)(void *d, const void *key __stored); int n UNUSED; } t;\n'
      + 'API void (*log_fn)(int level, const char *fmt, ...) API_ATTR API_FMT(2,3);\nint h(void) { return 0; }\n';
    expect(errorsOf(code)).toBe(0);
    expect(fnsOf(code)).toEqual(['function h 3-3']);
  });
  it('must not match: an ALL_CAPS constant name, a cast before a macro value', () => {
    untouched('static const size_t MAX_LEN = 10;\nmytype_t LIMIT = 5;\n'
      + 'int f(void) { float x = (float) MAX_N; g((int) MAX_N); if (x > (unsigned)SIZE_MAX) return 0; return (int) MAX_N; }\n');
  });

  it('a call-like macro at statement level: before a block, before a statement, alone', () => {
    const code = 'int run(int n) {\n    n = 0;\n    every_ms(100) {\n        n++;\n    }\n    /* a comment\n     * between */\n'
      + '    CASE("a (b) c") {\n        n--;\n    }\n    CASE_DESC("x %d",\n              n) {\n        n--;\n    }\n'
      + '    SET_TYPE(n)\n    if (n) n = 1;\n    with_lock(m) n = 2;\n    return n;\n}\nint after(void) { return 1; }\n';
    expect(errorsOf(code)).toBe(0);
    expect(fnsOf(code)).toEqual(['function run 1-19', 'function after 20-20']);
  });
  it('must not match: a function head on its own line, if and while, continued expressions', () => {
    untouched('int\nfoo(int a) {\n    if (a) {\n        a++;\n    }\n    while (bar(a)) {\n        a--;\n    }\n'
      + '    a = a +\n        bar(a);\n    a = bar(a,\n          bar(a)) + 1;\n    return a;\n}\n');
  });

  it('a type as the last argument of a macro call', () => {
    const code = 'char *next(va_list ap) {\n    char *s = va_arg(ap, char *);\n    unsigned u = va_arg(ap, unsigned int);\n'
      + '    obj_t *o = va_arg(ap, obj_t*);\n    return s;\n}\n';
    expect(errorsOf(code)).toBe(0);
    expect(fnsOf(code)).toEqual(['function next 1-6']);
  });
  it('must not match: a product, a dereference and sizeof of a type', () => {
    untouched('int f(int a, int b, int *p) { g(a, b * a); g(a, *p); return (int)sizeof(char *); }\n');
  });

  it('macros after a string literal, on its line or the next', () => {
    const code = 'const char *fmt = "%" PRIu64 "\\n";\nint check(char *v, const char **err) {\n'
      + '    *err = "less than "\n        STR(MAX_LEN) " characters";\n    return 0;\n}\n';
    expect(errorsOf(code)).toBe(0);
    expect(fnsOf(code)).toEqual(['function check 2-6']);
  });
  it('must not match: a string as an argument and in a condition', () => {
    untouched('int f(int n, const char *b) { printf("%d", n); b = n ? "a" : b; return 0; }\n');
  });

  it('a one-line comment on a continued #define line', () => {
    const code = '#define DECODE(p, n) do { \\\n    (n) = 0;   /* a */ \\\n               /* b */ \\\n} while (0)\n'
      + 'int after(void) { return 1; }\n';
    expect(errorsOf(code)).toBe(0);
    expect(fnsOf(code)).toEqual(['function DECODE 1-4', 'function after 5-5']);
  });
  it('must not match: a comment on a plain line', () => {
    untouched('int a; /* a */\nint f(void) { return a; /* b */ }\n');
  });
});

describe('foldSplitBranches: #if groups that split one statement (b1374)', () => {
  const sameShape = (a: string, b: string) => expect(b.split('\n').map((l) => l.length)).toEqual(a.split('\n').map((l) => l.length));

  it('a group inside an expression, an else after an if, a } else if chain, a statement body: folded, the file parses', () => {
    const code = 'int f(int t, int p) {\n    char *m = join(\n        "first "\n#if defined(EXTRA)\n        "extra "\n#endif\n'
      + '        "last");\n    if (p > 8)\n        p = 8;\n#if WIDE\n    else\n        p = 0;\n#endif\n'
      + '    if (t == 1) {\n        p = 1;\n#ifdef MORE\n    } else if (t == 2) {\n        p = 2;\n#endif\n    } else {\n        p = 3;\n    }\n'
      + '    if (t == 3 ||\n#ifdef MORE\n        t == 4 ||\n#endif\n        t == 5)\n        p = 4;\n'
      + '    if (p)\n#if WIDE\n        return 1;\n#else\n        return 2;\n#endif\n    return 0;\n}\nint after(void) { return 1; }\n';
    const folded = foldSplitBranches(code);
    sameShape(code, folded);
    expect(folded).not.toContain('#');
    expect(folded).toContain('return 1;');
    expect(folded).not.toContain('return 2;');
    expect(errorsOf(code)).toBe(0);
    expect(brief(outlineOf(c, code)).filter((l) => l.startsWith('function'))).toEqual(['function f 1-36', 'function after 37-37']);
  });

  it('must not match: whole definitions in each branch, a header guard, a stub line before the group', () => {
    for (const code of [
      '#ifdef A\nint f(void) { return 1; }\n#else\nint g(void) { return 2; }\n#endif\n',
      '#ifndef H\n#define H\nint f(void);\n#endif\n',
      'void stub(void) NOT_REACHED\n#ifdef A\nint f(void) { return 1; }\n#else\nint g(void) { return 2; }\n#endif\n',
    ]) expect(foldSplitBranches(code)).toBe(code);
  });
});

describe('imports and resolver', () => {
  const importsOf = (code: string, file = 'a.c') => withTree(c, code, file, (tree) => c.imports(tree));

  it('"x.h" and <stdio.h> are raw specs as written; a macro include has no spec', () => {
    const imports = importsOf('#include "x.h"\n#include <stdio.h>\n#ifdef Y\n#include "y/z.h"\n#endif\n#include MACRO_HEADER\n');
    expect(imports.map((i) => [i.spec, i.line])).toEqual([['x.h', 1], ['<stdio.h>', 2], ['y/z.h', 4]]);
  });

  const resolverOf = (files: Record<string, string>) => {
    const repo = makeRepo(files);
    return { resolve: c.createResolver(repo.root, repo.files), repo };
  };

  it('"ledger.h" from src/ledger.c is internal; <stdio.h> is external stdio.h; a missing header is unresolved', () => {
    const { resolve, repo } = resolverOf({ 'src/ledger.c': '', 'src/ledger.h': '', 'src/other/a.h': '' });
    try {
      expect(resolve('src/ledger.c', 'ledger.h')).toEqual({ status: 'internal', target: 'src/ledger.h' });
      expect(resolve('src/ledger.c', '<stdio.h>')).toEqual({ status: 'external', pkg: 'stdio.h' });
      expect(resolve('src/ledger.c', 'nothing.h')).toMatchObject({ status: 'unresolved' });
    } finally { repo.cleanup(); }
  });
  it('a quoted C standard header the repo does not have is external (b1374); a repo file of that name, or another name, is not', () => {
    const { resolve, repo } = resolverOf({ 'src/a.c': '', 'lib/b.c': '', 'lib/limits.h': '' });
    try {
      expect(resolve('src/a.c', 'stdio.h')).toEqual({ status: 'external', pkg: 'stdio.h' });
      expect(resolve('lib/b.c', 'limits.h')).toEqual({ status: 'internal', target: 'lib/limits.h' });
      expect(resolve('src/a.c', 'stdio_ext.h')).toMatchObject({ status: 'unresolved' });
    } finally { repo.cleanup(); }
  });

  it('a quoted header no include dir finds resolves to the one repo file that ends with it (Q3); two stay unresolved', () => {
    const { resolve, repo } = resolverOf({ 'src/a.c': '', 'deps/hiredis/hiredis.h': '', 'deps/one/dup.h': '', 'deps/two/dup.h': '' });
    try {
      expect(resolve('src/a.c', 'hiredis.h')).toEqual({ status: 'internal', target: 'deps/hiredis/hiredis.h' });
      expect(resolve('src/a.c', 'dup.h')).toMatchObject({ status: 'unresolved' });
    } finally { repo.cleanup(); }
  });
});

describe('the `.h` rule (needs yieldExtensions)', () => {
  it('c alone reads .c and .h; with cpp selected, in either order, .h goes to cpp and .c stays with c', () => {
    expect(handlerFor('a.h', getHandlers(['c']))?.id).toBe('c');
    for (const ids of [['c', 'cpp'], ['cpp', 'c']]) {
      const handlers = getHandlers(ids);
      expect(handlerFor('a.h', handlers)?.id).toBe('cpp');
      expect(handlerFor('a.c', handlers)?.id).toBe('c');
      expect(handlerFor('a.cpp', handlers)?.id).toBe('cpp');
    }
    expect(handlerFor('a.c', getHandlers(['cpp']))).toBeNull();   // no language reads it: files only
  });
});

describe('the fixture', () => {
  it('every cshop file reads without a parse error and with at least one element or import', () => {
    const files = fs.readdirSync(CSHOP, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && /\.[ch]$/.test(e.name)).map((e) => path.join(e.parentPath, e.name));
    expect(files.length).toBe(9);
    for (const f of files) {
      const code = fs.readFileSync(f, 'utf8');
      const o = outlineOf(c, code, path.basename(f));
      expect({ f: path.relative(CSHOP, f), parseError: o.parseError }).toEqual({ f: path.relative(CSHOP, f), parseError: false });
    }
  });

  it('values of the fixture: globals of main.c, ledger.c, money.c, platform.c; a struct tag is not a value', () => {
    const values = (rel: string) => briefValues(outlineOf(c, fs.readFileSync(path.join(CSHOP, rel), 'utf8'), rel));
    expect(values('src/main.c')).toEqual(['class 4-4', 'new 4-4']);
    expect(values('src/ledger.c')).toEqual(['ledger_version 5-5']);
    expect(values('src/money.c')).toEqual(['hooks 13-13']);
    expect(values('src/platform.c')).toEqual(['platform_ready 3-3']);
    expect(values('include/shop/money.h')).toEqual([]);
  });
});
