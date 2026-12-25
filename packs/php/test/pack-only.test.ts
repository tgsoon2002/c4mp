import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writePackLock } from '../../../src/languages/packs/lock';
import type { Container } from '../../../src/types';
import { projectRepo } from '../../../test/helpers/tmp';

// LP-8c (b1063): the PHP pack alone. Each test builds a fresh module registry (as one new process sees it) where the
// built-in php descriptor is NOT registered (C4MP_BUILTIN_LANGUAGES=typescript) and php comes from the pack
// folder, then runs the language through the registry: parse, outline, imports, calls, resolve, test cases and the
// phpunit runner. The same probe on the built-in handler must give the same text.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const FIXTURES = path.join(PROJECT, 'test', 'fixtures');
const PHP_SHA = JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars[0].sha256 as string;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-phpack-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

interface World {
  ids: string[];
  php: { pack?: string };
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
  const php = index.getHandlers(['php'])[0];
  return {
    ids: registry.loadedLanguageIds(),
    php,
    probe: () => {
      const out: unknown[] = [];
      const probeRepo = (root: string, files: string[]): void => {
        const resolve = php.createResolver(root, files);
        for (const f of files) {
          const code = fs.readFileSync(path.join(root, f), 'utf8');
          const tree = php.parse(code, f);
          try {
            const outline = php.outline(tree, f, code);
            const pattern = cases.testCasePattern('php')!;
            const marked = f.includes('Test.php') ? cases.markTestCases(outline, code, pattern) : 0;
            out.push({ f, outline, marked, imports: php.imports(tree), calls: php.calls!(tree, outline) });
            out.push(php.imports(tree).map((i) => resolve(f, i.spec)));
          } finally {
            kit.releaseTree(tree);
          }
        }
      };
      probeRepo(path.join(FIXTURES, 'phpshop'), ['src/Models/Order.php', 'src/Util/Money.php', 'public/index.php', 'views/list.php', 'tests/OrderTest.php']);
      probeRepo(path.join(FIXTURES, 'phpcalls'), ['src/Base.php', 'src/helpers.php', 'src/Models/Order.php', 'src/Services/Billing.php', 'src/Services/Tax.php', 'src/Util/functions.php', 'src/Facades/Cache.php']);
      probeRepo(path.join(FIXTURES, 'phplegacy'), ['index.php', 'lib/db.php', 'lib/util.php', 'lib/dup1.php', 'lib/dup2.php', 'views/page.phtml']);
      const container = (p: string): Container => ({ id: p, name: p, path: p, tech: 'Unknown', manifest: null });
      for (const [repo, dir] of [[path.join(FIXTURES, 'test-runners'), 'phpunit'], [FIXTURES, 'phpshop']] as const) {
        const r = runner.detectTestRunner(repo, container(dir), 'php');
        out.push({ dir, id: r.id, cmd: runner.testRunCommand(r, `${dir}/tests/orders.rs`, 'OrderTest.testPays'), reason: 'reason' in r ? r.reason : null });
      }
      const cfg = runner.detectTestRunner(FIXTURES, container('phpshop'), 'php', 'vendor/bin/pest {name}');
      out.push(runner.testRunCommand(cfg, 'phpshop/tests/orders.rs', 'total_doubles'));
      out.push({ ext: php.extensions, ignore: registry.languageIgnoreDirs().php, id: php.identifier, names: php.testCaseNames, glob: registry.languageTestGlobs(['php']), hash: registry.hashCommentExtensions().filter((e) => e === '.rs') });
      return JSON.stringify(out, (_k, v) => (v instanceof RegExp ? String(v) : v), 1);
    },
  };
}

const builtinWorld = (): Promise<World> => world(undefined, (l) => l.prepareLanguages(['typescript', 'php'], { anchor: tmp }));

describe('php from the pack alone', () => {
  it('path: entry, built-in php left out: the registry has php from the pack and the probe equals the built-in one', async () => {
    const base = await builtinWorld();
    expect(base.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
    expect(base.php.pack).toBeUndefined();

    const only = await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(only.ids).toEqual(['typescript', 'php']);
    expect(only.php.pack).toBe('@c4mp/lang-php@0.1.0');
    const text = only.probe();
    expect(text.length).toBeGreaterThan(5000);
    expect(text).toContain('"id": "phpunit"');
    expect(text).toContain('vendor/bin/phpunit --filter \\"OrderTest::testPays\\"');
    expect(text).toBe((await builtinWorld()).probe());
  });

  it('the project config and lock name the pack: prepareProjectLanguages loads `php` from the lock (path entry)', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'php'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { php: { pack: '@c4mp/lang-php', version: '0.1.0', source: `path:${PACK}`, grammars: { php: PHP_SHA } } },
    });
    let prepared: { languages: string[]; packs: { name: string; version: string; languages: string[] }[] } | undefined;
    const only = await world('typescript', async () => {
      const lang = require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck');
      prepared = await lang.prepareProjectLanguages(tmp);
    });
    expect(prepared!.languages).toEqual(['typescript', 'php']);
    expect(prepared!.packs.map((p) => [p.name, p.version, p.languages])).toEqual([['@c4mp/lang-php', '0.1.0', ['php']]]);
    expect(only.php.pack).toBe('@c4mp/lang-php@0.1.0');
    expect(only.probe()).toBe((await builtinWorld()).probe());
  });

  it('a lock that pins other grammar bytes refuses the pack before its code runs', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'php'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { php: { pack: '@c4mp/lang-php', version: '0.1.0', source: `path:${PACK}`, grammars: { php: 'a'.repeat(64) } } },
    });
    await expect(world('typescript', async () => {
      await (require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck')).prepareProjectLanguages(tmp);
    })).rejects.toThrow('pack @c4mp/lang-php 0.1.0 grammar php: sha256 differs from the lock file languages.lock.json');
  });

  it('LP-9a (b1200): with the built-in php registered, the pack replaces it (an installed pack wins)', async () => {
    const w = await world(undefined, (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(w.php.pack).toMatch(/^@c4mp\/lang-php@/);
    expect(w.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
  });
});
