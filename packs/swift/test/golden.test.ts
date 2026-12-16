import * as fs from 'fs';

// LP-8e (b1065): the language golden net (scripts/language-golden.js, test/language-golden.test.ts) with swift given by
// the pack ALONE: `--lang path:<packs/swift>` and the built-in swift left out of the run (C4MP_BUILTIN_LANGUAGES).
// Every fixture that has Swift (swiftshop) must equal the committed golden, which the built-in handler
// wrote, byte for byte: outline, raw imports and every resolve result. Never regenerate a golden to make this pass.

// eslint-disable-next-line @typescript-eslint/no-var-requires
const golden = require('../../../scripts/language-golden.js') as {
  packFolders(): Record<string, string>;
  fixtureGoldens(packs?: Record<string, string>): { fixture: string; file: string; text: string }[];
};

describe('language golden net through the swift pack alone', () => {
  const packs = golden.packFolders();
  const goldens = golden.fixtureGoldens({ swift: packs.swift });

  it('runs the fixtures that have swift', () => {
    expect(Object.keys(packs)).toContain('swift');
    expect(goldens.map((g) => g.fixture)).toEqual(['swiftshop']);
  });

  it.each(goldens.map((g) => [g.fixture, g] as const))('%s equals its golden file', (_name, g) => {
    expect(fs.existsSync(g.file)).toBe(true);
    expect(g.text).toBe(fs.readFileSync(g.file, 'utf8'));
    expect(g.text).toContain('"handler": "swift"');
  });
});
