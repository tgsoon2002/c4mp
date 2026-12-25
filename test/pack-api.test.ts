import {
  PACK_API_VERSION, createPackHost, satisfiesRange, isSemverRange, parseSemver, validatePackManifest,
  type GrammarHandle, type LanguagePack,
} from '../src/languages/packApi';
import { defineLanguage } from '../src/languages/define';
import * as resolveKit from '../src/languages/resolveKit';
import { MODULE_CALLER } from '../src/constants';
import { parseWithGrammar, releaseTree } from '../src/languages/treesitter';
import { TEST_NAME_SEP } from '../src/names';

// Phase 39 LP-2 (b1053): the pack contract. Nothing loads a pack yet; these pin the manifest rules, the version rules
// and the exact host surface (a change to the host keys is a visible API change).

const FILE = 'packs/python/c4mp-pack.json';
const SHA = 'a'.repeat(64);

const manifest = (): Record<string, unknown> => ({
  name: '@c4mp/lang-python',
  version: '1.0.0',
  apiVersion: 1,
  engines: { c4mp: '>=0.11.0' },
  main: 'dist/index.js',
  languages: ['python'],
  grammars: [{ name: 'python', file: 'grammars/python.wasm', sha256: SHA }],
  description: 'Python for c4mp',
  license: 'Apache-2.0',
  repository: 'https://example.invalid/packs',
});

const check = (raw: unknown, c4mpVersion = '0.12.0'): string[] => validatePackManifest(raw, FILE, { c4mpVersion });

describe('validatePackManifest', () => {
  it('accepts a valid manifest', () => {
    expect(check(manifest())).toEqual([]);
  });

  it('accepts a manifest without the optional keys', () => {
    const m = manifest();
    delete m.description; delete m.license; delete m.repository;
    expect(check(m)).toEqual([]);
  });

  it('checks against the running c4mp version by default', () => {
    expect(validatePackManifest(manifest(), FILE)).toEqual([]);
    expect(validatePackManifest({ ...manifest(), engines: { c4mp: '>=999.0.0' } }, FILE)).toEqual([
      expect.stringMatching(/^packs\/python\/c4mp-pack\.json: engines\.c4mp needs c4mp >=999\.0\.0, this is \d+\.\d+\.\d+/),
    ]);
  });

  it.each(['name', 'version', 'apiVersion', 'engines', 'main', 'languages', 'grammars'])('reports a missing %s', (key) => {
    const m = manifest();
    delete m[key];
    expect(check(m)).toEqual([`${FILE}: ${key} is missing`]);
  });

  it('reports every problem at once', () => {
    expect(check({ license: 3 })).toEqual([
      `${FILE}: name is missing`,
      `${FILE}: version is missing`,
      `${FILE}: apiVersion is missing`,
      `${FILE}: engines is missing`,
      `${FILE}: main is missing`,
      `${FILE}: languages is missing`,
      `${FILE}: grammars is missing`,
      `${FILE}: license must be a string, got 3`,
    ]);
  });

  it('refuses a non-object', () => {
    expect(check([])).toEqual([`${FILE}: must be a JSON object, got []`]);
    expect(check(null)).toEqual([`${FILE}: must be a JSON object, got null`]);
  });

  it('refuses another pack API version, saying which side to update', () => {
    expect(check({ ...manifest(), apiVersion: 2 })).toEqual([`${FILE}: apiVersion needs pack API 2, this c4mp has 1 (update c4mp)`]);
    expect(check({ ...manifest(), apiVersion: '1' })).toEqual([`${FILE}: apiVersion must be a whole number from 1, got "1"`]);
    expect(check({ ...manifest(), apiVersion: 0 })).toEqual([`${FILE}: apiVersion must be a whole number from 1, got 0`]);
  });

  it('refuses a c4mp outside engines.c4mp', () => {
    expect(check({ ...manifest(), engines: { c4mp: '>=0.14.0' } })).toEqual([`${FILE}: engines.c4mp needs c4mp >=0.14.0, this is 0.12.0`]);
    expect(check({ ...manifest(), engines: { c4mp: '^0.11.0' } })).toEqual([`${FILE}: engines.c4mp needs c4mp ^0.11.0, this is 0.12.0`]);
    expect(check({ ...manifest(), engines: { c4mp: '~0.12.0' } })).toEqual([]);
  });

  it('refuses a bad engines value or range', () => {
    expect(check({ ...manifest(), engines: '>=0.1.0' })).toEqual([`${FILE}: engines must be an object like { "c4mp": ">=0.13.0" }, got ">=0.1.0"`]);
    expect(check({ ...manifest(), engines: { node: '>=18' } })).toEqual([`${FILE}: engines.c4mp is missing`]);
    expect(check({ ...manifest(), engines: { c4mp: '0.x' } })).toEqual([`${FILE}: engines.c4mp must be a range ^x.y.z, ~x.y.z, >=x.y.z or x.y.z, got "0.x"`]);
  });

  it('refuses bad sha256 text', () => {
    for (const sha256 of ['A'.repeat(64), 'a'.repeat(63), 'g'.repeat(64), 42]) {
      const m = { ...manifest(), grammars: [{ name: 'python', file: 'grammars/python.wasm', sha256 }] };
      expect(check(m)).toEqual([`${FILE}: grammars[0].sha256 must be 64 lowercase hex characters, got ${JSON.stringify(sha256)}`]);
    }
  });

  it('checks each grammar entry', () => {
    const m = { ...manifest(), grammars: [{ name: 'python', file: '../python.wasm', sha256: SHA }, { name: 'python' }, 'x'] };
    expect(check(m)).toEqual([
      `${FILE}: grammars[0].file must be a path inside the pack (no leading /, no .., / as separator), got "../python.wasm"`,
      `${FILE}: grammars[1].name "python" is listed twice`,
      `${FILE}: grammars[1].file is missing`,
      `${FILE}: grammars[1].sha256 is missing`,
      `${FILE}: grammars[2] must be an object { name, file, sha256 }, got "x"`,
    ]);
    expect(check({ ...manifest(), grammars: [] })).toEqual([`${FILE}: grammars must be a non-empty list of { name, file, sha256 }, got []`]);
  });

  it('checks name, version, main and languages', () => {
    expect(check({ ...manifest(), name: 'Lang Python' })).toEqual([`${FILE}: name must be an npm package name like "@c4mp/lang-python", got "Lang Python"`]);
    expect(check({ ...manifest(), version: '1.0' })).toEqual([`${FILE}: version must be a semver version like "1.0.0", got "1.0"`]);
    expect(check({ ...manifest(), main: '/abs/index.js' })).toEqual([`${FILE}: main must be a path inside the pack (no leading /, no .., / as separator), got "/abs/index.js"`]);
    expect(check({ ...manifest(), languages: [] })).toEqual([`${FILE}: languages must be a non-empty list of language ids, got []`]);
    expect(check({ ...manifest(), languages: ['python', 'Py', 'python'] })).toEqual([
      `${FILE}: languages[1] must be a language id like "python", got "Py"`,
      `${FILE}: languages[2] "python" is listed twice`,
    ]);
  });

  it('keeps unknown keys and reports them as notes, not problems', () => {
    const raw = { ...manifest(), homepage: 'x', grammars: [{ name: 'python', file: 'grammars/python.wasm', sha256: SHA, abi: 14 }] };
    const notes: string[] = [];
    expect(validatePackManifest(raw, FILE, { c4mpVersion: '0.12.0', notes })).toEqual([]);
    expect(notes).toEqual([
      `${FILE}: unknown key "homepage" kept (known: name, version, apiVersion, engines, main, languages, grammars, description, license, repository)`,
      `${FILE}: grammars[0]: unknown key "abi" kept (known: name, file, sha256)`,
    ]);
    expect(raw.homepage).toBe('x');
  });
});

describe('semver subset', () => {
  it.each([
    ['1.2.3', '1.2.3', true], ['1.2.4', '1.2.3', false],
    ['1.2.3', '>=1.2.3', true], ['9.0.0', '>=1.2.3', true], ['1.2.2', '>=1.2.3', false],
    ['1.9.9', '^1.2.3', true], ['2.0.0', '^1.2.3', false], ['2.0.0-rc.1', '^1.2.3', false], ['1.2.2', '^1.2.3', false],
    ['0.2.9', '^0.2.3', true], ['0.3.0', '^0.2.3', false],
    ['0.0.3', '^0.0.3', true], ['0.0.4', '^0.0.3', false],
    ['1.2.9', '~1.2.3', true], ['1.3.0', '~1.2.3', false],
    ['1.0.0-beta', '>=1.0.0', false], ['1.0.0', '>=1.0.0-beta', true], ['1.0.0-beta.2', '>=1.0.0-beta.10', false],
    ['1.0.0+build.5', '1.0.0', true],
  ])('%s in %s: %s', (version, range, want) => {
    expect(satisfiesRange(version, range)).toBe(want);
  });

  it('reads only the supported forms', () => {
    expect(isSemverRange('>= 0.13.0')).toBe(true);
    for (const r of ['*', '1.x', '>1.0.0', '<=1.0.0', '1.0', '^1', '1.0.0 || 2.0.0', '']) expect(isSemverRange(r)).toBe(false);
    expect(parseSemver('01.0.0')).toBeNull();
    expect(() => satisfiesRange('1.0', '>=1.0.0')).toThrow('not a semver version: "1.0"');
    expect(() => satisfiesRange('1.0.0', '1.x')).toThrow('not a supported semver range: "1.x"');
  });
});

describe('createPackHost', () => {
  const pythonGrammar = { name: 'fake python grammar' };
  const handle: GrammarHandle = () => pythonGrammar;

  it('exposes exactly the kit of pack API 1', () => {
    expect(Object.keys(createPackHost({})).sort()).toEqual([
      'MODULE_CALLER', 'TEST_NAME_SEP', 'apiVersion', 'collectImports', 'collectNameUses', 'countLines', 'createCallsCollector',
      'createOutlineBuilder', 'createOwnerSweep', 'defineLanguage', 'grammar', 'log', 'nodePosition', 'ownRefNames', 'parseWithGrammar', 'releaseTree',
      'resolveKit', 'sortElements',
    ]);
  });

  it('hands out the core kit itself', () => {
    const host = createPackHost({});
    expect(host.apiVersion).toBe(PACK_API_VERSION);
    expect(host.defineLanguage).toBe(defineLanguage);
    expect(host.resolveKit.createResolverKit).toBe(resolveKit.createResolverKit);
    expect(host.resolveKit.internal).toBe(resolveKit.internal);
    expect(host.MODULE_CALLER).toBe(MODULE_CALLER);
    expect(host.TEST_NAME_SEP).toBe(TEST_NAME_SEP);
    expect(host.releaseTree).toBe(releaseTree);
    expect(host.parseWithGrammar).toBe(parseWithGrammar);
    expect(Object.isFrozen(host)).toBe(true);
    expect(() => host.log('pack-test', 'event', { a: 1 })).not.toThrow();
  });

  it('gives the pack its own grammars and throws for any other name', () => {
    const host = createPackHost({ python: handle });
    expect(host.grammar('python')).toBe(handle);
    expect(host.grammar('python')()).toBe(pythonGrammar);
    expect(() => host.grammar('rust')).toThrow('pack grammar "rust" is not loaded (this pack has: python)');
    expect(() => host.grammar('toString')).toThrow('pack grammar "toString" is not loaded');
    expect(() => createPackHost({}).grammar('python')).toThrow('(this pack has: none)');
  });

  it('runs a pack entry against the host', () => {
    const pack: LanguagePack = {
      apiVersion: 1,
      create: (host) => [{
        id: 'fake', extensions: ['.fake'], grammar: host.grammar('python'), smoke: [], outlineTypes: false,
        outline: (_tree, file, code) => ({ file, elements: [], lines: host.countLines(code) } as never),
      }],
    };
    const specs = pack.create(createPackHost({ python: handle }));
    const desc = defineLanguage(specs[0]);
    expect(desc.id).toBe('fake');
    expect(specs[0].grammar!()).toBe(pythonGrammar);
  });
});
