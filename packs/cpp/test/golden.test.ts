import * as fs from 'fs';

// LP-8d (b1064): the language golden net (scripts/language-golden.js, test/language-golden.test.ts) with cpp given by
// the pack ALONE: `--lang path:<packs/cpp>` and the built-in cpp left out of the run (C4MP_BUILTIN_LANGUAGES).
// Every fixture that has C++ (cppshop) must equal the committed golden, which the built-in handler wrote, byte for
// byte: outline, raw imports and every resolve result. Never regenerate a golden to make this pass.

// eslint-disable-next-line @typescript-eslint/no-var-requires
const golden = require('../../../scripts/language-golden.js') as {
  packFolders(): Record<string, string>;
  fixtureGoldens(packs?: Record<string, string>): { fixture: string; file: string; text: string }[];
};

describe('language golden net through the cpp pack alone', () => {
  const packs = golden.packFolders();
  const goldens = golden.fixtureGoldens({ cpp: packs.cpp });

  it('runs the fixtures that have cpp', () => {
    expect(Object.keys(packs)).toContain('cpp');
    expect(goldens.map((g) => g.fixture)).toEqual(['cppshop']);
  });

  it.each(goldens.map((g) => [g.fixture, g] as const))('%s equals its golden file', (_name, g) => {
    expect(fs.existsSync(g.file)).toBe(true);
    expect(g.text).toBe(fs.readFileSync(g.file, 'utf8'));
    expect(g.text).toContain('"handler": "cpp"');
  });
});
