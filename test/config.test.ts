import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadConfig, initConfig, DEFAULT_CONFIG } from '../src/config';
import { CONFIG_FILE, LEGACY_CONFIG_FILE } from '../src/constants';
import { runCli } from './helpers/runCli';

describe('config', () => {
  let tempDir: string;
  const originalEnv = process.env;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(__dirname, 'config-test-'));
    process.env = { ...originalEnv };
    delete process.env.C4PM_LANGUAGES;
    delete process.env.C4PM_IGNORE;
    delete process.env.C4PM_STORE;
    delete process.env.C4PM_SPRINT;
    delete process.env.C4PM_FAIL_ON;
    delete process.env.C4PM_ARCHITECTURE_DIR;
    delete process.env.C4PM_VIEW_ON_COMMIT;
    delete process.env.C4PM_FILE_ONLY;
    delete process.env.C4PM_TESTS;
    delete process.env.C4PM_LAYERS_SKIP;
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    process.env = originalEnv;
  });

  describe('DEFAULT_CONFIG', () => {
    it('has correct default values', () => {
      expect(DEFAULT_CONFIG).toEqual({
        languages: ['typescript'],
        ignore: [],
        store: null,
        sprint: null,
        failOn: 'none',
        architectureDir: null,
        viewOnCommit: true,
      });
    });
  });

  describe('loadConfig', () => {
    it('returns defaults when no config exists', () => {
      const config = loadConfig(tempDir);
      expect(config).toEqual(DEFAULT_CONFIG);
      // Ensure it's a fresh object, not the same reference
      expect(config).not.toBe(DEFAULT_CONFIG);
    });

    it('loads config from file', () => {
      const fileConfig = {
        languages: ['python'],
        ignore: ['test/fixtures'],
        store: '/tmp/store',
        sprint: 'S15',
        failOn: 'critical' as const,
      };
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify(fileConfig));

      const config = loadConfig(tempDir);
      expect(config).toEqual({ ...fileConfig, architectureDir: null, viewOnCommit: true });
    });

    it('Phase 35 B2: .c4mprc.json is read first; the legacy .c4pmrc.json only when the new file is absent', () => {
      fs.writeFileSync(path.join(tempDir, LEGACY_CONFIG_FILE), JSON.stringify({ sprint: 'old' }));
      expect(loadConfig(tempDir).sprint).toBe('old');
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify({ sprint: 'new' }));
      expect(loadConfig(tempDir).sprint).toBe('new');
    });

    it('env vars beat file config', () => {
      const fileConfig = {
        languages: ['python'],
        ignore: ['test'],
      };
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify(fileConfig));

      process.env.C4PM_LANGUAGES = 'typescript,python';
      process.env.C4PM_IGNORE = 'node_modules';

      const config = loadConfig(tempDir);
      expect(config.languages).toEqual(['typescript', 'python']);
      expect(config.ignore).toEqual(['node_modules']);
    });

    it('CLI config beats env vars and file', () => {
      const fileConfig = {
        languages: ['python'],
        ignore: ['test'],
      };
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify(fileConfig));

      process.env.C4PM_LANGUAGES = 'typescript,python';
      process.env.C4PM_IGNORE = 'node_modules';

      const config = loadConfig(tempDir, {
        languages: ['python'],
        ignore: ['dist'],
      });
      expect(config.languages).toEqual(['python']);
      expect(config.ignore).toEqual(['dist']);
    });

    it.each([
      ['loads architectureDir from file', undefined, undefined, 'Documents/C4'],
      ['env architectureDir beats file config', 'Docs/C4', undefined, 'Docs/C4'],
      ['CLI architectureDir beats env and file', 'Docs/C4', 'cli/C4', 'cli/C4'],
    ])('%s', (_title, env, cli, expected) => {
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify({ architectureDir: 'Documents/C4' }));
      if (env) process.env.C4PM_ARCHITECTURE_DIR = env;
      expect(loadConfig(tempDir, cli ? { architectureDir: cli } : undefined).architectureDir).toBe(expected);
    });

    it.each([
      ['normalizes ignore paths: strips leading ./ and trailing /', { cli: ['./test/fixtures/', 'src/', './app'] }],
      ['normalizes ignore paths from env', { env: './test/fixtures/, ./src/, app/' }],
      ['normalizes ignore paths from file', { file: ['./test/fixtures/', './src/', 'app/'] }],
    ])('%s', (_title, from: { cli?: string[]; env?: string; file?: string[] }) => {
      if (from.file) fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify({ ignore: from.file }));
      if (from.env) process.env.C4PM_IGNORE = from.env;
      expect(loadConfig(tempDir, from.cli ? { ignore: from.cli } : undefined).ignore).toEqual(['test/fixtures', 'src', 'app']);
    });

    it.each<[string, unknown, RegExp]>([
      ['throws on a language entry of no valid form in file', { languages: ['typescript', 'Go Lang'] },
        /.c4mprc.json.*invalid language "Go Lang" \(valid: typescript, .*, files, or a pack: <id>, <id>@<range>, npm:<package>\[@<version>\], path:<folder>\)/],
      ['throws on non-array languages in file', { languages: 'typescript' }, /.c4mprc.json.*languages must be an array/],
      ['throws on non-array ignore in file', { ignore: 'test' }, /.c4mprc.json.*ignore must be an array/],
      ['throws on invalid fileOnlyExtensions in file', { fileOnlyExtensions: ['java'] }, /fileOnlyExtensions/],
      ['throws on invalid failOn in file', { failOn: 'error' }, /.c4mprc.json.*failOn must be 'critical', 'warning', or 'none'/],
    ])('%s', (_title, fileConfig, error) => {
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify(fileConfig));
      expect(() => loadConfig(tempDir)).toThrow(error);
    });

    it.each([
      ['throws on a language entry of no valid form in env', 'C4PM_LANGUAGES', 'typescript,C++', /env.*invalid language "C\+\+"/],
      ['throws on invalid failOn in env', 'C4PM_FAIL_ON', 'fatal', /env.*failOn must be 'critical', 'warning', or 'none'/],
    ])('%s', (_title, name, value, error) => {
      process.env[name] = value;
      expect(() => loadConfig(tempDir)).toThrow(error);
    });

    it('throws on a language entry of no valid form in CLI', () => {
      expect(() => loadConfig(tempDir, { languages: ['typescript', 'npm:'] })).toThrow(
        /cli.*invalid language "npm:"/,
      );
    });

    // b1054 (Phase 39): any pack spec form is valid config; whether the language is built in or its pack installed is
    // the loader's question (prepareLanguages, LP-4a), not the config's.
    it('accepts every language entry form: built-in id, files, a pack id, id@range, npm:, path:', () => {
      const languages = ['typescript', 'files', 'go', 'python@^1.2', 'npm:@c4mp/lang-rust@1.0.0', 'path:./tools/my-pack'];
      expect(loadConfig(tempDir, { languages }).languages).toEqual(languages);
    });

    it('loads fileOnlyExtensions from file; env C4PM_FILE_ONLY beats it; unset leaves the key absent', () => {
      expect('fileOnlyExtensions' in loadConfig(tempDir)).toBe(false);
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify({ fileOnlyExtensions: ['.java'] }));
      expect(loadConfig(tempDir).fileOnlyExtensions).toEqual(['.java']);
      process.env.C4PM_FILE_ONLY = '.go,.cs';
      expect(loadConfig(tempDir).fileOnlyExtensions).toEqual(['.go', '.cs']);
    });

    it('throws on invalid JSON in file with path included', () => {
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), '{ invalid json }');

      expect(() => loadConfig(tempDir)).toThrow(new RegExp(`.c4mprc.json`));
    });

    it('handles empty env vars gracefully', () => {
      process.env.C4PM_LANGUAGES = '';
      process.env.C4PM_IGNORE = '';

      const config = loadConfig(tempDir);
      expect(config.languages).toEqual(['typescript']); // defaults
      expect(config.ignore).toEqual([]);
    });

    it.each([
      ['handles comma-separated env vars with spaces', ' typescript , python '],
      ['handles comma-separated env vars with empty entries', 'typescript,,python,'],
    ])('%s', (_title, env) => {
      process.env.C4PM_LANGUAGES = env;
      expect(loadConfig(tempDir).languages).toEqual(['typescript', 'python']);
    });

    it('returns a fresh object every time', () => {
      const config1 = loadConfig(tempDir);
      const config2 = loadConfig(tempDir);

      expect(config1).toEqual(config2);
      expect(config1).not.toBe(config2);
    });
  });

  describe('viewOnCommit and config.json (P12-T8)', () => {
    const newPath = () => path.join(tempDir, '.c4pm', 'config.json');
    const writeNew = (obj: unknown) => {
      fs.mkdirSync(path.join(tempDir, '.c4pm'), { recursive: true });
      fs.writeFileSync(newPath(), typeof obj === 'string' ? obj : JSON.stringify(obj));
    };
    const writeLegacy = (obj: unknown) =>
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify(obj));

    it('viewOnCommit defaults to true', () => {
      expect(loadConfig(tempDir).viewOnCommit).toBe(true);
    });

    it('reads viewOnCommit=false from new file', () => {
      writeNew({ viewOnCommit: false });
      expect(loadConfig(tempDir, undefined, { configPath: newPath() }).viewOnCommit).toBe(false);
    });

    it('reads viewOnCommit=false from legacy file', () => {
      writeLegacy({ viewOnCommit: false });
      expect(loadConfig(tempDir).viewOnCommit).toBe(false);
      expect(loadConfig(tempDir, undefined, { configPath: newPath() }).viewOnCommit).toBe(false);
    });

    it('new file beats legacy for the same key', () => {
      writeLegacy({ sprint: 'OLD', viewOnCommit: false });
      writeNew({ sprint: 'NEW' });
      const config = loadConfig(tempDir, undefined, { configPath: newPath() });
      expect(config.sprint).toBe('NEW');
      expect(config.viewOnCommit).toBe(false); // legacy-only key still read
    });

    it('legacy-only key is read when new file lacks it', () => {
      writeLegacy({ store: '/legacy/store' });
      writeNew({ sprint: 'S1' });
      const config = loadConfig(tempDir, undefined, { configPath: newPath() });
      expect(config.store).toBe('/legacy/store');
      expect(config.sprint).toBe('S1');
    });

    it('env C4PM_VIEW_ON_COMMIT overrides file; accepts 0/1/true/false; cli beats env', () => {
      writeNew({ viewOnCommit: true });
      process.env.C4PM_VIEW_ON_COMMIT = 'false';
      expect(loadConfig(tempDir, undefined, { configPath: newPath() }).viewOnCommit).toBe(false);
      process.env.C4PM_VIEW_ON_COMMIT = '0';
      expect(loadConfig(tempDir).viewOnCommit).toBe(false);
      process.env.C4PM_VIEW_ON_COMMIT = '1';
      expect(loadConfig(tempDir).viewOnCommit).toBe(true);
      expect(loadConfig(tempDir, { viewOnCommit: false }).viewOnCommit).toBe(false);
    });

    it('bad env value throws naming the variable', () => {
      process.env.C4PM_VIEW_ON_COMMIT = 'maybe';
      expect(() => loadConfig(tempDir)).toThrow(/C4PM_VIEW_ON_COMMIT/);
    });

    it.each(['VIEW_ON_COMMIT', 'LAYERS_SKIP'])('b1109: bad C4MP_%s names C4MP_, bad C4PM_%s names C4PM_', (n) => {
      try {
        process.env['C4MP_' + n] = 'maybe';
        expect(() => loadConfig(tempDir)).toThrow(new RegExp(`env: C4MP_${n} must`));
        delete process.env['C4MP_' + n];
        process.env['C4PM_' + n] = 'maybe';
        expect(() => loadConfig(tempDir)).toThrow(new RegExp(`env: C4PM_${n} must`));
      } finally {
        delete process.env['C4MP_' + n];
      }
    });

    it('non-boolean viewOnCommit in file throws naming the file', () => {
      writeNew({ viewOnCommit: 'yes' });
      expect(() => loadConfig(tempDir, undefined, { configPath: newPath() })).toThrow(
        /config\.json.*viewOnCommit must be a boolean/,
      );
      fs.rmSync(path.join(tempDir, '.c4pm'), { recursive: true, force: true });
      writeLegacy({ viewOnCommit: 1 });
      expect(() => loadConfig(tempDir)).toThrow(/.c4mprc.json.*viewOnCommit must be a boolean/);
    });

    it('invalid JSON in new file names its path', () => {
      writeNew('{ nope }');
      expect(() => loadConfig(tempDir, undefined, { configPath: newPath() })).toThrow(newPath());
    });

    it('configPath given but file missing falls back to legacy silently', () => {
      writeLegacy({ sprint: 'S9' });
      const config = loadConfig(tempDir, undefined, { configPath: newPath() });
      expect(config.sprint).toBe('S9');
    });

    it('omitting opts ignores .c4pm/config.json', () => {
      writeNew({ sprint: 'NEW' });
      expect(loadConfig(tempDir).sprint).toBeNull();
    });
  });

  describe('tests key (Phase 26 T26-1)', () => {
    const FILE_TESTS = { globs: ['spec/'], ignoreReach: ['src/log.ts'], command: 'npx jest {file} -t "{nameRegex}"' };
    const writeFile = (tests: unknown) => fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify({ tests }));

    it('is absent by default (the matcher uses its default globs)', () => {
      expect('tests' in loadConfig(tempDir)).toBe(false);
    });

    it.each([
      ['file only', undefined, undefined, FILE_TESTS],
      ['env sets globs, keeps file ignoreReach and command', 'a/**, b/', undefined, { ...FILE_TESTS, globs: ['a/**', 'b/'] }],
      ['cli beats env', 'a/**', { globs: ['c/'] }, { ...FILE_TESTS, globs: ['c/'] }],
    ])('%s', (_label, env, cli, expected) => {
      writeFile(FILE_TESTS);
      if (env) process.env.C4PM_TESTS = env;
      expect(loadConfig(tempDir, cli ? { tests: cli } : undefined).tests).toEqual(expected);
    });

    it.each([
      [['**/*.test.ts'], /tests must be an object/],
      [{ globs: '**/*.test.ts' }, /tests\.globs must be an array of non-empty strings/],
      [{ ignoreReach: ['src/log.ts', ''] }, /tests\.ignoreReach must be an array of non-empty strings/],
      [{ command: '' }, /tests\.command must be a non-empty string/],
      [{ command: 'pytest {path}' }, /tests\.command has unknown placeholder \{path\} \(valid: \{file\}, \{name\}, \{nameRegex\}\)/],
      [{ noTests: 'yes' }, /tests\.noTests must be true or false/],
      [{ glob: ['x'] }, /tests: unknown key "glob" \(valid: globs, ignoreReach, command, noTests\)/],
    ])('rejects tests %j naming the file', (tests, message) => {
      writeFile(tests);
      expect(() => loadConfig(tempDir)).toThrow(new RegExp(`c4mprc\\.json: ${message.source}`));
    });

    it.each([
      ['flag --tests', ['--tests', 'spec/,**/*_check.ts'], {}],
      ['env C4PM_TESTS', [], { C4PM_TESTS: 'spec/,**/*_check.ts' }],
    ])('config show takes tests.globs from %s', (_label, args, env) => {
      // outside the repo: no anchor above it, so no project config.json is read
      const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-tests-cli-'));
      try {
        const r = runCli(['config', 'show', '--repo', repo, ...args], { env: { ...process.env, ...env } });
        expect(r.stderr).toBe('');
        expect(JSON.parse(r.stdout).tests).toEqual({ globs: ['spec/', '**/*_check.ts'] });
      } finally {
        fs.rmSync(repo, { recursive: true, force: true });
      }
    });
  });

  describe('layers key (b466)', () => {
    const writeFile = (layers: unknown) => fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify({ layers }));

    it('is absent by default (layer-skip off)', () => {
      expect('layers' in loadConfig(tempDir)).toBe(false);
    });

    it.each([
      ['file only', undefined, undefined, { skip: true }],
      ['env C4PM_LAYERS_SKIP beats file (0)', '0', undefined, { skip: false }],
      ['env accepts true', 'true', undefined, { skip: true }],
      ['cli beats env', 'false', { skip: true }, { skip: true }],
    ])('%s', (_label, env, cli, expected) => {
      writeFile({ skip: true });
      if (env) process.env.C4PM_LAYERS_SKIP = env;
      expect(loadConfig(tempDir, cli ? { layers: cli } : undefined).layers).toEqual(expected);
    });

    it('env C4PM_LAYERS_SKIP rejects other words', () => {
      process.env.C4PM_LAYERS_SKIP = 'maybe';
      expect(() => loadConfig(tempDir)).toThrow(/env: C4PM_LAYERS_SKIP must be 'true', 'false', '1' or '0', got "maybe"/);
    });

    it.each([
      [true, /layers must be an object with keys skip/],
      [{ skip: 'yes' }, /layers\.skip must be true or false/],
      [{ x: true }, /layers: unknown key "x" \(valid: skip\)/],
    ])('rejects layers %j naming the file', (layers, message) => {
      writeFile(layers);
      expect(() => loadConfig(tempDir)).toThrow(new RegExp(`c4mprc\\.json: ${message.source}`));
    });
  });

  describe('releases key (b1373)', () => {
    const writeFile = (releases: unknown) => fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify({ releases }));
    const target = { id: 'tap', kind: 'homebrew-tap', where: 'me/tap' };

    it('is absent by default', () => {
      expect('releases' in loadConfig(tempDir)).toBe(false);
    });

    it.each([
      [{}],
      [{ notes: null }],
      [{ notes: 'Project/CHANGELOG.md', board: 'releases', tagPattern: 'v{version}', url: 'https://github.com/me/repo/releases/tag/{tag}',
        targets: [target, { id: 'npm', kind: 'npm', where: '@me/pkg', label: 'npm' }] }],
    ])('loads %j as written', (releases) => {
      writeFile(releases);
      expect(loadConfig(tempDir).releases).toEqual(releases);
    });

    it.each([
      [true, 'releases must be an object with keys notes, board, tagPattern, url, targets, got true'],
      [{ note: 'x' }, 'releases: unknown key "note" (valid: notes, board, tagPattern, url, targets)'],
      [{ notes: 5 }, 'releases.notes must be a path inside the repo or null, got 5'],
      [{ notes: '/etc/passwd' }, 'releases.notes must be a path inside the repo or null, got "/etc/passwd"'],
      [{ notes: '../secret.md' }, 'releases.notes must be a path inside the repo or null, got "../secret.md"'],
      [{ board: '' }, 'releases.board must be a non-empty string, got ""'],
      [{ tagPattern: 'v1' }, 'releases.tagPattern must be a string holding {version}, got "v1"'],
      [{ url: 'javascript:alert(1)' }, 'releases.url must be an http(s) address, got "javascript:alert(1)"'],
      [{ targets: {} }, 'releases.targets must be an array, got {}'],
      [{ targets: [{ id: 'a', kind: 'npm' }] }, 'releases.targets[0] must have non-empty strings id, kind and where (label optional)'],
      [{ targets: [{ ...target, label: 1 }] }, 'releases.targets[0] must have non-empty strings id, kind and where (label optional)'],
      [{ targets: [{ ...target, id: 'a b' }] }, 'releases.targets[0].id must have no space or "#", got "a b"'],
      [{ targets: [target, target] }, 'releases.targets[1].id "tap" is used twice'],
    ])('rejects releases %j naming the file', (releases, message) => {
      writeFile(releases);
      expect(() => loadConfig(tempDir)).toThrow(`.c4mprc.json: ${message}`);
    });
  });

  describe('bad values are refused naming the key (b540 stress inputs)', () => {
    const useInput = (text: string) => fs.writeFileSync(path.join(tempDir, CONFIG_FILE), text);

    it.each([
      ['ignore_numbers', { ignore: [5, null] }, /c4mprc\.json: ignore must be an array of strings \(folder paths\), got \[5,null\]/],
      ['ignore_object_items', { ignore: [{ a: 1 }] }, /c4mprc\.json: ignore must be an array of strings \(folder paths\), got \[\{"a":1\}\]/],
      ['store_number', { store: 5 }, /c4mprc\.json: store must be a string or null, got 5/],
      ['store_object', { store: { a: 1 } }, /c4mprc\.json: store must be a string or null, got \{"a":1\}/],
      ['archdir_number', { architectureDir: 123 }, /c4mprc\.json: architectureDir must be a string or null, got 123/],
      ['archdir_true', { architectureDir: true }, /c4mprc\.json: architectureDir must be a string or null, got true/],
    ])('b739: %s', (_name, input, message) => {
      useInput(JSON.stringify(input, null, 2));
      expect(() => loadConfig(tempDir)).toThrow(message);
    });

    it('b739: sprint {} is refused; string and null values still load', () => {
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify({ sprint: {} }));
      expect(() => loadConfig(tempDir)).toThrow(/c4mprc\.json: sprint must be a string or null, got \{\}/);
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify({ sprint: 'S9', store: null, architectureDir: 'arch', ignore: ['web/'] }));
      expect(loadConfig(tempDir)).toMatchObject({ sprint: 'S9', store: null, architectureDir: 'arch', ignore: ['web'] });
    });

    it('b748: a UTF-8 BOM before the JSON is dropped (bom_valid_json)', () => {
      useInput('﻿' + JSON.stringify({ ignore: ['web'] }, null, 2));
      expect(fs.readFileSync(path.join(tempDir, CONFIG_FILE))[0]).toBe(0xef);
      expect(loadConfig(tempDir).ignore).toEqual(['web']);
    });

    it.each([
      ['array', '[1, 2]', /c4mprc\.json: the config must be a JSON object, found an array/],
      ['string', '"hello"', /c4mprc\.json: the config must be a JSON object, found string "hello"/],
      ['null', 'null', /c4mprc\.json: the config must be a JSON object, found null/],
      ['number', '5', /c4mprc\.json: the config must be a JSON object, found number 5/],
    ])('b1108: a top-level %s is refused naming the file', (_name, text, message) => {
      useInput(text);
      expect(() => loadConfig(tempDir)).toThrow(message);
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), '{}');
      expect(() => loadConfig(tempDir)).not.toThrow();
    });

    it('b1108: a config path that is a folder is refused naming the path, without raw errno text', () => {
      fs.mkdirSync(path.join(tempDir, CONFIG_FILE));
      expect(() => loadConfig(tempDir)).toThrow(/c4mprc\.json is a folder, not a config file/);
      expect(() => loadConfig(tempDir)).not.toThrow(/EISDIR/);
    });

    it('b744: an empty language list is refused like an unknown language', () => {
      expect(() => loadConfig(tempDir, { languages: [] })).toThrow(/cli: no language given \(valid: typescript, /);
      fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify({ languages: [] }));
      expect(() => loadConfig(tempDir)).toThrow(/c4mprc\.json: no language given \(valid: typescript, /);
    });

    it.each([[','], ['']])('b744: --lang %j exits non-zero naming the problem (lang_comma)', (lang) => {
      const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-lang-cli-'));
      try {
        const r = runCli(['config', 'show', '--repo', repo, '--lang', lang]);
        expect(r.status).not.toBe(0);
        expect(r.stderr).toMatch(/cli: no language given \(valid: typescript, /);
        expect(r.stdout).toBe('');
      } finally {
        fs.rmSync(repo, { recursive: true, force: true });
      }
    });

    describe('b741: an unknown key warns on stderr and is still ignored', () => {
      let spy: jest.SpyInstance;
      beforeEach(() => {
        delete process.env.C4MP_NO_NOTES;   // the suite turns notes off (globalSetup); these tests check them
        delete process.env.C4PM_NO_NOTES;
        spy = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
      });
      afterEach(() => spy.mockRestore());
      const printed = () => spy.mock.calls.map((c) => String(c[0])).join('');

      it('names the key and the nearest known key, once per file and key', () => {
        fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify({ langauges: ['python'] }));
        expect(loadConfig(tempDir).languages).toEqual(['typescript']);
        loadConfig(tempDir);
        expect(printed()).toBe(
          'warning: .c4mprc.json: unknown key "langauges" ignored, did you mean "languages"? ' +
          '(valid: languages, ignore, store, sprint, failOn, architectureDir, viewOnCommit, fileOnlyExtensions, tests, layers, linkDrift, releases)\n',
        );
      });

      it('gives no guess when no key is close', () => {
        fs.writeFileSync(path.join(tempDir, CONFIG_FILE), JSON.stringify({ zzz: 1 }));
        loadConfig(tempDir);
        expect(printed()).toMatch(/^warning: \.c4mprc\.json: unknown key "zzz" ignored \(valid: languages, /);
      });
    });
  });

  describe('initConfig', () => {
    it('writes config file with DEFAULT_CONFIG', () => {
      const filePath = initConfig(tempDir);

      expect(filePath).toBe(path.join(tempDir, CONFIG_FILE));
      expect(fs.existsSync(filePath)).toBe(true);

      const content = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(content);
      expect(parsed).toEqual(DEFAULT_CONFIG);
    });

    it('writes pretty JSON with trailing newline', () => {
      const filePath = initConfig(tempDir);
      const content = fs.readFileSync(filePath, 'utf-8');

      expect(content).toContain('\n');
      expect(content.endsWith('\n')).toBe(true);
      expect(content).toContain('  '); // indentation
    });

    it('throws if config file already exists', () => {
      initConfig(tempDir);

      expect(() => initConfig(tempDir)).toThrow(
        new RegExp(`Config file already exists at.*${CONFIG_FILE}`),
      );
    });

    it('returns the correct file path', () => {
      const filePath = initConfig(tempDir);
      expect(filePath).toBe(path.join(tempDir, CONFIG_FILE));
    });
  });
});
