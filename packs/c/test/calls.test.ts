import * as fs from 'fs';
import * as path from 'path';
import { runSnapshot } from '../../../src/pipeline';
import { callIndex } from '../../../src/callGraph/callResolve';
import type { CallSite } from '../../../src/callGraph/callResolve';
import type { FileCalls, Snapshot } from '../../../src/types';
import { CSHOP, PACK, loadC, makeRepo, outlineOf, withTree } from './helpers';

// b1366 (C4): C calls and the function-name answers. The judge (callGraph/callResolve.ts) is unchanged; the verdict table runs the
// cshop fixture (the include cases of C3) and small scratch repos for the rules the fixture has no case for. Every rule has a
// "must not match" row: the call that looks like it and must stay unresolved (or not be a call at all).

let c: Awaited<ReturnType<typeof loadC>>;
beforeAll(async () => { c = await loadC(); });

interface Scan { snapshot: Snapshot; sites: CallSite[] }
function scan(root: string, languages = ['c']): Scan {
  const snapshot = runSnapshot({ repo: root, write: false, quiet: true, collectCalls: true, config: { languages, ignore: ['.none'] } });
  return { snapshot, sites: callIndex(snapshot).sites };
}
const verdictText = (s: CallSite): string => (s.verdict.kind === 'edge' ? `edge ${s.verdict.file}#${s.verdict.name}` : s.verdict.kind);
const sitesOf = (s: Scan, file: string, caller: string, callee: string | null): CallSite[] =>
  s.sites.filter((x) => x.file === file && x.caller === caller && x.callee === callee);
const fileCalls = (s: Scan, file: string): FileCalls => s.snapshot.calls!.find((x) => x.file === file)!;

describe('cshop: the verdict table', () => {
  let shop: Scan;
  beforeAll(() => { shop = scan(CSHOP); });

  const MAIN = 'src/main.c';
  const LEDGER = 'src/ledger.c';
  const MONEY = 'src/money.c';
  const MONEY_H = 'include/shop/money.h';
  const MINILIB = 'deps/minilib/minilib.c';

  it.each([
    // a name declared in a header of the unit, defined in the .c that includes that header (the linker's rule)
    ['a prototype of ledger.h, defined in ledger.c', MAIN, 'main', 'ledger_open', 0, `edge ${LEDGER}#ledger_open`],
    ['the same, called twice: each call has the verdict', MAIN, 'main', 'ledger_post', 1, `edge ${LEDGER}#ledger_post`],
    ['a function of the file', MAIN, 'main', 'report', 0, `edge ${MAIN}#report`],
    ['a prototype of a header the caller includes through another header', MAIN, 'report', 'ledger_total', 0, `edge ${LEDGER}#ledger_total`],
    ['a static inline function of a header in the unit', MAIN, 'report', 'money_cents', 0, `edge ${MONEY_H}#money_cents`],
    ['a static function of the file', LEDGER, 'ledger_post', 'entry_new', 0, `edge ${LEDGER}#entry_new`],
    ['a prototype whose definition is not in a file of the same stem', LEDGER, 'ledger_total', 'money_add', 0, `edge ${MONEY}#money_add`],
    ['a function of a vendored library, declared by its own header', LEDGER, 'ledger_close', 'minilib_reset', 0, `edge ${MINILIB}#minilib_reset`],
    ['a static function of the file, called by another function of it', MONEY, 'money_make', 'clamp', 0, `edge ${MONEY}#clamp`],
    ['a function of the file defined before its use', MONEY, 'money_add', 'money_make', 0, `edge ${MONEY}#money_make`],
    ['a static function of an included .c file', 'src/platform.c', 'platform_init', 'unix_setup', 0, 'edge src/platform_unix.c#unix_setup'],
    // the same name in two files
    ['the vendored same name: the caller includes only the shop header', MAIN, 'main', 'money_make', 0, `edge ${MONEY}#money_make`],
    ['the same name when the caller includes both headers: ambiguous, never a guess', LEDGER, 'ledger_total', 'money_make', 0, 'unresolved'],
    // the C library
    ['a C library function', MAIN, 'report', 'printf', 0, 'external'],
    ['a C library function in a static function', LEDGER, 'entry_new', 'malloc', 0, 'external'],
    ['a C library function of a macro-retried file', MONEY, 'money_dump', 'printf', 0, 'external'],
  ])('%s', (_label, file, caller, callee, nth, verdict) => {
    const found = sitesOf(shop, file, caller, callee)[nth];
    expect(found).toBeDefined();
    expect(verdictText(found)).toBe(verdict);
  });

  it('a call through a struct field has no callee and stays unresolved', () => {
    const [site] = sitesOf(shop, MONEY, 'money_add', null);
    expect(site).toBeDefined();
    expect(verdictText(site)).toBe('unresolved');
  });

  it('the vendored copy never receives the shop call, nor the shop the library call', () => {
    expect(shop.sites.filter((s) => s.verdict.kind === 'edge' && s.verdict.file === MINILIB && s.verdict.name === 'money_make')).toEqual([]);
  });

  it('every site of the fixture is listed: no extra, no missing', () => {
    expect(shop.sites.map((s) => `${s.file} ${s.caller} ${s.callee} ${verdictText(s)}`).sort()).toEqual([
      `src/ledger.c ledger_close free external`,
      `src/ledger.c ledger_close free external`,
      `src/ledger.c ledger_close minilib_reset edge ${MINILIB}#minilib_reset`,
      `src/ledger.c ledger_open calloc external`,
      `src/ledger.c ledger_post entry_new edge ${LEDGER}#entry_new`,
      `src/ledger.c ledger_total money_add edge ${MONEY}#money_add`,
      `src/ledger.c ledger_total money_make unresolved`,
      `src/ledger.c entry_new malloc external`,
      `src/main.c main ledger_close edge ${LEDGER}#ledger_close`,
      `src/main.c main ledger_open edge ${LEDGER}#ledger_open`,
      `src/main.c main ledger_post edge ${LEDGER}#ledger_post`,
      `src/main.c main ledger_post edge ${LEDGER}#ledger_post`,
      `src/main.c main money_make edge ${MONEY}#money_make`,
      `src/main.c main money_make edge ${MONEY}#money_make`,
      `src/main.c main report edge ${MAIN}#report`,
      `src/main.c report ledger_total edge ${LEDGER}#ledger_total`,
      `src/main.c report money_cents edge ${MONEY_H}#money_cents`,
      `src/main.c report printf external`,
      `src/money.c money_add null unresolved`,
      `src/money.c money_add money_make edge ${MONEY}#money_make`,
      `src/money.c money_compare money_dump edge ${MONEY}#money_dump`,
      `src/money.c money_dump printf external`,
      `src/money.c money_make clamp edge ${MONEY}#clamp`,
      `src/money.c money_make strncpy external`,
      `src/platform.c platform_init unix_setup edge src/platform_unix.c#unix_setup`,
    ].sort());
  });

  it('at is the line and column of the called name; the binding is `fn f`, asked from the resolver (byResolver)', () => {
    const text = fs.readFileSync(path.join(CSHOP, MAIN), 'utf8').split('\n');
    const line = text.findIndex((l) => l.includes('ledger_open()')) + 1;
    expect(sitesOf(shop, MAIN, 'main', 'ledger_open')[0].at).toEqual({ line, column: text[line - 1].indexOf('ledger_open') + 1 });
    const bindings = fileCalls(shop, MAIN).bindings.map((b) => `${b.local}@${b.spec}>${b.target ?? (b.external ? 'ext' : '-')}${b.byResolver ? ' byResolver' : ''}`);
    expect(bindings).toEqual(expect.arrayContaining([`ledger_open@fn ledger_open>${LEDGER} byResolver`, 'printf@fn printf>ext byResolver']));
    expect(bindings.some((b) => b.startsWith('report@'))).toBe(false);   // defined in the file: no question for the resolver
  });
});

describe('scratch repos: one rule each, with its "must not match" row', () => {
  let cleanups: (() => void)[] = [];
  afterEach(() => { cleanups.forEach((f) => f()); cleanups = []; });
  function run(files: Record<string, string>): Scan {
    const repo = makeRepo(files);
    cleanups.push(repo.cleanup);
    return scan(repo.root);
  }
  const verdicts = (s: Scan, file: string, callee: string | null): string[] => s.sites.filter((x) => x.file === file && x.callee === callee).map(verdictText);

  it('rule 2: the definition is the file that includes the declaring header; a file of the same name that does not is not it', () => {
    const s = run({
      'a.h': 'int add(int x, int y);\n',
      'a.c': '#include "a.h"\nint add(int x, int y) { return x + y; }\n',
      'b.c': 'int add(int x, int y) { return x - y; }\n',          // the same name, no include of a.h: another function
      'main.c': '#include "a.h"\nint main(void) { return add(1, 2); }\n',
    });
    expect(verdicts(s, 'main.c', 'add')).toEqual(['edge a.c#add']);
  });

  it('rule 2: no include of the header means no declaration: implicit declarations stay unresolved', () => {
    const s = run({
      'a.h': 'int add(int x, int y);\n',
      'a.c': '#include "a.h"\nint add(int x, int y) { return x + y; }\n',
      'other.c': 'int other(void) { return add(1, 2); }\n',
    });
    expect(verdicts(s, 'other.c', 'add')).toEqual(['unresolved']);
  });

  it('rule 2: a declaring header whose definition does not include it, and two files that do, are unresolved', () => {
    const s = run({
      'x.h': 'int sub(int x);\nint dup(int x);\n',
      'sub.c': 'int sub(int x) { return x - 1; }\n',                      // defined, but never includes x.h
      'dup1.c': '#include "x.h"\nint dup(int x) { return x; }\n',
      'dup2.c': '#include "x.h"\nint dup(int x) { return x + 1; }\n',
      'main.c': '#include "x.h"\nint main(void) { return sub(1) + dup(2); }\n',
    });
    expect(verdicts(s, 'main.c', 'sub')).toEqual(['unresolved']);
    expect(verdicts(s, 'main.c', 'dup')).toEqual(['unresolved']);
  });

  it('rule 2: the definition reaches the header through other headers', () => {
    const s = run({
      'api.h': 'int api(void);\n',
      'impl.h': '#include "api.h"\n',
      'api.c': '#include "impl.h"\nint api(void) { return 1; }\n',
      'main.c': '#include "api.h"\nint main(void) { return api(); }\n',
    });
    expect(verdicts(s, 'main.c', 'api')).toEqual(['edge api.c#api']);
  });

  it('rule 1: a static function of a .c file is seen only by the files that include it', () => {
    const s = run({
      'money.c': 'static int clamp(int v) { return v; }\nint money(int v) { return clamp(v); }\n',
      'ledger.c': 'int ledger(int v) { return clamp(v); }\n',          // no include of money.c
      'user.c': '#include "money.c"\nint user(int v) { return clamp(v); }\n',
    });
    expect(verdicts(s, 'ledger.c', 'clamp')).toEqual(['unresolved']);
    expect(verdicts(s, 'user.c', 'clamp')).toEqual(['edge money.c#clamp']);
  });

  it('rule 1: a static of the file wins over a function of the same name elsewhere', () => {
    const s = run({
      'h.h': 'int f(void);\n',
      'f.c': '#include "h.h"\nint f(void) { return 1; }\n',
      'main.c': '#include "h.h"\nstatic int f(int x) { return x; }\nint main(void) { return f(1); }\n',
    });
    expect(verdicts(s, 'main.c', 'f')).toEqual(['edge main.c#f']);
  });

  it('rule 1: two definitions in the unit are ambiguous', () => {
    const s = run({
      'one.c': 'static int f(void) { return 1; }\n',
      'two.c': 'static int f(void) { return 2; }\n',
      'main.c': '#include "one.c"\n#include "two.c"\nint main(void) { return f(); }\n',
    });
    expect(verdicts(s, 'main.c', 'f')).toEqual(['unresolved']);
  });

  it('rule 3: a C library name no file defines is external; one the repo defines (and the caller does not see) is not', () => {
    const s = run({
      'util.c': 'int abs(int x) { return x < 0 ? -x : x; }\n',
      'main.c': 'int main(void) { return abs(-1); }\n',
    });
    expect(verdicts(s, 'main.c', 'abs')).toEqual(['unresolved']);
    const t = run({ 'main.c': '#include <stdlib.h>\nint main(void) { return abs(-1); }\n' });
    expect(verdicts(t, 'main.c', 'abs')).toEqual(['external']);
  });
  it('rule 3: the POSIX string functions are external (b1374); a repo that defines one with its header keeps its own', () => {
    const s = run({ 'main.c': '#include <strings.h>\n#include <string.h>\n'
      + 'int main(int n, char **v) { char *d = strdup(v[0]); strlcpy(d, v[1], 4); return strcasecmp(d, v[1]) + strncasecmp(d, "a", 1); }\n' });
    for (const name of ['strdup', 'strlcpy', 'strcasecmp', 'strncasecmp']) expect(verdicts(s, 'main.c', name)).toEqual(['external']);
    const t = run({
      'compat.h': 'char *strdup(const char *s);\n',
      'compat.c': '#include "compat.h"\nchar *strdup(const char *s) { return (char *)s; }\n',
      'main.c': '#include "compat.h"\nint main(int n, char **v) { return strdup(v[0]) != 0; }\n',
    });
    expect(verdicts(t, 'main.c', 'strdup')).toEqual(['edge compat.c#strdup']);
  });

  it('rule 4: a name only a missing header could declare is unresolved; so is a name no file knows', () => {
    const s = run({ 'main.c': '#include "nothing.h"\nint main(void) { return ghost(1) + nobody(2); }\n' });
    expect(verdicts(s, 'main.c', 'ghost')).toEqual(['unresolved']);
    expect(verdicts(s, 'main.c', 'nobody')).toEqual(['unresolved']);
  });

  it('a parameter or a local that names a function pointer is no call of the global function of that name', () => {
    const s = run({
      'cb.h': 'int cb(int x);\n',
      'cb.c': '#include "cb.h"\nint cb(int x) { return x; }\n',
      'main.c': [
        '#include "cb.h"',
        'int viaParam(int (*cb)(int)) { return cb(1); }',
        'int viaLocal(void) { int (*cb)(int) = 0; return cb(2); }',
        'int viaGlobal(void) { return cb(3); }',
        'int viaOther(int n) { return cb(n); }',
        'int viaPrototype(void) { int cb(int); return cb(4); }',
        '',
      ].join('\n'),
    });
    const of = (caller: string): string[] => s.sites.filter((x) => x.file === 'main.c' && x.caller === caller).map((x) => `${x.callee} ${verdictText(x)}`);
    expect(of('viaParam')).toEqual(['null unresolved']);
    expect(of('viaLocal')).toEqual(['null unresolved']);
    expect(of('viaGlobal')).toEqual(['cb edge cb.c#cb']);
    expect(of('viaOther')).toEqual(['cb edge cb.c#cb']);
    expect(of('viaPrototype')).toEqual(['cb edge cb.c#cb']);   // a block-scope prototype names the function itself
  });

  it('calls through a field, a pointer or a table have no callee', () => {
    const s = run({
      'main.c': [
        'struct ops { int (*run)(int); };',
        'int go(struct ops *o, struct ops p, int (*fp)(int), int (*fns[2])(int), int i) {',
        '  return o->run(1) + p.run(2) + (*fp)(3) + fns[i](4);',
        '}',
        '',
      ].join('\n'),
    });
    expect(s.sites.map((x) => `${x.callee} ${verdictText(x)}`)).toEqual(['null unresolved', 'null unresolved', 'null unresolved', 'null unresolved']);
  });

  it('ALL_CAPS macro invocations and the operator-like names are no calls at all', () => {
    const s = run({
      'main.c': [
        '#include <stddef.h>',
        '#include <stdarg.h>',
        '#include <assert.h>',
        '#define ASSERT(x) assert(x)',
        'struct s { int a; };',
        'int f(int x, ...) {',
        '  va_list ap; va_start(ap, x); int y = va_arg(ap, int); va_end(ap);',
        '  ASSERT(x > 0);',
        '  assert(y);',
        '  return (int)sizeof(struct s) + (int)offsetof(struct s, a) + g(x);',
        '}',
        'int g(int x) { return x; }',
        '',
      ].join('\n'),
    });
    expect(s.sites.map((x) => `${x.callee} ${verdictText(x)}`)).toEqual(['g edge main.c#g']);
  });

  it('a lower-case function-like macro is an element of the file that defines it, and only a file that sees it reaches it', () => {
    const s = run({
      'z.h': '#define zfree(p) free(p)\nint keep(void);\n',
      'a.c': '#include "z.h"\nvoid a(void *p) { zfree(p); }\n',
      'b.c': 'void b(void *p) { zfree(p); }\n',                      // no include of z.h
      'z.c': '#include "z.h"\nint keep(void) { return 1; }\n',
    });
    expect(verdicts(s, 'a.c', 'zfree')).toEqual(['edge z.h#zfree']);
    expect(verdicts(s, 'b.c', 'zfree')).toEqual(['unresolved']);
    expect(s.sites.filter((x) => x.file === 'z.h' || x.file === 'z.c')).toEqual([]);   // the macro body is text: no call inside it
  });

  it('a non-static `inline` header function is private to each unit: it is not a linker definition', () => {
    const s = run({
      'h.h': 'inline int twice(int x) { return x * 2; }\n',
      'a.c': '#include "h.h"\nint a(int x) { return twice(x); }\n',
      'b.c': 'int b(int x) { return twice(x); }\n',
    });
    expect(verdicts(s, 'a.c', 'twice')).toEqual(['edge h.h#twice']);
    expect(verdicts(s, 'b.c', 'twice')).toEqual(['unresolved']);
  });

  it('an include cycle does not loop; a header that declares and a .c that defines still meet', () => {
    const s = run({
      'a.h': '#include "b.h"\nint fa(void);\n',
      'b.h': '#include "a.h"\nint fb(void);\n',
      'a.c': '#include "a.h"\nint fa(void) { return fb(); }\nint fb(void) { return 1; }\n',
    });
    expect(verdicts(s, 'a.c', 'fb')).toEqual(['edge a.c#fb']);
  });
});

describe('scanCDefs: what a file defines and declares', () => {
  const facts = (code: string) => withTree(c, code, 'a.c', (tree) => (c as unknown as { resolverFacts(t: unknown, o: unknown): unknown }).resolverFacts(tree, c.outline(tree, 'a.c', code)));

  it('defs carry linkage and macros; decls are the prototypes that are no static and no local', () => {
    const code = [
      'int pub(void) { return 1; }',
      'static int priv(void) { return 2; }',
      'inline int inl(void) { return 3; }',
      'extern inline int ext(void) { return 4; }',
      '#define mac(x) (x)',
      'int proto(int);',
      'extern int far_away(void);',
      'static int hidden(void);',
      'int (*fp)(int);',
      'struct s *make(void);',
      'int user(void) { int local_proto(int); return local_proto(1); }',
      '',
    ].join('\n');
    expect(facts(code)).toEqual({
      lang: 'c',
      defs: [
        { name: 'pub', kind: 'function', isStatic: false, line: 1 },
        { name: 'priv', kind: 'function', isStatic: true, line: 2 },
        { name: 'inl', kind: 'function', isStatic: true, line: 3 },
        { name: 'ext', kind: 'function', isStatic: false, line: 4 },
        { name: 'mac', kind: 'macro', isStatic: true, line: 5 },
        { name: 'user', kind: 'function', isStatic: false, line: 11 },
      ],
      decls: ['far_away', 'make', 'proto'],
    });
  });

  it('the facts are plain JSON data (they are kept in the parse cache)', () => {
    const f = facts('int a(void) { return 1; }\nint b(int);\n');
    expect(JSON.parse(JSON.stringify(f))).toEqual(f);
    expect(outlineOf(c, 'int a(void) { return 1; }\n').elements.map((e) => e.name)).toEqual(['a']);
  });
});

describe('a mixed project: `.h` is read by C++, the C file by C', () => {
  const MIXED = path.join(PACK, 'test', 'inputs', 'mixed');
  let mixed: Scan;
  beforeAll(() => { mixed = scan(MIXED, ['c', 'cpp']); });

  it('lib.h is read by cpp, lib.c by c', () => {
    expect((mixed.snapshot.imports ?? []).filter((i) => i.file.startsWith('lib') || i.file === 'app.cpp').map((i) => `${i.file} ${i.language}`).sort())
      .toEqual(['app.cpp cpp', 'lib.c c', 'lib.h cpp']);
  });

  it('the C call in lib.c reaches the function of lib.h (the C resolver parsed the header itself)', () => {
    expect(sitesOf(mixed, 'lib.c', 'lib_open', 'twice').map(verdictText)).toEqual(['edge lib.h#twice']);
  });

  it('the C++ call in app.cpp reaches the same function; the C++ resolver took no C facts', () => {
    expect(sitesOf(mixed, 'app.cpp', 'run', 'twice').map(verdictText)).toEqual(['edge lib.h#twice']);
    // a C++ call to a C function of lib.c stays unresolved: the C++ answers know no `.c` implementation
    expect(sitesOf(mixed, 'app.cpp', 'run', 'lib_open').map(verdictText)).toEqual(['unresolved']);
  });
});
