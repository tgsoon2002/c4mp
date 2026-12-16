import * as fs from 'fs';
import * as path from 'path';

// b596 (LG-6): the language golden net (scripts/language-golden.js) for the fixtures the Java pack brings itself
// (packs/java/test/fixtures/javashop): read through the pack alone, equal to the committed golden packs/java/test/golden/javashop.json.
// Java has no built-in handler, so the golden is the reviewed first output, not a copy of another handler's. Never regenerate it
// to make this pass: read the difference first (`node scripts/language-golden.js --check --packs`).

// eslint-disable-next-line @typescript-eslint/no-var-requires
const golden = require('../../../scripts/language-golden.js') as {
  packFolders(): Record<string, string>;
  fixtureGoldens(packs?: Record<string, string>): { fixture: string; file: string; text: string }[];
};

describe('language golden net through the java pack alone', () => {
  const packs = golden.packFolders();
  const goldens = golden.fixtureGoldens({ java: packs.java });

  it('runs the fixtures that have java', () => {
    expect(Object.keys(packs)).toContain('java');
    expect(goldens.map((g) => g.fixture)).toEqual(['javashop']);
    expect(path.relative(path.resolve(__dirname, '..'), goldens[0].file)).toBe(path.join('test', 'golden', 'javashop.json'));
  });

  it.each(goldens.map((g) => [g.fixture, g] as const))('%s equals its golden file', (_name, g) => {
    expect(fs.existsSync(g.file)).toBe(true);
    expect(g.text).toBe(fs.readFileSync(g.file, 'utf8'));
    expect(g.text).toContain('"handler": "java"');
    expect(g.text).not.toContain('"parseError": true');
  });

  it('the golden has what the fixture is for: multi-target wildcard, nested types, overloads, stubs, tests of three frameworks', () => {
    const text = fs.readFileSync(goldens[0].file, 'utf8');
    for (const want of ['"core/src/main/java/com/acme/shop/service/Audit.java"', '"OrderService.OrderService#2"', '"Builder.build"', '"Status.label"',
      '"stub": "todo"', '"stub": "throws"', '"kind": "test"', '"AfterPayment.cannotPayTwiceAfterFinal"', '"GreeterTest.helloDoesNotThrow"',
      '"pkg": "org.junit.jupiter:junit-jupiter"', '"pkg": "org.testng:testng"', '"pkg": "java.util"']) expect(text).toContain(want);
  });
});
