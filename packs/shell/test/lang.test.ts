import type { LanguageDescriptor } from '../../../src/languages/define';
import { handlerFor, getHandlers } from '../../../src/languages';
import { brief, briefValues, loadShell, makeRepo, outlineOf, withTree } from './helpers';

// b1370 (S1): what the Shell pack reads, construct by construct: outline, `source` imports, resolver. Every row of the
// spec 2.3 tables has a "must match" and a "must not match" case.

let sh: LanguageDescriptor;
beforeAll(async () => { sh = await loadShell(); });

describe('descriptor', () => {
  it('states the shell facts in one place', () => {
    expect(sh.id).toBe('shell');
    expect(sh.extensions).toEqual(['.sh', '.bash']);
    expect(sh.lineComment).toEqual(['#']);
    expect(sh.outlineTypes).toBe(false);
    expect(sh.testRunner).toEqual({ runners: [], unknown: 'shell tests (bats, shunit2) are not run by c4mp' });
    expect(sh.pack).toBe('@c4mp/lang-shell@0.1.0');
  });

  it('reads .sh and .bash, not zsh, ksh, bats, dot files or names with no extension', () => {
    const handlers = getHandlers(['shell']);
    for (const f of ['a.sh', 'lib/b.bash']) expect(handlerFor(f, handlers)?.id).toBe('shell');
    for (const f of ['a.zsh', 'a.ksh', 'a.bats', '.bashrc', '.envrc', 'bin/deploy']) expect(handlerFor(f, handlers)).toBeNull();
  });

  it('its smoke snippet parses without error and has the wanted nodes', () => {
    const s = sh.smoke[0];
    withTree(sh, s.snippet, 'smoke.sh', (tree) => {
      expect(tree.rootNode.hasError).toBe(false);
      for (const type of s.want) expect(tree.rootNode.descendantsOfType(type).length).toBeGreaterThan(0);
    });
  });

  it('rename rules: bash function names with ::, - and ., never a reserved word or a builtin', () => {
    const id = sh.identifier!;
    for (const ok of ['f', '_f', 'a::b', 'my-tool::run', 'a.b', 'x2']) expect(id.rule.test(ok)).toBe(true);
    for (const bad of ['1x', 'a b', '', 'a:', 'a--', '-a', 'a$b']) expect(id.rule.test(bad)).toBe(false);
    expect(id.keywords).toEqual(expect.arrayContaining(['if', 'coproc', 'function', 'echo', 'source', 'trap']));
    expect(id.keywords).not.toContain('git');
  });
});

describe('outline', () => {
  it('function forms: name(), function name, subshell body, names with :: and -', () => {
    const o = outlineOf(sh, 'foo() { :; }\nfunction bar { :; }\nfunction baz() ( echo )\nmy-tool::run() {\n  :\n}\n');
    expect(brief(o)).toEqual(['function foo 1-1', 'function bar 2-2', 'function baz 3-3', 'function my-tool::run 4-6']);
  });

  it('conditional definitions count: if, case, braces, &&; a command of the same shape is nothing', () => {
    const o = outlineOf(sh, `if ! type a; then a() { :; }; fi
case $x in y) b() { :; } ;; esac
{ c() { :; }; }
true && d() { :; }
echo "e() { :; }"
cat <<EOF
f() { :; }
EOF
`);
    expect(o.elements.map((e) => e.name)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('a definition inside a function body is nested, not an element', () => {
    const o = outlineOf(sh, 'outer() {\n  inner() { :; }\n  if x; then other() { :; }; fi\n}\n');
    expect(brief(o)).toEqual(['function outer 1-4']);
    expect((o.nested ?? []).map((e) => e.name)).toEqual(['outer.inner', 'outer.other']);
  });

  it('top-level assignments are values, also in readonly, export and declare', () => {
    const o = outlineOf(sh, 'A=1\nB=2 C=3\nreadonly D=4\nexport E="x" F\ndeclare -a G=(a b)\nH+=:y\n');
    expect(briefValues(o)).toEqual(['A 1-1', 'B 2-2', 'C 2-2', 'D 3-3', 'E 4-4', 'G 5-5', 'H 6-6']);
    expect(brief(o)).toEqual([]);
  });

  it('two assignments on one line stay values when the grammar glues them to the next command', () => {
    const o = outlineOf(sh, 'A=1 B=2\ncmd x\n');
    expect(briefValues(o)).toEqual(['A 1-1', 'B 1-1']);
  });

  it('no value: local, an environment prefix (also over a \\ line), an array slot, an assignment in a function or block', () => {
    const o = outlineOf(sh, 'local A=1\nB=1 cmd\nP=1 Q=2 \\\n  cmd\narr[0]=1\nf() { C=2; }\nif x; then D=3; fi\nexport -f f\n');
    expect(briefValues(o)).toEqual([]);
  });
});

describe('imports', () => {
  const specs = (code: string): string[] => withTree(sh, code, 'a.sh', (tree) => sh.imports(tree).map((i) => i.spec));

  it('source and . with a first argument, outer quotes removed, also inside functions and lists', () => {
    expect(specs('source ./a.sh\n. "$(dirname "$0")/lib/a.sh"\nsource "${BASH_SOURCE%/*}/b.sh"\n. \'lit.sh\'\n[ -f x ] && . c.sh\nf() { source d.sh arg; }\n'))
      .toEqual(['./a.sh', '$(dirname "$0")/lib/a.sh', '${BASH_SOURCE%/*}/b.sh', 'lit.sh', 'c.sh', 'd.sh']);
  });

  it('a single-quoted argument with $ keeps its quotes (bash does not expand it)', () => {
    expect(specs("source '$DIR/a.sh'\n")).toEqual(["'$DIR/a.sh'"]);
  });

  it('no import: source alone, another command, a source in a string or a heredoc', () => {
    expect(specs('source\ncat ./a.sh\necho "source b.sh"\neval "source c.sh"\ncat <<EOF\nsource d.sh\nEOF\n')).toEqual([]);
  });
});

describe('resolver', () => {
  let repo: ReturnType<typeof makeRepo>;
  beforeAll(() => {
    repo = makeRepo({
      'bin/run.sh': '#!/bin/sh\n',
      'bin/lib.sh': '',
      'lib/a.sh': '',
      'lib/b.bash': '',
      'root.sh': '',
      'x.sh': '',
      'bin/x.sh': '',
      'lib/common': '',
      'vendor/v.sh': '',
      'bin/sourced.sh': '# no shebang\n',
      'bin/vars.sh': `#!/bin/bash
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$0")/.."
export QUIET="$(cd "$(dirname "$0")" >/dev/null 2>&1 && pwd)"
TWICE="$(dirname "$0")"
TWICE="$(dirname "$0")/.."
LOCALLY="$(dirname "$0")"
f() { local LOCALLY=/tmp; }
OTHER=/opt
`,
      'bin/inside.sh': '#!/bin/bash\nif true; then\n  DIR="$(dirname "$0")"\nfi\n',
      'bin/lib0.sh': 'DIR="$(dirname "$0")"\n',
    });
    repo.files = repo.files.filter((f) => !f.startsWith('vendor/'));
  });
  afterAll(() => repo.cleanup());

  const resolve = (from: string, spec: string): string => {
    const r = sh.createResolver(repo.root, repo.files)(from, spec);
    return r.status === 'internal' ? r.target! : r.status === 'external' ? `external ${r.pkg}` : `unresolved ${r.reason}`;
  };

  it('the folder of this file through BASH_SOURCE, with or without cd ... && pwd', () => {
    for (const spec of ['${BASH_SOURCE%/*}/lib.sh', '${BASH_SOURCE[0]%/*}/lib.sh', '$(dirname "$BASH_SOURCE")/lib.sh',
      '$(dirname "${BASH_SOURCE[0]}")/lib.sh', '$(dirname -- "${BASH_SOURCE[0]}")/lib.sh',
      '$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh', '"$(dirname "$BASH_SOURCE")"/lib.sh']) {
      expect([spec, resolve('bin/sourced.sh', spec)]).toEqual([spec, 'bin/lib.sh']);
    }
    expect(resolve('bin/sourced.sh', '$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/a.sh')).toBe('lib/a.sh');
    // not these folders
    expect(resolve('bin/sourced.sh', '${BASH_SOURCE%/*}x/lib.sh')).toBe('unresolved dynamic path');
    expect(resolve('bin/sourced.sh', '$(basename "$BASH_SOURCE")/lib.sh')).toBe('unresolved dynamic path');
    expect(resolve('bin/sourced.sh', '$(dirname "$OTHER")/lib.sh')).toBe('unresolved dynamic path');
    expect(resolve('bin/sourced.sh', '$(cd /tmp && pwd)/lib.sh')).toBe('unresolved dynamic path');
  });

  it('$0 means this folder only in a file that starts with #!', () => {
    for (const spec of ['$(dirname "$0")/lib.sh', '${0%/*}/lib.sh', '$(dirname ${0})/lib.sh', '$(cd "$(dirname "$0")" && pwd)/lib.sh']) {
      expect([spec, resolve('bin/run.sh', spec)]).toEqual([spec, 'bin/lib.sh']);
      expect([spec, resolve('bin/sourced.sh', spec)]).toEqual([spec, 'unresolved $0 is the caller in a sourced file']);
    }
  });

  it('a variable assigned once at the top level to a folder form, with its suffix', () => {
    expect(resolve('bin/vars.sh', '$SCRIPT_DIR/lib.sh')).toBe('bin/lib.sh');
    expect(resolve('bin/vars.sh', '${SCRIPT_DIR}/../lib/a.sh')).toBe('lib/a.sh');
    expect(resolve('bin/vars.sh', '"$SCRIPT_DIR"/lib.sh')).toBe('bin/lib.sh');
    expect(resolve('bin/vars.sh', '$ROOT/lib/b.bash')).toBe('lib/b.bash');
    expect(resolve('bin/vars.sh', '$QUIET/lib.sh')).toBe('bin/lib.sh');
    for (const spec of ['$TWICE/lib.sh', '$LOCALLY/lib.sh', '$OTHER/lib.sh', '$UNSET/lib.sh', '$SCRIPT_DIR/$x.sh']) {
      expect([spec, resolve('bin/vars.sh', spec)]).toEqual([spec, 'unresolved dynamic path']);
    }
    expect(resolve('bin/inside.sh', '$DIR/lib.sh')).toBe('unresolved dynamic path');
    expect(resolve('bin/lib0.sh', '$DIR/lib.sh')).toBe('unresolved $0 is the caller in a sourced file');
  });

  it('a literal relative path: this folder, then the repo root; exactly one existing file', () => {
    expect(resolve('bin/run.sh', 'lib.sh')).toBe('bin/lib.sh');
    expect(resolve('bin/run.sh', './lib.sh')).toBe('bin/lib.sh');
    expect(resolve('bin/run.sh', 'lib/a.sh')).toBe('lib/a.sh');
    expect(resolve('bin/run.sh', '../root.sh')).toBe('root.sh');
    expect(resolve('root.sh', 'x.sh')).toBe('x.sh');
    expect(resolve('bin/run.sh', 'x.sh')).toBe('unresolved ambiguous path');
    expect(resolve('bin/run.sh', 'nothing.sh')).toBe('unresolved not found');
    expect(resolve('bin/run.sh', 'lib')).toBe('unresolved not found');
  });

  it('system paths are external, anything computed is dynamic', () => {
    for (const spec of ['/etc/os-release', '~/.x', '$HOME/x.sh', '${HOME}/x.sh', '"$HOME"/x.sh']) {
      expect([spec, resolve('bin/run.sh', spec)]).toEqual([spec, 'external system']);
    }
    for (const spec of ['$PLUGIN/x.sh', '$HOMES/x.sh', '`pwd`/a.sh', 'lib/*.sh', '<(gen)', '$x', "'$SCRIPT_DIR/lib.sh'"]) {
      expect([spec, resolve('bin/run.sh', spec)]).toEqual([spec, 'unresolved dynamic path']);
    }
  });

  it('a path that leaves the repo, a file c4mp does not read, a skipped file, a missing file', () => {
    expect(resolve('root.sh', '../out.sh')).toBe('external outside repo');
    expect(resolve('bin/sourced.sh', '${BASH_SOURCE%/*}/../../out.sh')).toBe('external outside repo');
    expect(resolve('bin/run.sh', '../lib/common')).toBe('unresolved not a shell file c4mp reads');
    expect(resolve('bin/run.sh', '${0%/*}/../lib/common')).toBe('unresolved not a shell file c4mp reads');
    expect(resolve('root.sh', 'vendor/v.sh')).toBe('unresolved target-ignored');
    expect(resolve('bin/sourced.sh', '${BASH_SOURCE%/*}/missing.sh')).toBe('unresolved not found');
  });
});
