import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writePackLock } from '../../../src/languages/packs/lock';
import type { Container } from '../../../src/types';
import { projectRepo } from '../../../test/helpers/tmp';

// LP-8a (b1061): the Rust pack alone. Each test builds a fresh module registry (as one new process sees it) where the
// built-in rust descriptor is NOT registered (C4MP_BUILTIN_LANGUAGES=typescript) and rust comes from the pack
// folder, then runs the language through the registry: parse, outline, imports, calls, resolve, test cases and the
// cargo runner. The same probe on the built-in handler must give the same text.

const PACK = path.resolve(__dirname, '..');
const PROJECT = path.resolve(PACK, '..', '..');
const FIXTURES = path.join(PROJECT, 'test', 'fixtures');
const RUST_SHA = JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars[0].sha256 as string;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-rspack-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

interface World {
  ids: string[];
  rust: { pack?: string };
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
  const rust = index.getHandlers(['rust'])[0];
  return {
    ids: registry.loadedLanguageIds(),
    rust,
    probe: () => {
      const out: unknown[] = [];
      const probeRepo = (root: string, files: string[]): void => {
        const resolve = rust.createResolver(root, files);
        for (const f of files) {
          const code = fs.readFileSync(path.join(root, f), 'utf8');
          const tree = rust.parse(code, f);
          try {
            const outline = rust.outline(tree, f, code);
            const pattern = cases.testCasePattern('rust')!;
            const marked = f.includes('tests/') ? cases.markTestCases(outline, code, pattern) : 0;
            out.push({ f, outline, marked, imports: rust.imports(tree), calls: rust.calls!(tree, outline) });
            out.push(rust.imports(tree).map((i) => resolve(f, i.spec)));
          } finally {
            kit.releaseTree(tree);
          }
        }
      };
      probeRepo(path.join(FIXTURES, 'rustshop'), ['src/lib.rs', 'src/shop.rs', 'src/util/fmt.rs', 'src/util/mod.rs', 'tests/orders.rs']);
      probeRepo(path.join(PACK, 'test', 'fixtures', 'callshop'), ['src/lib.rs', 'src/models.rs', 'src/util/fmt.rs', 'src/util/mod.rs']);
      probeRepo(path.join(PACK, 'test', 'fixtures', 'cargoshop'), ['crates/app/src/main.rs', 'crates/app/src/cli.rs', 'crates/app/src/a/mod.rs', 'crates/app/src/a/b.rs', 'crates/core/src/lib.rs', 'crates/core/src/pricing.rs', 'crates/core/src/internal.rs', 'crates/app/tests/it.rs']);
      const container = (p: string): Container => ({ id: p, name: p, path: p, tech: 'Unknown', manifest: null });
      for (const [repo, dir] of [[path.join(FIXTURES, 'test-runners'), 'cargo'], [FIXTURES, 'rustshop']] as const) {
        const r = runner.detectTestRunner(repo, container(dir), 'rust');
        out.push({ dir, id: r.id, cmd: runner.testRunCommand(r, `${dir}/tests/orders.rs`, 'tests.total_doubles'), reason: 'reason' in r ? r.reason : null });
      }
      const cfg = runner.detectTestRunner(FIXTURES, container('rustshop'), 'rust', 'cargo nextest run {name}');
      out.push(runner.testRunCommand(cfg, 'rustshop/tests/orders.rs', 'total_doubles'));
      out.push({ ext: rust.extensions, ignore: registry.languageIgnoreDirs().rust, id: rust.identifier, names: rust.testCaseNames, glob: registry.languageTestGlobs(['rust']), hash: registry.hashCommentExtensions().filter((e) => e === '.rs') });
      return JSON.stringify(out, (_k, v) => (v instanceof RegExp ? String(v) : v), 1);
    },
  };
}

const builtinWorld = (): Promise<World> => world(undefined, (l) => l.prepareLanguages(['typescript', 'rust'], { anchor: tmp }));

describe('rust from the pack alone', () => {
  it('path: entry, built-in rust left out: the registry has rust from the pack and the probe equals the built-in one', async () => {
    const base = await builtinWorld();
    expect(base.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
    expect(base.rust.pack).toBeUndefined();

    const only = await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(only.ids).toEqual(['typescript', 'rust']);
    expect(only.rust.pack).toBe('@c4mp/lang-rust@0.1.0');
    const text = only.probe();
    expect(text.length).toBeGreaterThan(5000);
    expect(text).toContain('"id": "cargo"');
    expect(text).toContain('cargo test \\"tests::total_doubles\\"');
    expect(text).toBe((await builtinWorld()).probe());
  });

  it('the project config and lock name the pack: prepareProjectLanguages loads `rust` from the lock (path entry)', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'rust'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { rust: { pack: '@c4mp/lang-rust', version: '0.1.0', source: `path:${PACK}`, grammars: { rust: RUST_SHA } } },
    });
    let prepared: { languages: string[]; packs: { name: string; version: string; languages: string[] }[] } | undefined;
    const only = await world('typescript', async () => {
      const lang = require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck');
      prepared = await lang.prepareProjectLanguages(tmp);
    });
    expect(prepared!.languages).toEqual(['typescript', 'rust']);
    expect(prepared!.packs.map((p) => [p.name, p.version, p.languages])).toEqual([['@c4mp/lang-rust', '0.1.0', ['rust']]]);
    expect(only.rust.pack).toBe('@c4mp/lang-rust@0.1.0');
    expect(only.probe()).toBe((await builtinWorld()).probe());
  });

  it('a lock that pins other grammar bytes refuses the pack before its code runs', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'rust'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { rust: { pack: '@c4mp/lang-rust', version: '0.1.0', source: `path:${PACK}`, grammars: { rust: 'a'.repeat(64) } } },
    });
    await expect(world('typescript', async () => {
      await (require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck')).prepareProjectLanguages(tmp);
    })).rejects.toThrow('pack @c4mp/lang-rust 0.1.0 grammar rust: sha256 differs from the lock file languages.lock.json');
  });

  it('LP-9a (b1200): with the built-in rust registered, the pack replaces it (an installed pack wins)', async () => {
    const w = await world(undefined, (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(w.rust.pack).toMatch(/^@c4mp\/lang-rust@/);
    expect(w.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
  });
});
