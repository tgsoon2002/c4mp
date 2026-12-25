import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writePackLock } from '../../../src/languages/packs/lock';
import type { Container } from '../../../src/types';
import { projectRepo } from '../../../test/helpers/tmp';

// LP-8d (b1064): the C++ pack alone. Each test builds a fresh module registry (as one new process sees it) where the
// built-in cpp descriptor is NOT registered (C4MP_BUILTIN_LANGUAGES=typescript) and cpp comes from the pack folder,
// then runs the language through the registry: parse (with the macro retry), outline, imports, resolve, test cases and
// the gtest runner rule (no command: only the build knows the binary; a config command takes gtest's `Suite.Name`).
// The same probe on the built-in handler must give the same text.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const FIXTURES = path.join(PROJECT, 'test', 'fixtures');
const CPP_SHA = JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars[0].sha256 as string;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-cppack-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

interface World {
  ids: string[];
  cpp: { pack?: string };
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
  const cpp = index.getHandlers(['cpp'])[0];
  return {
    ids: registry.loadedLanguageIds(),
    cpp,
    probe: () => {
      const out: unknown[] = [];
      const probeRepo = (root: string, files: string[]): void => {
        const resolve = cpp.createResolver(root, files);
        for (const f of files) {
          const code = fs.readFileSync(path.join(root, f), 'utf8');
          const tree = cpp.parse(code, f);
          try {
            const outline = cpp.outline(tree, f, code);
            const pattern = cases.testCasePattern('cpp')!;
            const marked = f.includes('_test.') ? cases.markTestCases(outline, code, pattern) : 0;
            out.push({ f, errors: kit.parseErrorCount(tree), outline, marked, imports: cpp.imports(tree), calls: cpp.calls ? 'calls' : 'none' });
            out.push(cpp.imports(tree).map((i) => resolve(f, i.spec)));
          } finally {
            kit.releaseTree(tree);
          }
        }
      };
      probeRepo(path.join(FIXTURES, 'cppshop'), ['include/shop/util.h', 'libs/gtest/gtest/gtest.h', 'src/main.cpp', 'src/order.cpp', 'src/order.hpp', 'test/order_test.cpp']);
      probeRepo(path.join(PACK, 'test', 'fixtures', 'ccdb'), ['gen/conf.h', 'src/app.cpp', 'src/util.cpp', 'src/util.h', 'third/inc/lib/api.h', 'vendor/sys/sys/posix.h']);
      probeRepo(path.join(PACK, 'test', 'fixtures', 'odd'), ['macros_b573.cpp', 'templates.cpp', 'nested_classes.cpp', 'half_written.cpp']);
      const container = (p: string): Container => ({ id: p, name: p, path: p, tech: 'Unknown', manifest: null });
      const r = runner.detectTestRunner(FIXTURES, container('cppshop'), 'cpp');
      out.push({ id: r.id, cmd: runner.testRunCommand(r, 'cppshop/test/order_test.cpp', 'TEST(OrderTest, Totals)'), reason: 'reason' in r ? r.reason : null });
      const cfg = runner.detectTestRunner(FIXTURES, container('cppshop'), 'cpp', 'ctest --test-dir build -R {nameRegex}');
      out.push(runner.testRunCommand(cfg, 'cppshop/test/order_test.cpp', 'TEST_F(Fixture, Multi) (2)'));
      out.push({ ext: cpp.extensions, ignore: registry.languageIgnoreDirs().cpp, id: cpp.identifier, names: cpp.testCaseNames, glob: registry.languageTestGlobs(['cpp']), hash: registry.hashCommentExtensions().filter((e) => e === '.cpp') });
      return JSON.stringify(out, (_k, v) => (v instanceof RegExp ? String(v) : v), 1);
    },
  };
}

const builtinWorld = (): Promise<World> => world(undefined, (l) => l.prepareLanguages(['typescript', 'cpp'], { anchor: tmp }));

describe('cpp from the pack alone', () => {
  it('path: entry, built-in cpp left out: the registry has cpp from the pack and the probe equals the built-in one', async () => {
    const base = await builtinWorld();
    expect(base.ids).toContain('cpp');
    expect(base.cpp.pack).toBeUndefined();

    const only = await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(only.ids).toEqual(['typescript', 'cpp']);
    expect(only.cpp.pack).toBe('@c4mp/lang-cpp@0.1.5');
    const text = only.probe();
    expect(text.length).toBeGreaterThan(5000);
    expect(text).toContain('the gtest binary is known only to the build (CMake)');
    expect(text).toMatch(/ctest --test-dir build -R Fixture\\+\.Multi/);   // gtest's `Suite.Name`, regex-escaped, the ` (2)` suffix gone
    expect(text).toContain('"target": "third/inc/lib/api.h"');
    expect(text).toBe((await builtinWorld()).probe());
  });

  it('the project config and lock name the pack: prepareProjectLanguages loads `cpp` from the lock (path entry)', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'cpp'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { cpp: { pack: '@c4mp/lang-cpp', version: '0.1.5', source: `path:${PACK}`, grammars: { cpp: CPP_SHA } } },
    });
    let prepared: { languages: string[]; packs: { name: string; version: string; languages: string[] }[] } | undefined;
    const only = await world('typescript', async () => {
      const lang = require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck');
      prepared = await lang.prepareProjectLanguages(tmp);
    });
    expect(prepared!.languages).toEqual(['typescript', 'cpp']);
    expect(prepared!.packs.map((p) => [p.name, p.version, p.languages])).toEqual([['@c4mp/lang-cpp', '0.1.5', ['cpp']]]);
    expect(only.cpp.pack).toBe('@c4mp/lang-cpp@0.1.5');
    expect(only.probe()).toBe((await builtinWorld()).probe());
  });

  it('a lock that pins other grammar bytes refuses the pack before its code runs', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'cpp'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { cpp: { pack: '@c4mp/lang-cpp', version: '0.1.5', source: `path:${PACK}`, grammars: { cpp: 'a'.repeat(64) } } },
    });
    await expect(world('typescript', async () => {
      await (require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck')).prepareProjectLanguages(tmp);
    })).rejects.toThrow('pack @c4mp/lang-cpp 0.1.5 grammar cpp: sha256 differs from the lock file languages.lock.json');
  });

  it('LP-9a (b1200): with the built-in cpp registered, the pack replaces it (an installed pack wins)', async () => {
    const w = await world(undefined, (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(w.cpp.pack).toMatch(/^@c4mp\/lang-cpp@/);
    expect(w.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
  });
});
