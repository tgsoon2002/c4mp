import * as fs from 'fs';
import * as path from 'path';

// b595 (LG-5): the language golden net (scripts/language-golden.js) for the fixtures the Go pack brings itself
// (packs/go/test/fixtures/goshop, and go126 for the Go 1.26 new(expr) forms of b1190): read through the pack alone, equal to
// the committed goldens packs/go/test/golden/<fixture>.json.
// Go has no built-in handler, so the golden is the reviewed first output, not a copy of another handler's. Never regenerate it
// to make this pass: read the difference first (`node scripts/language-golden.js --check --packs`).

// eslint-disable-next-line @typescript-eslint/no-var-requires
const golden = require('../../../scripts/language-golden.js') as {
  packFolders(): Record<string, string>;
  fixtureGoldens(packs?: Record<string, string>): { fixture: string; file: string; text: string }[];
};

describe('language golden net through the go pack alone', () => {
  const packs = golden.packFolders();
  const goldens = golden.fixtureGoldens({ go: packs.go });
  const goshop = goldens.find((g) => g.fixture === 'goshop')!;

  it('runs the fixtures that have go', () => {
    expect(Object.keys(packs)).toContain('go');
    expect(goldens.map((g) => g.fixture)).toEqual(['go126', 'goshop']);
    expect(path.relative(path.resolve(__dirname, '..'), goshop.file)).toBe(path.join('test', 'golden', 'goshop.json'));
  });

  it.each(goldens.map((g) => [g.fixture, g] as const))('%s equals its golden file', (_name, g) => {
    expect(fs.existsSync(g.file)).toBe(true);
    expect(g.text).toBe(fs.readFileSync(g.file, 'utf8'));
    expect(g.text).toContain('"handler": "go"');
    expect(g.text).not.toContain('"parseError": true');
  });

  it('the golden has what the fixture is for: multi-target package imports, methods, generics, stubs, tests, init repeats', () => {
    const text = fs.readFileSync(goshop.file, 'utf8');
    for (const want of ['"internal/util/strs.go"', '"internal/util/util.go"', '"Service.Total"', '"Pair.Swap"', '"init#2"', '"stub": "todo"',
      '"kind": "test"', '"TestMain"', '"FuzzNew"', '"libs/audit/audit.go"']) expect(text).toContain(want);
    expect(text).not.toContain('testdata');     // ignoreDirs
    expect(text).not.toContain('vendor/');      // the core skips vendor
  });
});
