import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writePackLock } from '../../../src/languages/packs/lock';
import { projectRepo } from '../../../test/helpers/tmp';
import { PACK, SHSHOP } from './helpers';

// b1370 (S1): the Shell pack alone, as one new process sees it: a fresh module registry, `shell` from the pack folder via
// a `path:` entry, and via config + lock + prepareProjectLanguages, then the language through the registry: parse,
// outline, imports, resolve. Shell is not built in, so the probe is compared with itself across the ways to load the pack.

const BASH_SHA = JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars[0].sha256 as string;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-shpack-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

interface World { ids: string[]; sh: { pack?: string }; probe(): string }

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
  const sh = index.getHandlers(['shell'])[0];
  return {
    ids: registry.loadedLanguageIds(),
    sh,
    probe: () => {
      const out: unknown[] = [];
      const files = fs.readdirSync(SHSHOP, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && /\.(?:sh|bash)$/.test(e.name))
        .map((e) => path.relative(SHSHOP, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
      const resolve = sh.createResolver(SHSHOP, files);
      for (const f of files) {
        const code = fs.readFileSync(path.join(SHSHOP, f), 'utf8');
        const tree = sh.parse(code, f);
        try {
          out.push({ f, outline: sh.outline(tree, f, code), imports: sh.imports(tree) });
          out.push(sh.imports(tree).map((i) => resolve(f, i.spec)));
        } finally {
          kit.releaseTree(tree);
        }
      }
      out.push({ ext: sh.extensions, id: sh.identifier });
      return JSON.stringify(out, (_k, v) => (v instanceof RegExp ? String(v) : v), 1);
    },
  };
}

const alone = (): Promise<World> => world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));

describe('shell from the pack alone', () => {
  it('path: entry, TypeScript the only built-in language: the registry has shell from the pack', async () => {
    const only = await alone();
    expect(only.ids).toEqual(['typescript', 'shell']);
    expect(only.sh.pack).toBe('@c4mp/lang-shell@0.1.0');
    const text = only.probe();
    expect(text).toContain('"cart_total"');
    expect(text).toContain('"target": "lib/util.sh"');
    expect(text).toContain('"name": "SCRIPT_DIR"');   // a value of scripts/deploy.sh
  });

  it('shell is available next to all the built-in languages too (the normal run)', async () => {
    const all = await world(undefined, (l) => l.prepareLanguages(['typescript', 'python', `path:${PACK}`], { anchor: tmp }));
    expect(all.ids).toContain('shell');
    expect(all.probe()).toBe((await alone()).probe());
  });

  it('the project config and lock name the pack: prepareProjectLanguages loads `shell` from the lock (path entry)', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'shell'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { shell: { pack: '@c4mp/lang-shell', version: '0.1.0', source: `path:${PACK}`, grammars: { bash: BASH_SHA } } },
    });
    let prepared: { languages: string[] } | undefined;
    const viaLock = await world('typescript', async () => {
      const lang = require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck');
      prepared = await lang.prepareProjectLanguages(tmp);
    });
    expect(prepared!.languages).toEqual(['typescript', 'shell']);
    expect(viaLock.sh.pack).toBe('@c4mp/lang-shell@0.1.0');
    expect(viaLock.probe()).toBe((await alone()).probe());
  });

  it('a lock that pins other grammar bytes refuses the pack before its code runs', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'shell'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { shell: { pack: '@c4mp/lang-shell', version: '0.1.0', source: `path:${PACK}`, grammars: { bash: 'a'.repeat(64) } } },
    });
    await expect(world('typescript', async () => {
      await (require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck')).prepareProjectLanguages(tmp);
    })).rejects.toThrow('pack @c4mp/lang-shell 0.1.0 grammar bash: sha256 differs from the lock file languages.lock.json');
  });
});
