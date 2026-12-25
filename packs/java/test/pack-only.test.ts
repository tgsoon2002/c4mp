import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { writePackLock } from '../../../src/languages/packs/lock';
import type { Container } from '../../../src/types';
import { projectRepo } from '../../../test/helpers/tmp';
import { JAVASHOP, PACK } from './helpers';

// b596 (LG-6): the Java pack alone, as one new process sees it: a fresh module registry, `java` from the pack folder via a `path:`
// entry, and via config + lock + prepareProjectLanguages, then the language through the registry: parse, outline, imports,
// calls, resolve, test cases, runner. With a built-in registry that has only TypeScript (C4MP_BUILTIN_LANGUAGES) as the
// golden run uses. Java is not built in, so there is no built-in side to compare with: the probe is compared with itself across
// the two ways to load the pack, and with the committed golden for the parts the golden holds.

const JAVA_SHA = JSON.parse(fs.readFileSync(path.join(PACK, 'c4mp-pack.json'), 'utf8')).grammars[0].sha256 as string;

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-javapack-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

interface World { ids: string[]; java: { pack?: string }; probe(): string }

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
  const java = index.getHandlers(['java'])[0];
  return {
    ids: registry.loadedLanguageIds(),
    java,
    probe: () => {
      const out: unknown[] = [];
      const files = fs.readdirSync(JAVASHOP, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.java'))
        .map((e) => path.relative(JAVASHOP, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
        .sort();
      const resolve = java.createResolver(JAVASHOP, files);
      for (const f of files) {
        const code = fs.readFileSync(path.join(JAVASHOP, f), 'utf8');
        const tree = java.parse(code, f);
        try {
          const outline = java.outline(tree, f, code);
          const marked = /(?:Test|Tests|IT)\.java$/.test(f) ? cases.markTestCases(outline, code, cases.testCasePattern('java')!) : 0;
          out.push({ f, outline, marked, imports: java.imports(tree), calls: java.calls!(tree, outline) });
          out.push(java.imports(tree).map((i) => resolve(f, i.spec)));
        } finally {
          kit.releaseTree(tree);
        }
      }
      const container = (p: string): Container => ({ id: p, name: p, path: p, tech: 'Java', manifest: 'pom.xml' });
      const mvn = runner.detectTestRunner(JAVASHOP, container('core'), 'java');
      out.push({ id: mvn.id, cmd: runner.testRunCommand(mvn, 'core/src/test/java/com/acme/shop/util/ChecksTest.java', 'ChecksTest.zeroIsRejected') });
      const gradle = runner.detectTestRunner(JAVASHOP, container('tools'), 'java');
      out.push({ id: gradle.id, cmd: runner.testRunCommand(gradle, 'tools/src/test/java/com/acme/shop/tools/ReportIT.java', 'ReportIT.reportClassLoads') });
      out.push({ ext: java.extensions, id: java.identifier, names: java.testCaseNames, glob: registry.languageTestGlobs(['java']), manifests: registry.languageManifests().java });
      return JSON.stringify(out, (_k, v) => (v instanceof RegExp ? String(v) : v), 1);
    },
  };
}

describe('java from the pack alone', () => {
  it('path: entry, TypeScript the only built-in language: the registry has java from the pack', async () => {
    const only = await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }));
    expect(only.ids).toEqual(['typescript', 'java']);
    expect(only.java.pack).toBe('@c4mp/lang-java@0.1.0');
    const text = only.probe();
    expect(text.length).toBeGreaterThan(50000);
    expect(text).toContain('"id": "maven"');
    expect(text).toContain('mvn test -Dtest=');
    expect(text).toContain('gradle test --tests');
    expect(text).toContain('"core/src/main/java/com/acme/shop/service/Audit.java"');
    expect(text).toContain('"OrderService.fire"');
  });

  it('java is available next to all the built-in languages too (the normal run)', async () => {
    const all = await world(undefined, (l) => l.prepareLanguages(['typescript', 'python', `path:${PACK}`], { anchor: tmp }));
    expect(all.ids).toEqual(['typescript', 'python', 'rust', 'csharp', 'php', 'cpp', 'swift', 'java']);
    expect(all.probe()).toBe((await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }))).probe());
  });

  it('the project config and lock name the pack: prepareProjectLanguages loads `java` from the lock (path entry)', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'java'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { java: { pack: '@c4mp/lang-java', version: '0.1.0', source: `path:${PACK}`, grammars: { java: JAVA_SHA } } },
    });
    let prepared: { languages: string[]; packs: { name: string; version: string; languages: string[] }[] } | undefined;
    const viaLock = await world('typescript', async () => {
      const lang = require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck');
      prepared = await lang.prepareProjectLanguages(tmp);
    });
    expect(prepared!.languages).toEqual(['typescript', 'java']);
    expect(prepared!.packs.map((p) => [p.name, p.version, p.languages])).toEqual([['@c4mp/lang-java', '0.1.0', ['java']]]);
    expect(viaLock.java.pack).toBe('@c4mp/lang-java@0.1.0');
    expect(viaLock.probe()).toBe((await world('typescript', (l) => l.prepareLanguages(['typescript', `path:${PACK}`], { anchor: tmp }))).probe());
  });

  it('a lock that pins other grammar bytes refuses the pack before its code runs', async () => {
    projectRepo(tmp);
    fs.writeFileSync(path.join(tmp, '.c4mp', 'config.json'), JSON.stringify({ languages: ['typescript', 'java'] }));
    writePackLock(path.join(tmp, '.c4mp', 'languages.lock.json'), {
      lockVersion: 1,
      languages: { java: { pack: '@c4mp/lang-java', version: '0.1.0', source: `path:${PACK}`, grammars: { java: 'a'.repeat(64) } } },
    });
    await expect(world('typescript', async () => {
      await (require('../../../src/services/languageCheck') as typeof import('../../../src/services/languageCheck')).prepareProjectLanguages(tmp);
    })).rejects.toThrow('pack @c4mp/lang-java 0.1.0 grammar java: sha256 differs from the lock file languages.lock.json');
  });
});
