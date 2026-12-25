import { defineLanguage } from '../src/languages/define';
import { builtinGrammar } from '../src/languages/webTreeSitter';
import {
  activeRegistry, buildRegistry, hashCommentExtensions, isLanguageEntryForm, languageIgnoreDirs, languageManifests, languageTestGlobs,
  loadedLanguageIds, LANGUAGES_NOT_PREPARED, typeOutlineExtensions,
} from '../src/languages/registry';
import { builtinLanguageIds, builtinTypescriptExtensions, ensureLanguagesReady, knownLanguageIds } from '../src/languages/builtin';
import { FILE_ONLY_ID } from '../src/constants';
import { handlerFor } from '../src/languages';

// R3 (b188): a language is one descriptor; the registry derives everything else from the list.
describe('language registry', () => {
  const LANGUAGES = activeRegistry();
  // A fake language: one descriptor, reusing the python grammar so it can really parse.
  const fake = defineLanguage({
    id: 'fake',
    extensions: ['.fk'],
    grammar: builtinGrammar('python'),
    manifests: { 'fake.toml': 'Fake (Toml)' },
    suffixManifests: { '.fkproj': 'Fake (Project)' },
    ignoreDirs: ['fake-out'],
    smoke: [{ grammar: 'python', snippet: 'x = 1\n', want: ['module'] }],
    outline: (tree, file, code) => ({ file, lineCount: code.split('\n').length, parseError: tree.rootNode.hasError, elements: [] }),
    outlineTypes: false,
  });

  it('derives ids, handlers, extensions, manifests, ignores and smoke list from one descriptor', () => {
    const reg = buildRegistry([...LANGUAGES.descriptors, fake]);
    expect(reg.ids).toEqual([...LANGUAGES.ids, 'fake']);
    expect(reg.handlers.fake).toBe(fake);
    expect(reg.extensions.fake).toEqual(['.fk']);
    expect(reg.manifests.fake).toEqual({ files: { 'fake.toml': 'Fake (Toml)' }, suffixes: { '.fkproj': 'Fake (Project)' } });
    expect(reg.ignoreDirs.fake).toEqual(['fake-out']);
    expect(reg.smoke[reg.smoke.length - 1]).toMatchObject({ label: 'fake', grammar: 'python' });
  });

  it('fills the defaults: grammar parse, no imports, a resolver that answers unresolved', () => {
    expect(handlerFor('a/b.fk', [fake])).toBe(fake);
    const tree = fake.parse('def f():\n  pass\n', 'a/b.fk');
    expect(tree.rootNode.hasError).toBe(false);
    expect(fake.imports(tree)).toEqual([]);
    expect(fake.createResolver('/repo', ['a/b.fk'])('a/b.fk', 'x')).toEqual({ status: 'unresolved' });
    expect('calls' in fake).toBe(false);
  });

  // b573: retryMacros is a second parse, only for a file with errors, kept only when it has fewer errors.
  const retrying = defineLanguage({
    id: 'fake-retry', extensions: ['.fkr'], grammar: builtinGrammar('python'), smoke: [], outlineTypes: false,
    retryMacros: /\bMACRO\b|\bKEEP\b/g,
    outline: (tree, file, code) => ({ file, lineCount: code.split('\n').length, parseError: tree.rootNode.hasError, elements: [] }),
  });

  it('retryMacros: a file with errors is parsed again with the matches blanked, lines and columns kept', () => {
    const tree = retrying.parse('x = 1\nMACRO def f():\n  pass\n', 'a.fkr');
    expect(tree.rootNode.hasError).toBe(false);
    const fn = tree.rootNode.descendantsOfType('function_definition')[0];
    expect([fn.startPosition, fn.childForFieldName('name')!.text]).toEqual([{ row: 1, column: 6 }, 'f']);
  });

  it('retryMacros: a clean file is never blanked; a retry without fewer errors is not kept', () => {
    expect(retrying.parse('MACRO = 1\n', 'a.fkr').rootNode.text).toBe('MACRO = 1\n');
    const broken = 'def f(:\n  KEEP = 1\n';
    const tree = retrying.parse(broken, 'a.fkr');
    expect(tree.rootNode.hasError).toBe(true);
    expect(tree.rootNode.text).toContain('KEEP');
  });

  it('retryMacros function: each retry text is parsed, the tree with the fewest errors kept (b1172)', () => {
    const texts: string[][] = [];
    const several = defineLanguage({
      id: 'fake-retry2', extensions: ['.fkr2'], grammar: builtinGrammar('python'), smoke: [], outlineTypes: false,
      retryMacros: (code) => {
        const out = [code.replace('def f(:', 'def f( '), code.replace('MACRO', '     ')];
        texts.push(out);
        return out;
      },
      outline: (tree, file, code) => ({ file, lineCount: code.split('\n').length, parseError: tree.rootNode.hasError, elements: [] }),
    });
    expect(several.parse('MACRO = 1\n', 'a.fkr2').rootNode.text).toBe('MACRO = 1\n');
    expect(texts).toEqual([]);   // a clean file: no retry
    const tree = several.parse('x = 1\nMACRO def f():\n  pass\n', 'a.fkr2');
    expect(tree.rootNode.hasError).toBe(false);   // the second text is the clean one
    expect(tree.rootNode.descendantsOfType('function_definition')[0].startPosition).toEqual({ row: 1, column: 6 });
  });

  it('retryMacros and blankMacros need the grammar parse', () => {
    const own = { id: 'own', extensions: ['.own'], parse: fake.parse, smoke: [], outline: fake.outline, outlineTypes: false };
    expect(() => defineLanguage({ ...own, retryMacros: /X/g })).toThrow('language own: blankMacros and retryMacros need the grammar parse');
    expect(() => defineLanguage({ ...own, blankMacros: /X/g })).toThrow('language own: blankMacros and retryMacros need the grammar parse');
  });

  it('yieldExtensions must be extensions of the language; a valid list is on the descriptor (C1, b1366)', () => {
    const own = { id: 'own', extensions: ['.y'], parse: fake.parse, smoke: [], outline: fake.outline, outlineTypes: false };
    expect(() => defineLanguage({ ...own, yieldExtensions: ['.x'] })).toThrow("language own: yieldExtensions lists '.x', which is not in extensions");
    expect(defineLanguage({ ...own, yieldExtensions: ['.y'] }).yieldExtensions).toEqual(['.y']);
    expect(defineLanguage(own).yieldExtensions).toBeUndefined();
  });

  it('rejects a repeated id', () => {
    expect(() => buildRegistry([fake, fake])).toThrow('language fake listed twice');
  });

  it('b1054: the per-language lists are functions of the active registry', () => {
    expect(loadedLanguageIds()).toEqual(LANGUAGES.ids);
    expect(knownLanguageIds()).toEqual([...builtinLanguageIds(), FILE_ONLY_ID]);
    expect(builtinTypescriptExtensions()).toEqual(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
    expect(LANGUAGES.extensions.cpp).toEqual(['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.hxx', '.h']);
    // b510: every language but Python lists types in its outline.
    expect(typeOutlineExtensions()).toEqual(LANGUAGES.descriptors.filter((d) => d.id !== 'python').flatMap((d) => d.extensions));
    expect(languageIgnoreDirs()).toEqual({ rust: ['target'], php: ['vendor'], csharp: ['bin', 'obj'], cpp: ['cmake-build-*'],
      swift: ['.build', 'DerivedData', 'Pods'] });
    expect(languageManifests()).toEqual({
      php: { files: { 'composer.json': 'PHP (Composer)' } },
      csharp: { suffixes: { '.csproj': 'C# (.NET)' } },
      swift: { files: { 'Package.swift': 'Swift (SwiftPM)' } },
    });
    // b591 H7: every language has at least one grammar check; labels are unique (one PASS line each).
    expect(LANGUAGES.descriptors.filter((d) => d.smoke.length === 0).map((d) => d.id)).toEqual([]);
    const labels = LANGUAGES.smoke.map((s) => s.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('b591 H2: line comments per language; # only where the descriptor says so', () => {
    expect(Object.fromEntries(LANGUAGES.descriptors.map((d) => [d.id, d.lineComment]))).toEqual({
      typescript: ['//'], python: ['//', '#'], rust: ['//'], csharp: ['//'], php: ['//', '#'], cpp: ['//'], swift: ['//'],
    });
    expect(hashCommentExtensions()).toEqual(['.py', '.php', '.phtml']);
  });

  it('b591 H3: test-file globs per language, in list order; the file-only id has none; an unknown id throws', () => {
    expect(languageTestGlobs([...loadedLanguageIds(), FILE_ONLY_ID])).toEqual(['**/test_*.py', '**/*Tests.cs', '**/*Test.cs', '**/*Test.php']);
    expect(languageTestGlobs(['typescript', FILE_ONLY_ID])).toEqual([]);
    expect(() => languageTestGlobs(['cobol'])).toThrow('languageTestGlobs: unknown language cobol');
  });

  // b1054 LP-3a: the registry is filled at run time.
  describe('run-time registration', () => {
    /** A fresh registry module (its state empty), as an entry point sees it before ensureLanguagesReady. */
    const freshRegistry = (): typeof import('../src/languages/registry') => {
      let mod!: typeof import('../src/languages/registry');
      jest.isolateModules(() => { mod = require('../src/languages/registry'); });
      return mod;
    };

    it('activeRegistry before registerLanguages throws, with the exact text; so does every derived list', () => {
      const reg = freshRegistry();
      expect(LANGUAGES_NOT_PREPARED).toBe(
        'languages are not prepared: the entry point must await prepareLanguages() (src/languages/packs/loader.ts) before using a language');
      expect(() => reg.activeRegistry()).toThrow(LANGUAGES_NOT_PREPARED);
      expect(() => reg.loadedLanguageIds()).toThrow(LANGUAGES_NOT_PREPARED);
      expect(() => reg.typeOutlineExtensions()).toThrow(LANGUAGES_NOT_PREPARED);
      expect(() => reg.languageManifests()).toThrow(LANGUAGES_NOT_PREPARED);
      expect(() => reg.languageTestGlobs(['typescript'])).toThrow(LANGUAGES_NOT_PREPARED);
      expect(reg.languagesRegistered()).toBe(false);
      // Nothing selected, nothing to look up: no throw.
      expect(reg.languageIgnorePatterns(undefined)).toEqual([]);
    });

    it('registerLanguages adds in order; an id registered twice throws and adds nothing', () => {
      const reg = freshRegistry();
      reg.registerLanguages([fake]);
      expect(reg.loadedLanguageIds()).toEqual(['fake']);
      reg.registerLanguages([retrying]);
      expect(reg.loadedLanguageIds()).toEqual(['fake', 'fake-retry']);
      expect(reg.activeRegistry().handlers.fake).toBe(fake);
      expect(() => reg.registerLanguages([fake])).toThrow('language fake listed twice');
      expect(reg.loadedLanguageIds()).toEqual(['fake', 'fake-retry']);
    });

    it('ensureLanguagesReady registers the built-in languages once (a second call adds nothing)', async () => {
      await ensureLanguagesReady();
      await ensureLanguagesReady();
      expect(loadedLanguageIds()).toEqual(builtinLanguageIds());
      expect(builtinLanguageIds()).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift']);
    });
  });

  // b1054 (PHASE_39_PLAN section 5): config `languages` takes any pack spec form; installed or not is the loader's job.
  it.each([
    'typescript', 'files', 'python', 'go', 'my-lang', 'python@^1.2', 'python@1.2.3', 'npm:some-name', 'npm:some-name@1.0.0',
    'npm:@c4mp/lang-python', 'npm:@c4mp/lang-python@^1', 'path:./tools/my-pack', 'path:/abs/pack',
  ])('%s is a language entry form', (entry) => {
    expect(isLanguageEntryForm(entry)).toBe(true);
  });

  it.each(['', 'Python', 'C++', 'two words', '1lang', 'python@', '@c4mp/lang-python', 'npm:', 'npm:Bad Name', 'path:', 'http://x/y'])(
    '%j is not a language entry form', (entry) => {
      expect(isLanguageEntryForm(entry)).toBe(false);
    });
});
