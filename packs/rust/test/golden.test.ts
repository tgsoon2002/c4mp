import * as fs from 'fs';

// LP-8a (b1061): the language golden net (scripts/language-golden.js, test/language-golden.test.ts) with rust given by
// the pack ALONE: `--lang path:<packs/rust>` and the built-in rust left out of the run (C4MP_BUILTIN_LANGUAGES).
// Every fixture that has Rust (rustshop) must equal the committed golden, which the built-in handler
// wrote, byte for byte: outline, raw imports and every resolve result. Never regenerate a golden to make this pass.

// eslint-disable-next-line @typescript-eslint/no-var-requires
const golden = require('../../../scripts/language-golden.js') as {
  packFolders(): Record<string, string>;
  fixtureGoldens(packs?: Record<string, string>): { fixture: string; file: string; text: string }[];
};

describe('language golden net through the rust pack alone', () => {
  const packs = golden.packFolders();
  const goldens = golden.fixtureGoldens({ rust: packs.rust });

  it('runs the fixtures that have rust', () => {
    expect(Object.keys(packs)).toContain('rust');
    expect(goldens.map((g) => g.fixture)).toEqual(['rustshop']);
  });

  it.each(goldens.map((g) => [g.fixture, g] as const))('%s equals its golden file', (_name, g) => {
    expect(fs.existsSync(g.file)).toBe(true);
    expect(g.text).toBe(fs.readFileSync(g.file, 'utf8'));
    expect(g.text).toContain('"handler": "rust"');
  });
});
