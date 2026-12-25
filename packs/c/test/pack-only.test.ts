import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writePackLock } from '../../../src/languages/packs/lock';
import { projectRepo } from '../../../test/helpers/tmp';
import { CSHOP, PACK } from './helpers';

// b1366 (C3): the C pack alone, as one new process sees it: a fresh module registry, `c` from the pack folder via a `path:`
// entry, and via config + lock + prepareProjectLanguages, then the language through the registry: parse, outline, imports,
// resolve. With a built-in registry that has only TypeScript (C4MP_BUILTIN_LANGUAGES) as the golden run uses. C is not
// built in, so there is no built-in side to compare with: the probe is compared with itself across the two ways to load
// the pack.

const C_SHA = JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars[0].sha256 as string;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-cpack-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

interface World { ids: string[]; c: { pack?: string }; probe(): string }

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
  const c = index.getHandlers(['c'])[0];
  return {
    ids: registry.loadedLanguageIds(),
    c,
    probe: () => {
      const out: unknown[] = [];
      const files = fs.readdirSync(CSHOP, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && /\.[ch]$/.test(e.name))
        .map((e) => path.relative(CSHOP, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
      const resolve = c.createResolver(CSHOP, files);
      for (const f of files) {
        const code = fs.readFileSync(path.join(CSHOP, f), 'utf8');
        const tree = c.parse(code, f);
        try {
          const outline = c.outline(tree, f, code);
          out.push({ f, outline, imports: c.imports(tree) });
          out.push(c.imports(tree).map((i) => resolve(f, i.spec)));
        } finally {
          kit.releaseTree(tree);
        }
      }
      out.push({ ext: c.extensions, yield: c.yieldExtensions, id: c.identifier, manifests: registry.languageManifests().c });
      return JSON.stringify(out, (_k, v) => (v instanceof RegExp ? String(v) : v), 1);
    },
  };
}

describe('c from the pack alone', () => {
  it('path: entry, TypeScript the only built-in language: the registry has c from the pack', async () => {
    const only = await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(only.ids).toEqual(['typescript', 'c']);
    expect(only.c.pack).toBe('@c4mp/lang-c@0.1.0');
    const text = only.probe();
    expect(text.length).toBeGreaterThan(5000);
    expect(text).toContain('"yield": [');
    expect(text).toContain('"deps/minilib/minilib.h"');
    expect(text).toContain('"C (Make)"');
  });

  it('c is available next to all the built-in languages too (the normal run)', async () => {
    const all = await world(undefined, (l) => l.prepareLanguages(['typescript', 'python', `path:${PACK}`], { anchor: tmp }));
    expect(all.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift', 'c']);
    expect(all.probe()).toBe((await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }))).probe());
  });

  it('the project config and lock name the pack: prepareProjectLanguages loads `c` from the lock (path entry)', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'c'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { c: { pack: '@c4mp/lang-c', version: '0.1.0', source: `path:${PACK}`, grammars: { c: C_SHA } } },
    });
    let prepared: { languages: string[]; packs: { name: string; version: string; languages: string[] }[] } | undefined;
    const viaLock = await world('typescript', async () => {
      const lang = require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck');
      prepared = await lang.prepareProjectLanguages(tmp);
    });
    expect(prepared!.languages).toEqual(['typescript', 'c']);
    expect(prepared!.packs.map((p) => [p.name, p.version, p.languages])).toEqual([['@c4mp/lang-c', '0.1.0', ['c']]]);
    expect(viaLock.c.pack).toBe('@c4mp/lang-c@0.1.0');
    expect(viaLock.probe()).toBe((await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }))).probe());
  });

  it('a lock that pins other grammar bytes refuses the pack before its code runs', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'c'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { c: { pack: '@c4mp/lang-c', version: '0.1.0', source: `path:${PACK}`, grammars: { c: 'a'.repeat(64) } } },
    });
    await expect(world('typescript', async () => {
      await (require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck')).prepareProjectLanguages(tmp);
    })).rejects.toThrow('pack @c4mp/lang-c 0.1.0 grammar c: sha256 differs from the lock file languages.lock.json');
  });
});
