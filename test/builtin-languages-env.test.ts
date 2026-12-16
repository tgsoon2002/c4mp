import * as path from 'path';
import { BUILTIN_LANGUAGES_ENV, builtinLanguageIds, builtinLanguages } from '../src/languages/builtin';

// LP-7 (b1060): C4MP_BUILTIN_LANGUAGES leaves built-in languages out of a run, so a language can be given by its pack
// alone (the parity runs of packs/<id>). Honoured outside production only; a wrong list is an error, never ignored.

const PACK_PYTHON = path.resolve(__dirname, '..', 'packs', 'python');
const saved = { env: process.env[BUILTIN_LANGUAGES_ENV], node: process.env.NODE_ENV };
function set(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
afterEach(() => { set(BUILTIN_LANGUAGES_ENV, saved.env); set('NODE_ENV', saved.node); });

describe('C4MP_BUILTIN_LANGUAGES', () => {
  it('unset or empty: every carried built-in language', () => {
    delete process.env[BUILTIN_LANGUAGES_ENV];
    const all = builtinLanguageIds();
    expect(all).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
    process.env[BUILTIN_LANGUAGES_ENV] = '  ';
    expect(builtinLanguageIds()).toEqual(all);
  });

  it('keeps only the listed ids, in the built-in order', () => {
    process.env[BUILTIN_LANGUAGES_ENV] = 'typescript';
    expect(builtinLanguageIds()).toEqual(['typescript']);
    process.env[BUILTIN_LANGUAGES_ENV] = ' rust , typescript ';
    expect(builtinLanguages().map((d) => d.id)).toEqual(['typescript', 'rust']);
  });

  it('is ignored in production', () => {
    process.env.NODE_ENV = 'production';
    process.env[BUILTIN_LANGUAGES_ENV] = 'typescript';
    expect(builtinLanguageIds()).toContain('python');
  });

  it('an id that is not built in, or a list without typescript, is an error', () => {
    process.env[BUILTIN_LANGUAGES_ENV] = 'typescript,go';
    expect(() => builtinLanguages()).toThrow("C4MP_BUILTIN_LANGUAGES: 'go' is not a built-in language (built in: typescript, python, rust, csharp, php, cpp, swift)");
    process.env[BUILTIN_LANGUAGES_ENV] = 'python';
    expect(() => builtinLanguages()).toThrow("C4MP_BUILTIN_LANGUAGES: must keep typescript (TypeScript is always built in), got 'python'");
  });
});

describe('the loader and a left-out built-in language', () => {
  async function prepare(entries: string[], builtin: string | undefined): Promise<{ ids: string[]; pack: (string | undefined)[] }> {
    jest.resetModules();
    set(BUILTIN_LANGUAGES_ENV, builtin);
    const loader = require('../src/languages/packs/loader') as typeof import('../src/languages/packs/loader');
    await loader.prepareLanguages(entries, { anchor: PACK_PYTHON });
    const registry = require('../src/languages/registry') as typeof import('../src/languages/registry');
    return { ids: registry.loadedLanguageIds(), pack: registry.activeRegistry().descriptors.filter((d) => d.id === 'python').map((d) => d.pack) };
  }

  it('a pack that declares python is accepted when python is left out, and (LP-9a) replaces the built-in while it is registered', async () => {
    const left = await prepare(['typescript', `path:${PACK_PYTHON}`], 'typescript');
    expect(left.ids).toEqual(['typescript', 'python']);
    expect(left.pack).toEqual(['@c4mp/lang-python@0.1.0']);
    const kept = await prepare(['typescript', `path:${PACK_PYTHON}`], undefined);
    expect(kept.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
    expect(kept.pack).toEqual(['@c4mp/lang-python@0.1.0']);
  });

  it('with python left out and no pack, python is not installed (never silently built in)', async () => {
    await expect(prepare(['typescript', 'python'], 'typescript')).rejects.toThrow("language 'python' is not installed: ");
  });
});
