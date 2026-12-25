import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writePackLock } from '../../../src/languages/packs/lock';
import type { Container } from '../../../src/types';
import { projectRepo } from '../../../test/helpers/tmp';

// LP-7 (b1060): the Python pack alone. Each test builds a fresh module registry (as one new process sees it) where the
// built-in python descriptor is NOT registered (C4MP_BUILTIN_LANGUAGES=typescript) and python comes from the pack
// folder, then runs the language through the registry: parse, outline, imports, calls, resolve, test cases and the
// pytest runner. The same probe on the built-in handler must give the same text.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const FIXTURES = path.join(PROJECT, 'test', 'fixtures');
const PY_SHA = JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars[0].sha256 as string;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-pypack-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

interface World {
  ids: string[];
  python: { pack?: string };
  probe(): string;
}

/** A fresh module registry with the languages of `prepare` ready; `builtin` is the value of C4MP_BUILTIN_LANGUAGES. */
async function world(builtin: string | undefined, prepare: (loader: typeof import('../../../src/languages/packs/loader')) => Promise<unknown>): Promise<World> {
  jest.resetModules();
  const saved = process.env.C4MP_BUILTIN_LANGUAGES;
  if (builtin === undefined) delete process.env.C4MP_BUILTIN_LANGUAGES;
  else process.env.C4MP_BUILTIN_LANGUAGES = builtin;
  try {
    await prepare(require('../../../src/languages/packs/loader'));
  } finally {
    if (saved === undefined) delete process.env.C4MP_BUILTIN_LANGUAGES;
    else process.env.C4MP_BUILTIN_LANGUAGES = saved;
  }
  const registry = require('../../../src/languages/registry') as typeof import('../../../src/languages/registry');
  const index = require('../../../src/languages/index') as typeof import('../../../src/languages/index');
  const kit = require('../../../src/languages/treesitter') as typeof import('../../../src/languages/treesitter');
  const cases = require('../../../src/languages/testCases') as typeof import('../../../src/languages/testCases');
  const runner = require('../../../src/languages/testRunner') as typeof import('../../../src/languages/testRunner');
  const python = index.getHandlers(['python'])[0];
  return {
    ids: registry.loadedLanguageIds(),
    python,
    probe: () => {
      const out: unknown[] = [];
      const root = path.join(FIXTURES, 'pyshop');
      const files = ['run.py', 'shop/__init__.py', 'shop/config.py', 'shop/models/order.py', 'shop/services/orders.py', 'shop/services/pricing.py', 'tests/test_orders.py'];
      const resolve = python.createResolver(root, files);
      for (const f of files) {
        const code = fs.readFileSync(path.join(root, f), 'utf8');
        const tree = python.parse(code, f);
        try {
          const outline = python.outline(tree, f, code);
          const pattern = cases.testCasePattern('python')!;
          const marked = f.startsWith('tests/') ? cases.markTestCases(outline, code, pattern) : 0;
          out.push({ f, outline, marked, imports: python.imports(tree), calls: python.calls!(tree, outline) });
          out.push(python.imports(tree).map((i) => resolve(f, i.spec)));
        } finally {
          kit.releaseTree(tree);
        }
      }
      const container = (p: string): Container => ({ id: p, name: p, path: p, tech: 'Unknown', manifest: null });
      for (const [repo, dir] of [[path.join(FIXTURES, 'test-runners'), 'pytest'], [FIXTURES, 'pyshop']] as const) {
        const r = runner.detectTestRunner(repo, container(dir), 'python');
        out.push({ dir, id: r.id, cmd: runner.testRunCommand(r, `${dir}/tests/test_orders.py`, 'TestOrders.test_total (2)'), reason: 'reason' in r ? r.reason : null });
      }
      const cfg = runner.detectTestRunner(FIXTURES, container('pyshop'), 'python', 'python -m pytest {file} -k "{nameRegex}"');
      out.push(runner.testRunCommand(cfg, 'pyshop/tests/test_orders.py', 'TestOrders.test_total'));
      out.push({ ext: python.extensions, id: python.identifier, names: python.testCaseNames, glob: registry.languageTestGlobs(['python']), hash: registry.hashCommentExtensions().filter((e) => e === '.py') });
      return JSON.stringify(out, (_k, v) => (v instanceof RegExp ? String(v) : v), 1);
    },
  };
}

const builtinWorld = (): Promise<World> => world(undefined, (l) => l.prepareLanguages(['typescript', 'python'], { anchor: tmp }));

describe('python from the pack alone', () => {
  it('path: entry, built-in python left out: the registry has python from the pack and the probe equals the built-in one', async () => {
    const base = await builtinWorld();
    expect(base.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
    expect(base.python.pack).toBeUndefined();

    const only = await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(only.ids).toEqual(['typescript', 'python']);
    expect(only.python.pack).toBe('@c4mp/lang-python@0.1.0');
    const text = only.probe();
    expect(text.length).toBeGreaterThan(5000);
    expect(text).toContain('"id": "pytest"');
    expect(text).toContain('pytest \\"tests/test_orders.py::TestOrders::test_total\\"');
    expect(text).toBe((await builtinWorld()).probe());
  });

  it('the project config and lock name the pack: prepareProjectLanguages loads `python` from the lock (path entry)', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'python'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { python: { pack: '@c4mp/lang-python', version: '0.1.0', source: `path:${PACK}`, grammars: { python: PY_SHA } } },
    });
    let prepared: { languages: string[]; packs: { name: string; version: string; languages: string[] }[] } | undefined;
    const only = await world('typescript', async () => {
      const lang = require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck');
      prepared = await lang.prepareProjectLanguages(tmp);
    });
    expect(prepared!.languages).toEqual(['typescript', 'python']);
    expect(prepared!.packs.map((p) => [p.name, p.version, p.languages])).toEqual([['@c4mp/lang-python', '0.1.0', ['python']]]);
    expect(only.python.pack).toBe('@c4mp/lang-python@0.1.0');
    expect(only.probe()).toBe((await builtinWorld()).probe());
  });

  it('a lock that pins other grammar bytes refuses the pack before its code runs', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'python'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { python: { pack: '@c4mp/lang-python', version: '0.1.0', source: `path:${PACK}`, grammars: { python: 'a'.repeat(64) } } },
    });
    await expect(world('typescript', async () => {
      await (require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck')).prepareProjectLanguages(tmp);
    })).rejects.toThrow('pack @c4mp/lang-python 0.1.0 grammar python: sha256 differs from the lock file languages.lock.json');
  });

  it('LP-9a (b1200): with the built-in python registered, the pack replaces it (an installed pack wins)', async () => {
    const w = await world(undefined, (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(w.python.pack).toMatch(/^@c4mp\/lang-python@/);
    expect(w.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
  });
});
