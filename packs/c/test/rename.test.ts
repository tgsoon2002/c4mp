import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { runCodeRename } from '../../../src/services/codeRename';
import { loadC, makeRepo } from './helpers';

// b1381: `edit rename` of a C function: the name sits inside the declarator, and the prototypes that declare it follow.
const CLI = { languages: ['typescript', 'c'] };
const FILES: Record<string, string> = {
  'include/num.h': '#ifndef NUM_H\n#define NUM_H\ntypedef int num_t;\nint helper(int a);\nnum_t *typed(void);\n#define SQR(x) ((x) * (x))\n#endif\n',
  'src/num.c': '#include "../include/num.h"\nstatic int local(int a);\nint helper(int a) { return local(a); }\nstatic int local(int a) { return SQR(a); }\nnum_t *typed(void) { static num_t v; return &v; }\n',
  'src/main.c': '#include "../include/num.h"\nint main(void) {\n  int (*cb)(int) = 0;\n  return helper(1) + *typed() + (cb != 0);\n}\n',
  // another `helper`, declared by its own header: must not be touched
  'vendor/v.h': 'int helper(int a, int b);\n',
  'vendor/v.c': '#include "v.h"\nint helper(int a, int b) { return a + b; }\n',
};

const roots: (() => void)[] = [];
beforeAll(async () => { await loadC(); });
afterEach(() => { for (const c of roots.splice(0)) c(); });

function scene() {
  const repo = makeRepo(FILES);
  roots.push(repo.cleanup);
  return { root: repo.root, text: (rel: string) => fs.readFileSync(path.join(repo.root, rel), 'utf8') };
}

/** `cc -fsyntax-only` over the .c files under src/; skipped on a machine without a C compiler. */
function compiles(root: string): void {
  const r = spawnSync('cc', ['-fsyntax-only', '-Werror=implicit-function-declaration', 'src/num.c', 'src/main.c'], { cwd: root, encoding: 'utf8' });
  if (r.error) return;
  expect(r.stderr).toBe('');
}

describe('edit rename of a C function (b1381)', () => {
  const cases: [string, string, string, string[]][] = [
    ['a function with a header prototype', 'src/num.c#helper', 'helper', ['include/num.h', 'src/main.c', 'src/num.c']],
    ['a pointer result', 'src/num.c#typed', 'typed', ['include/num.h', 'src/main.c', 'src/num.c']],
    ['a static function with a forward declaration', 'src/num.c#local', 'local', ['src/num.c']],
  ];

  it.each(cases)('%s', (_label, target, old, touched) => {
    const s = scene();
    const done = runCodeRename(s.root, CLI, { target, newName: 'zz_new', allMatches: false }, { yes: true });
    expect(done.error).toBeNull();
    expect(done.files.map((f) => f.file)).toEqual(touched);
    const word = new RegExp(`\\b${old}\\b`);
    for (const f of touched) expect(s.text(f)).not.toMatch(word);
    expect(s.text('vendor/v.h')).toBe(FILES['vendor/v.h']);   // must not match: another function of the name
    expect(s.text('vendor/v.c')).toBe(FILES['vendor/v.c']);
    expect(s.text('src/main.c')).toContain('int (*cb)(int)');
    compiles(s.root);
  });

  it('a function-like macro is refused: an ALL_CAPS invocation is no call site, so its uses are not known', () => {
    const s = scene();
    const done = runCodeRename(s.root, CLI, { target: 'include/num.h#SQR', newName: 'zz_new', allMatches: false }, { yes: true });
    expect(done.error).toMatchObject({ code: 'invalid' });
    expect(s.text('include/num.h')).toBe(FILES['include/num.h']);
  });

  it('must not match: a function pointer variable of the same name is no prototype', () => {
    const s = scene();
    fs.appendFileSync(path.join(s.root, 'src/main.c'), 'int (*helper_ptr)(int);\nvoid other(void) { int (*local)(int) = 0; (void)local; }\n');
    const done = runCodeRename(s.root, CLI, { target: 'src/num.c#local', newName: 'zz_new', allMatches: false }, { yes: true });
    expect(done.error).toBeNull();
    expect(s.text('src/main.c')).toContain('int (*local)(int)');
  });
});

// b1385: a C function passed as a value (`run(on)`, `callbacks[0] = on`, `&on`) has no call site; the rename renames
// those uses when nothing of the same name hides them, else it refuses and writes nothing.
const VALUE_FILES: Record<string, string> = {
  'include/ev.h': '#ifndef EV_H\n#define EV_H\nvoid on(int x);\nvoid run(void (*on)(int));\nstruct s { int on; };\n#endif\n',
  'src/ev.c': '#include "../include/ev.h"\nstatic int seen;\nvoid on(int x) { seen += x; }\nvoid run(void (*f)(int)) { f(1); }\n',
  'src/main.c': '#include "../include/ev.h"\nstatic void (*callbacks[2])(int);\n/* on: the handler */\n'
    + 'int main(void) {\n  struct s v = { .on = 1 };\n  on(2);\n  run(on);\n  callbacks[0] = on;\n  void (*p)(int) = &on;\n  p(v.on);\n  return 0;\n}\n',
  // passes it as a value only: no call, so not a caller in the graph
  'src/only.c': '#include "../include/ev.h"\nvoid wire(void) { run(on); }\n',
};

function valueScene(extra: Record<string, string> = {}) {
  const files = { ...VALUE_FILES, ...extra };
  const repo = makeRepo(files);
  roots.push(repo.cleanup);
  return { root: repo.root, files, text: (rel: string) => fs.readFileSync(path.join(repo.root, rel), 'utf8') };
}

/** `cc -Wall -Werror -fsyntax-only` over every .c file under src/; skipped on a machine without a C compiler. */
function compilesAll(root: string): void {
  const sources = fs.readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('.c')).map((f) => `src/${f}`);
  const r = spawnSync('cc', ['-Wall', '-Werror', '-fsyntax-only', ...sources], { cwd: root, encoding: 'utf8' });
  if (r.error) return;
  expect(r.stderr).toBe('');
}

describe('edit rename of a C function passed as a value (b1385)', () => {
  it('renames the value uses, also in a file that never calls it; fields, comments and a prototype parameter keep the name', () => {
    const s = valueScene();
    const done = runCodeRename(s.root, CLI, { target: 'src/ev.c#on', newName: 'on_event', allMatches: false }, { yes: true });
    expect(done.error).toBeNull();
    expect(s.text('src/main.c')).toContain('on_event(2);\n  run(on_event);\n  callbacks[0] = on_event;\n  void (*p)(int) = &on_event;');
    expect(s.text('src/main.c')).toContain('/* on: the handler */');
    expect(s.text('src/main.c')).toContain('.on = 1');
    expect(s.text('src/only.c')).toContain('run(on_event)');
    expect(s.text('include/ev.h')).toContain('void on_event(int x);\nvoid run(void (*on)(int));\nstruct s { int on; };');
    expect(done.renamed?.filter((r) => r.kind === 'use').map((r) => `${r.file}:${r.line}:${r.column}`)).toEqual(['src/main.c:7:7', 'src/main.c:8:18', 'src/main.c:9:21', 'src/only.c:2:23']);
    compilesAll(s.root);
  });

  const refusals: [string, Record<string, string>, RegExp][] = [
    ['a parameter of the name hides it in its function', { 'src/shadow.c': '#include "../include/ev.h"\nint twice(int on) { return on * 2; }\n' }, /src\/shadow\.c:2:28/],
    ['a local of the name hides it', { 'src/shadow.c': '#include "../include/ev.h"\nint g(void) { int on = 1; return on; }\n' }, /src\/shadow\.c:2:34/],
    ['a macro body names it', { 'src/macro.c': '#include "../include/ev.h"\n#define WIRE() run(on)\nvoid w(void) { WIRE(); }\n' }, /src\/macro\.c:2/],
  ];

  it.each(refusals)('refuses, nothing written: %s', (_label, extra, site) => {
    const s = valueScene(extra);
    const done = runCodeRename(s.root, CLI, { target: 'src/ev.c#on', newName: 'on_event', allMatches: false }, { yes: true });
    expect(done.error).toMatchObject({ code: 'invalid' });
    expect(done.error?.message).toMatch(site);
    expect(done.error?.message).toMatch(/nothing written/);
    for (const [rel, text] of Object.entries(s.files)) expect(s.text(rel)).toBe(text);
  });

  it('a header that only a value user includes: its prototype follows too', () => {
    const s = valueScene({
      'include/more.h': 'void on(int x);\n',
      'src/more.c': '#include "../include/ev.h"\n#include "../include/more.h"\nvoid wire2(void) { run(on); }\n',
    });
    const done = runCodeRename(s.root, CLI, { target: 'src/ev.c#on', newName: 'on_event', allMatches: false }, { yes: true });
    expect(done.error).toBeNull();
    expect(s.text('include/more.h')).toBe('void on_event(int x);\n');
    expect(s.text('src/more.c')).toContain('run(on_event)');
    compilesAll(s.root);
  });

  it('a language whose scopes are not read (C++) refuses a function passed as a value, nothing written', () => {
    const s = valueScene({ 'src/app.cpp': 'void on(int x) { (void)x; }\nvoid run(void (*f)(int)) { f(1); }\nint main() { on(1); run(on); return 0; }\n' });
    const done = runCodeRename(s.root, { languages: ['typescript', 'c', 'cpp'] }, { target: 'src/app.cpp#on', newName: 'on_event', allMatches: false }, { yes: true });
    expect(done.error).toMatchObject({ code: 'invalid' });
    expect(done.error?.message).toMatch(/src\/app\.cpp:3:25, .* in cpp yet/);
    expect(s.text('src/app.cpp')).toBe(s.files['src/app.cpp']);
  });

  it('must not match: a file that does not see the definition keeps its own on', () => {
    const s = valueScene({ 'other/own.c': 'static int on = 3;\nint get(void) { return on; }\n' });
    const done = runCodeRename(s.root, CLI, { target: 'src/ev.c#on', newName: 'on_event', allMatches: false }, { yes: true });
    expect(done.error).toBeNull();
    expect(s.text('other/own.c')).toBe(s.files['other/own.c']);
  });
});
