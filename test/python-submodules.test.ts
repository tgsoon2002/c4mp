import { callIndex } from '../src/callGraph/callResolve';
import { loadQueryContext } from '../src/query/context';
import type { QueryContext } from '../src/query/context';
import { nameSitesOf, nameTargets } from '../src/query/nameSites';
import { makeTree, tmpDir } from './helpers/tmp';

// b1306: `from pkg import mod`: mod is the file pkg/mod.py unless pkg/__init__.py binds mod itself.

const MOD = 'LIMIT = 3\nclass Box:\n    pass\ndef go():\n    return LIMIT\n';

function scan(files: Record<string, string>): QueryContext {
  return loadQueryContext(makeTree(tmpDir('py-sub-'), files), { cli: { languages: ['python'] } });
}
const sites = (ctx: QueryContext, name: string, file = 'pkg/mod.py'): string[] =>
  nameSitesOf(ctx, nameTargets(ctx, `${file}#${name}`)[0]).sites.filter((s) => s.kind !== 'definition').map((s) => `${s.file}:${s.line}:${s.column ?? '-'} ${s.kind}${s.renameable ? '' : ' fixed'}`);
const records = (ctx: QueryContext, file: string): string[] =>
  ctx.snapshot.imports!.find((i) => i.file === file)!.imports.map((r) => `${r.spec} ${r.status}${r.target ? ` ${r.target}` : ''}`);
const calls = (ctx: QueryContext, file: string): string[] =>
  callIndex(ctx.snapshot).sites.filter((s) => s.file === file).map((s) => `${s.callee} ${s.verdict.kind === 'edge' ? `${s.verdict.file}#${s.verdict.name}` : s.verdict.kind}`);

describe('Python: a name of `from pkg import name` that is a module (b1306)', () => {
  const forms: [string, string, string, string][] = [
    ['from pkg import mod', 'app.py', 'mod', 'pkg.mod'],
    ['from pkg import mod as m', 'app.py', 'm', 'pkg.mod'],
    ['from . import mod', 'pkg/app.py', 'mod', '.mod'],
    ['from . import mod as m', 'pkg/app.py', 'm', '.mod'],
    ['from .. import mod', 'pkg/sub/app.py', 'mod', '..mod'],
  ];
  it.each(forms)('%s: values, classes and calls of the module are seen, the import points at the file', (stmt, file, local, spec) => {
    const uses = `x = ${local}.LIMIT\ny = ${local}.Box()\n${local}.go()\n`;
    const ctx = scan({ 'pkg/__init__.py': '', 'pkg/sub/__init__.py': '', 'pkg/mod.py': MOD, [file]: `${stmt}\n${uses}` });
    const col = local.length + 6;
    expect(sites(ctx, 'LIMIT')).toEqual([`${file}:2:${col} use`, 'pkg/mod.py:5:12 use'].sort());
    expect(sites(ctx, 'Box')).toEqual([`${file}:3:${col} use`]);
    expect(calls(ctx, file)).toContain(`${local}.go pkg/mod.py#go`);
    expect(records(ctx, file)).toContain(`${spec} internal pkg/mod.py`);
    expect(ctx.snapshot.fileEdges).toContainEqual({ from: file, to: 'pkg/mod.py' });
  });

  it('inside a function, next to a plain name, and in a package without __init__.py', () => {
    const ctx = scan({
      'pkg/__init__.py': 'VERSION = 1\n', 'pkg/mod.py': MOD, 'ns/mod.py': MOD,
      'a.py': 'def f():\n    from pkg import mod, VERSION\n    return mod.LIMIT, VERSION\n',
      'b.py': 'from ns import mod\nprint(mod.LIMIT)\n',
    });
    expect(sites(ctx, 'LIMIT')).toEqual(['a.py:3:16 use', 'pkg/mod.py:5:12 use']);
    expect(sites(ctx, 'VERSION', 'pkg/__init__.py')).toEqual(['a.py:2:26 import', 'a.py:3:23 use']);
    expect(sites(ctx, 'LIMIT', 'ns/mod.py')).toEqual(['b.py:2:11 use', 'ns/mod.py:5:12 use']);
    expect(records(ctx, 'a.py')).toEqual(['pkg internal pkg/__init__.py', 'pkg.mod internal pkg/mod.py']);
    expect(records(ctx, 'b.py')).toEqual(['ns.mod internal ns/mod.py']);
  });

  const own: [string, string][] = [
    ['a def', 'def mod():\n    return 1\n'],
    ['an import of the same name', 'from .mod import mod\n'],
    ['a star import of a module that has it', 'from .mod import *\n'],
  ];
  it.each(own)('%s in __init__.py wins over the module', (_what, init) => {
    const ctx = scan({ 'pkg/__init__.py': init, 'pkg/mod.py': 'LIMIT = 3\ndef mod():\n    return 1\n', 'app.py': 'from pkg import mod\nmod()\nprint(mod.LIMIT)\n', 'pkg/near.py': 'from . import mod\nmod()\n' });
    expect(records(ctx, 'app.py')).toEqual(['pkg internal pkg/__init__.py']);
    expect(records(ctx, 'pkg/near.py')).toEqual(['.mod internal pkg/__init__.py']);
    expect(sites(ctx, 'LIMIT')).toEqual([]);
  });

  it('`from . import mod` in __init__.py is the module itself', () => {
    const ctx = scan({ 'pkg/__init__.py': 'from . import mod\nmod.go()\n', 'pkg/mod.py': MOD, 'app.py': 'from pkg import mod\nprint(mod.LIMIT)\n' });
    expect(calls(ctx, 'pkg/__init__.py')).toEqual(['mod.go pkg/mod.py#go']);
    expect(sites(ctx, 'LIMIT')).toEqual(['app.py:2:11 use', 'pkg/mod.py:5:12 use']);
  });

  it('`from . import X` of a name in __init__.py is that name', () => {
    const ctx = scan({ 'pkg/__init__.py': 'LIMIT = 1\ndef help():\n    pass\n', 'pkg/a.py': 'from . import LIMIT, help as h\nprint(LIMIT)\nh()\n' });
    expect(sites(ctx, 'LIMIT', 'pkg/__init__.py')).toEqual(['pkg/a.py:1:15 import', 'pkg/a.py:2:7 use']);
    expect(calls(ctx, 'pkg/a.py')).toContain('h pkg/__init__.py#help');
  });
});
