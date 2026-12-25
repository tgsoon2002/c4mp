import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writePackLock } from '../../../src/languages/packs/lock';
import type { Container } from '../../../src/types';
import { projectRepo } from '../../../test/helpers/tmp';
import { GOSHOP, PACK } from './helpers';

// b595 (LG-5): the Go pack alone, as one new process sees it: a fresh module registry, `go` from the pack folder via a `path:`
// entry, and via config + lock + prepareProjectLanguages, then the language through the registry: parse, outline, imports,
// calls, resolve, test cases, runner. With a built-in registry that has only TypeScript (C4MP_BUILTIN_LANGUAGES) as the
// golden run uses. Go is not built in, so there is no built-in side to compare with: the probe is compared with itself across
// the two ways to load the pack, and with the committed golden for the parts the golden holds.

const GO_SHA = JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars[0].sha256 as string;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-gopack-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

interface World { ids: string[]; go: { pack?: string }; probe(): string }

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
  const go = index.getHandlers(['go'])[0];
  return {
    ids: registry.loadedLanguageIds(),
    go,
    probe: () => {
      const out: unknown[] = [];
      const files = fs.readdirSync(GOSHOP, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.go'))
        .map((e) => path.relative(GOSHOP, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
        .filter((f) => !f.startsWith('vendor/') && !f.startsWith('testdata/')).sort();
      const resolve = go.createResolver(GOSHOP, files);
      for (const f of files) {
        const code = fs.readFileSync(path.join(GOSHOP, f), 'utf8');
        const tree = go.parse(code, f);
        try {
          const outline = go.outline(tree, f, code);
          const marked = f.endsWith('_test.go') ? cases.markTestCases(outline, code, cases.testCasePattern('go')!) : 0;
          out.push({ f, outline, marked, imports: go.imports(tree), calls: go.calls!(tree, outline) });
          out.push(go.imports(tree).map((i) => resolve(f, i.spec)));
        } finally {
          kit.releaseTree(tree);
        }
      }
      const container = (p: string): Container => ({ id: p, name: p, path: p, tech: 'Go', manifest: 'go.mod' });
      const r = runner.detectTestRunner(GOSHOP, container('.'), 'go');
      out.push({ id: r.id, cmd: runner.testRunCommand(r, 'pkg/money/money_test.go', 'TestNew') });
      out.push({ ext: go.extensions, id: go.identifier, names: go.testCaseNames, glob: registry.languageTestGlobs(['go']), manifests: registry.languageManifests().go });
      return JSON.stringify(out, (_k, v) => (v instanceof RegExp ? String(v) : v), 1);
    },
  };
}

describe('go from the pack alone', () => {
  it('path: entry, TypeScript the only built-in language: the registry has go from the pack', async () => {
    const only = await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(only.ids).toEqual(['typescript', 'go']);
    expect(only.go.pack).toBe('@c4mp/lang-go@0.1.1');
    const text = only.probe();
    expect(text.length).toBeGreaterThan(20000);
    expect(text).toContain('"id": "go"');
    expect(text).toContain("go test ./$(dirname \\\"pkg/money/money_test.go\\\") -run '^TestNew$'");
    expect(text).toContain('"internal/util/strs.go"');
    expect(text).toContain('"this.note"');
  });

  it('go is available next to all the built-in languages too (the normal run)', async () => {
    const all = await world(undefined, (l) => l.prepareLanguages(['typescript', 'python', `path:${PACK}`], { anchor: tmp }));
    expect(all.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift', 'go']);
    expect(all.probe()).toBe((await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }))).probe());
  });

  it('the project config and lock name the pack: prepareProjectLanguages loads `go` from the lock (path entry)', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'go'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { go: { pack: '@c4mp/lang-go', version: '0.1.1', source: `path:${PACK}`, grammars: { go: GO_SHA } } },
    });
    let prepared: { languages: string[]; packs: { name: string; version: string; languages: string[] }[] } | undefined;
    const viaLock = await world('typescript', async () => {
      const lang = require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck');
      prepared = await lang.prepareProjectLanguages(tmp);
    });
    expect(prepared!.languages).toEqual(['typescript', 'go']);
    expect(prepared!.packs.map((p) => [p.name, p.version, p.languages])).toEqual([['@c4mp/lang-go', '0.1.1', ['go']]]);
    expect(viaLock.go.pack).toBe('@c4mp/lang-go@0.1.1');
    expect(viaLock.probe()).toBe((await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }))).probe());
  });

  it('a lock that pins other grammar bytes refuses the pack before its code runs', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'go'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { go: { pack: '@c4mp/lang-go', version: '0.1.1', source: `path:${PACK}`, grammars: { go: 'a'.repeat(64) } } },
    });
    await expect(world('typescript', async () => {
      await (require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck')).prepareProjectLanguages(tmp);
    })).rejects.toThrow('pack @c4mp/lang-go 0.1.1 grammar go: sha256 differs from the lock file languages.lock.json');
  });
});
