import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writePackLock } from '../../../src/languages/packs/lock';
import type { Container } from '../../../src/types';
import { projectRepo } from '../../../test/helpers/tmp';

// LP-8e (b1065): the Swift pack alone. Each test builds a fresh module registry (as one new process sees it) where the
// built-in swift descriptor is NOT registered (C4MP_BUILTIN_LANGUAGES=typescript) and swift comes from the pack
// folder, then runs the language through the registry: parse, outline, imports, calls, resolve, test cases and the
// swift test runner. The same probe on the built-in handler must give the same text.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const FIXTURES = path.join(PROJECT, 'test', 'fixtures');
const OWN = path.join(PACK, 'test', 'fixtures');
const SWIFT_SHA = JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars[0].sha256 as string;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-swpack-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

interface World {
  ids: string[];
  swift: { pack?: string };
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
  const swift = index.getHandlers(['swift'])[0];
  return {
    ids: registry.loadedLanguageIds(),
    swift,
    probe: () => {
      const out: unknown[] = [];
      const probeRepo = (root: string, files: string[]): void => {
        const resolve = swift.createResolver(root, files);
        for (const f of files) {
          const code = fs.readFileSync(path.join(root, f), 'utf8');
          const tree = swift.parse(code, f);
          try {
            const outline = swift.outline(tree, f, code);
            const pattern = cases.testCasePattern('swift')!;
            const marked = f.includes('Tests/') ? cases.markTestCases(outline, code, pattern) : 0;
            out.push({ f, outline, marked, imports: swift.imports(tree), calls: swift.calls ? swift.calls(tree, outline) : null });
            out.push(swift.imports(tree).map((i) => resolve(f, i.spec)));
          } finally {
            kit.releaseTree(tree);
          }
        }
      };
      probeRepo(path.join(FIXTURES, 'swiftshop'), ['Package.swift', 'Sources/Shop/Shop.swift', 'Sources/Shop/Util/Money.swift', 'Kit/Kit.swift', 'Kit/Format.swift', 'Tests/ShopTests/ShopTests.swift']);
      probeRepo(path.join(OWN, 'swiftpkgs'), ['Package.swift', 'Sources/Core/Core.swift', 'Apps/Tool/main.swift', 'Plugins/Gen/Gen.swift', 'Sources/Macros/Macros.swift',
        'Tests/CoreTests/CoreTests.swift', 'Sub/Package.swift', 'Sub/Sources/SubLib/Lib.swift', 'Sub/Sources/Core/Extra.swift']);
      const container = (p: string): Container => ({ id: p, name: p, path: p, tech: 'Unknown', manifest: null });
      for (const [repo, dir] of [[FIXTURES, 'swiftshop'], [OWN, 'swiftpkgs'], [OWN, 'odd']] as const) {
        const r = runner.detectTestRunner(repo, container(dir), 'swift');
        out.push({ dir, id: r.id, cmd: runner.testRunCommand(r, `${dir}/Tests/ShopTests/ShopTests.swift`, 'ShopTests.testOrder'), reason: 'reason' in r ? r.reason : null });
      }
      const cfg = runner.detectTestRunner(FIXTURES, container('swiftshop'), 'swift', 'swift test --filter {name}');
      out.push(runner.testRunCommand(cfg, 'swiftshop/Tests/ShopTests/ShopTests.swift', 'KitTests.formats'));
      out.push({ ext: swift.extensions, ignore: registry.languageIgnoreDirs().swift, id: swift.identifier, names: swift.testCaseNames, glob: registry.languageTestGlobs(['swift']), hash: registry.hashCommentExtensions().filter((e) => e === '.swift') });
      return JSON.stringify(out, (_k, v) => (v instanceof RegExp ? String(v) : v), 1);
    },
  };
}

const builtinWorld = (): Promise<World> => world(undefined, (l) => l.prepareLanguages(['typescript', 'swift'], { anchor: tmp }));

describe('swift from the pack alone', () => {
  it('path: entry, built-in swift left out: the registry has swift from the pack and the probe equals the built-in one', async () => {
    const base = await builtinWorld();
    expect(base.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
    expect(base.swift.pack).toBeUndefined();

    const only = await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(only.ids).toEqual(['typescript', 'swift']);
    expect(only.swift.pack).toBe('@c4mp/lang-swift@0.1.1');
    const text = only.probe();
    expect(text.length).toBeGreaterThan(5000);
    expect(text).toContain('"id": "swift"');
    expect(text).toContain('swift test --filter \\"ShopTests/testOrder');
    expect(text).toBe((await builtinWorld()).probe());
  });

  it('the project config and lock name the pack: prepareProjectLanguages loads `swift` from the lock (path entry)', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'swift'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { swift: { pack: '@c4mp/lang-swift', version: '0.1.1', source: `path:${PACK}`, grammars: { swift: SWIFT_SHA } } },
    });
    let prepared: { languages: string[]; packs: { name: string; version: string; languages: string[] }[] } | undefined;
    const only = await world('typescript', async () => {
      const lang = require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck');
      prepared = await lang.prepareProjectLanguages(tmp);
    });
    expect(prepared!.languages).toEqual(['typescript', 'swift']);
    expect(prepared!.packs.map((p) => [p.name, p.version, p.languages])).toEqual([['@c4mp/lang-swift', '0.1.1', ['swift']]]);
    expect(only.swift.pack).toBe('@c4mp/lang-swift@0.1.1');
    expect(only.probe()).toBe((await builtinWorld()).probe());
  });

  it('a lock that pins other grammar bytes refuses the pack before its code runs', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'swift'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { swift: { pack: '@c4mp/lang-swift', version: '0.1.1', source: `path:${PACK}`, grammars: { swift: 'a'.repeat(64) } } },
    });
    await expect(world('typescript', async () => {
      await (require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck')).prepareProjectLanguages(tmp);
    })).rejects.toThrow('pack @c4mp/lang-swift 0.1.1 grammar swift: sha256 differs from the lock file languages.lock.json');
  });

  it('LP-9a (b1200): with the built-in swift registered, the pack replaces it (an installed pack wins)', async () => {
    const w = await world(undefined, (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(w.swift.pack).toMatch(/^@c4mp\/lang-swift@/);
    expect(w.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
  });
});
