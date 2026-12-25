import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writePackLock } from '../../../src/languages/packs/lock';
import type { Container } from '../../../src/types';
import { projectRepo } from '../../../test/helpers/tmp';
import { RUBYSHOP, PACK } from './helpers';

// b597 (LG-7): the Ruby pack alone, as one new process sees it: a fresh module registry, `ruby` from the pack folder via a `path:`
// entry, and via config + lock + prepareProjectLanguages, then the language through the registry: parse, outline, imports,
// calls, resolve, test cases, runner. With a built-in registry that has only TypeScript (C4MP_BUILTIN_LANGUAGES) as the
// golden run uses. Ruby is not built in, so there is no built-in side to compare with: the probe is compared with itself across
// the two ways to load the pack, and with the committed golden for the parts the golden holds.

const RUBY_SHA = JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars[0].sha256 as string;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-rubypack-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

interface World { ids: string[]; rb: { pack?: string }; probe(): string }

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
  const rb = index.getHandlers(['ruby'])[0];
  return {
    ids: registry.loadedLanguageIds(),
    rb,
    probe: () => {
      const out: unknown[] = [];
      const files = fs.readdirSync(RUBYSHOP, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.rb') || e.name.endsWith('.rake') || e.name.endsWith('.gemspec') || e.name.endsWith('.ru'))
        .map((e) => path.relative(RUBYSHOP, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
        .filter((f) => !/^(?:vendor|tmp|log)\//.test(f)).sort();
      const resolve = rb.createResolver(RUBYSHOP, files);
      for (const f of files) {
        const code = fs.readFileSync(path.join(RUBYSHOP, f), 'utf8');
        const tree = rb.parse(code, f);
        try {
          const outline = rb.outline(tree, f, code);
          const marked = /(?:_test|_spec)\.rb$/.test(f) ? cases.markTestCases(outline, code, cases.testCasePattern('ruby')!) : 0;
          const full = /(?:_test|_spec)\.rb$/.test(f) && rb.tests ? rb.tests(tree, outline) : outline;
          out.push({ f, outline: full, marked, imports: rb.imports(tree), calls: rb.calls!(tree, outline) });
          out.push(rb.imports(tree).map((i) => resolve(f, i.spec)));
        } finally {
          kit.releaseTree(tree);
        }
      }
      const container = (p: string): Container => ({ id: p, name: p, path: p, tech: 'Ruby (Bundler)', manifest: 'Gemfile' });
      const r = runner.detectTestRunner(RUBYSHOP, container('.'), 'ruby');
      out.push({ id: r.id, cmd: runner.testRunCommand(r, 'spec/rubyshop/order_spec.rb', 'Rubyshop::Order \u203a #total \u203a raises') });
      out.push(runner.testRunCommand(r, 'test/money_test.rb', 'MoneyTest.test_zero'));
      out.push({ ext: rb.extensions, id: rb.identifier, names: rb.testCaseNames, glob: registry.languageTestGlobs(['ruby']), manifests: registry.languageManifests().ruby });
      return JSON.stringify(out, (_k, v) => (v instanceof RegExp ? String(v) : v), 1);
    },
  };
}

describe('ruby from the pack alone', () => {
  it('path: entry, TypeScript the only built-in language: the registry has ruby from the pack', async () => {
    const only = await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(only.ids).toEqual(['typescript', 'ruby']);
    expect(only.rb.pack).toBe('@c4mp/lang-ruby@0.1.1');
    const text = only.probe();
    expect(text.length).toBeGreaterThan(20000);
    expect(text).toContain('"id": "rspec"');
    expect(text).toContain('bundle exec rspec \\"spec/rubyshop/order_spec.rb\\" -e \\"Rubyshop::Order#total raises\\"');
    expect(text).toContain('"this.total"');
    expect(text).toContain('Money.initialize');
  });

  it('ruby is available next to all the built-in languages too (the normal run)', async () => {
    const all = await world(undefined, (l) => l.prepareLanguages(['typescript', 'python', `path:${PACK}`], { anchor: tmp }));
    expect(all.ids.slice(0, 2)).toEqual(['typescript', 'python']);
    expect(all.ids[all.ids.length - 1]).toBe('ruby');
    expect(all.probe()).toBe((await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }))).probe());
  });

  it('the project config and lock name the pack: prepareProjectLanguages loads `ruby` from the lock (path entry)', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'ruby'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { ruby: { pack: '@c4mp/lang-ruby', version: '0.1.1', source: `path:${PACK}`, grammars: { ruby: RUBY_SHA } } },
    });
    let prepared: { languages: string[]; packs: { name: string; version: string; languages: string[] }[] } | undefined;
    const viaLock = await world('typescript', async () => {
      const lang = require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck');
      prepared = await lang.prepareProjectLanguages(tmp);
    });
    expect(prepared!.languages).toEqual(['typescript', 'ruby']);
    expect(prepared!.packs.map((p) => [p.name, p.version, p.languages])).toEqual([['@c4mp/lang-ruby', '0.1.1', ['ruby']]]);
    expect(viaLock.rb.pack).toBe('@c4mp/lang-ruby@0.1.1');
    expect(viaLock.probe()).toBe((await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }))).probe());
  });

  it('a lock that pins other grammar bytes refuses the pack before its code runs', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'ruby'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { ruby: { pack: '@c4mp/lang-ruby', version: '0.1.1', source: `path:${PACK}`, grammars: { ruby: 'a'.repeat(64) } } },
    });
    await expect(world('typescript', async () => {
      await (require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck')).prepareProjectLanguages(tmp);
    })).rejects.toThrow('pack @c4mp/lang-ruby 0.1.1 grammar ruby: sha256 differs from the lock file languages.lock.json');
  });
});
