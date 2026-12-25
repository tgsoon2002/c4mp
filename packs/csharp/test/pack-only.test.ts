import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writePackLock } from '../../../src/languages/packs/lock';
import type { Container } from '../../../src/types';
import { projectRepo } from '../../../test/helpers/tmp';

// LP-8b (b1062): the C# pack alone. Each test builds a fresh module registry (as one new process sees it) where the
// built-in csharp descriptor is NOT registered (C4MP_BUILTIN_LANGUAGES=typescript) and csharp comes from the pack
// folder, then runs the language through the registry: parse, outline, imports, calls, resolve, test cases and the
// dotnet runner. The same probe on the built-in handler must give the same text.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const FIXTURES = path.join(PROJECT, 'test', 'fixtures');
const CS_SHA = JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars[0].sha256 as string;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-cspack-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

interface World {
  ids: string[];
  csharp: { pack?: string };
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
  const csharp = index.getHandlers(['csharp'])[0];
  return {
    ids: registry.loadedLanguageIds(),
    csharp,
    probe: () => {
      const out: unknown[] = [];
      const probeRepo = (root: string, files: string[]): void => {
        const resolve = csharp.createResolver(root, files);
        for (const f of files) {
          const code = fs.readFileSync(path.join(root, f), 'utf8');
          const tree = csharp.parse(code, f);
          try {
            const outline = csharp.outline(tree, f, code);
            const pattern = cases.testCasePattern('csharp')!;
            const marked = /Tests?\.cs$/.test(f) ? cases.markTestCases(outline, code, pattern) : 0;
            out.push({ f, outline, marked, imports: csharp.imports(tree), calls: csharp.calls!(tree, outline) });
            out.push(csharp.imports(tree).map((i) => resolve(f, i.spec)));
            out.push(['type Order', 'type Tax', 'type Tax @ Other', 'type File @ System.IO', 'type Nope @ Shop;*', 'type Rounding'].map((t) => resolve(f, t)));
          } finally {
            kit.releaseTree(tree);
          }
        }
      };
      probeRepo(path.join(FIXTURES, 'csharpshop'), ['Shop/Order.cs', 'Shop/Catalog.cs', 'Shop/Checkout.cs', 'Shop/OrderTests.cs', 'Shop/Usings.cs', 'Util/Format.cs', 'Util/Rounding.cs', 'Util/Text.cs']);
      probeRepo(path.join(FIXTURES, 'csharpcalls'), ['Models/Order.cs', 'Models/Big2.cs', 'Services/Tax.cs', 'Services/Billing.cs', 'Services/GlobalUsings.cs', 'Other/Tax.cs', 'Program.cs']);
      const container = (p: string): Container => ({ id: p, name: p, path: p, tech: 'Unknown', manifest: null });
      for (const [repo, dir] of [[path.join(FIXTURES, 'test-runners'), 'dotnet'], [FIXTURES, 'csharpshop']] as const) {
        const r = runner.detectTestRunner(repo, container(dir), 'csharp');
        out.push({ dir, id: r.id, cmd: runner.testRunCommand(r, `${dir}/OrderTests.cs`, 'OrderTests.IsFree'), reason: 'reason' in r ? r.reason : null });
      }
      const cfg = runner.detectTestRunner(FIXTURES, container('csharpshop'), 'csharp', 'dotnet test --no-build --filter {name}');
      out.push(runner.testRunCommand(cfg, 'csharpshop/Shop/OrderTests.cs', 'OrderTests.IsFree'));
      out.push({ ext: csharp.extensions, ignore: registry.languageIgnoreDirs().csharp, id: csharp.identifier, names: csharp.testCaseNames, glob: registry.languageTestGlobs(['csharp']), hash: registry.hashCommentExtensions().filter((e) => e === '.cs') });
      return JSON.stringify(out, (_k, v) => (v instanceof RegExp ? String(v) : v), 1);
    },
  };
}

const builtinWorld = (): Promise<World> => world(undefined, (l) => l.prepareLanguages(['typescript', 'csharp'], { anchor: tmp }));

describe('csharp from the pack alone', () => {
  it('path: entry, built-in csharp left out: the registry has csharp from the pack and the probe equals the built-in one', async () => {
    const base = await builtinWorld();
    expect(base.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
    expect(base.csharp.pack).toBeUndefined();

    const only = await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(only.ids).toEqual(['typescript', 'csharp']);
    expect(only.csharp.pack).toBe('@c4mp/lang-csharp@0.1.0');
    const text = only.probe();
    expect(text.length).toBeGreaterThan(5000);
    expect(text).toContain('"id": "dotnet"');
    expect(text).toContain('dotnet test --filter \\"FullyQualifiedName~OrderTests.IsFree\\"');
    expect(text).toBe((await builtinWorld()).probe());
  });

  it('the project config and lock name the pack: prepareProjectLanguages loads `csharp` from the lock (path entry)', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'csharp'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { csharp: { pack: '@c4mp/lang-csharp', version: '0.1.0', source: `path:${PACK}`, grammars: { csharp: CS_SHA } } },
    });
    let prepared: { languages: string[]; packs: { name: string; version: string; languages: string[] }[] } | undefined;
    const only = await world('typescript', async () => {
      const lang = require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck');
      prepared = await lang.prepareProjectLanguages(tmp);
    });
    expect(prepared!.languages).toEqual(['typescript', 'csharp']);
    expect(prepared!.packs.map((p) => [p.name, p.version, p.languages])).toEqual([['@c4mp/lang-csharp', '0.1.0', ['csharp']]]);
    expect(only.csharp.pack).toBe('@c4mp/lang-csharp@0.1.0');
    expect(only.probe()).toBe((await builtinWorld()).probe());
  });

  it('a lock that pins other grammar bytes refuses the pack before its code runs', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'csharp'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { csharp: { pack: '@c4mp/lang-csharp', version: '0.1.0', source: `path:${PACK}`, grammars: { csharp: 'a'.repeat(64) } } },
    });
    await expect(world('typescript', async () => {
      await (require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck')).prepareProjectLanguages(tmp);
    })).rejects.toThrow('pack @c4mp/lang-csharp 0.1.0 grammar csharp: sha256 differs from the lock file languages.lock.json');
  });

  it('LP-9a (b1200): with the built-in csharp registered, the pack replaces it (an installed pack wins)', async () => {
    const w = await world(undefined, (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(w.csharp.pack).toMatch(/^@c4mp\/lang-csharp@/);
    expect(w.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
  });
});
