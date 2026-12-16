import * as fs from 'fs';

// LP-7 (b1060): the language golden net (scripts/language-golden.js, test/language-golden.test.ts) with python given by
// the pack ALONE: `--lang path:<packs/python>` and the built-in python left out of the run (C4MP_BUILTIN_LANGUAGES).
// Every fixture that has Python (pyshop, sample, sample-v2) must equal the committed golden, which the built-in handler
// wrote, byte for byte: outline, raw imports and every resolve result. Never regenerate a golden to make this pass.

// eslint-disable-next-line @typescript-eslint/no-var-requires
const golden = require('../../../scripts/language-golden.js') as {
  packFolders(): Record<string, string>;
  fixtureGoldens(packs?: Record<string, string>): { fixture: string; file: string; text: string }[];
};

describe('language golden net through the python pack alone', () => {
  const packs = golden.packFolders();
  const goldens = golden.fixtureGoldens({ python: packs.python });

  it('runs the fixtures that have python', () => {
    expect(Object.keys(packs)).toContain('python');
    expect(goldens.map((g) => g.fixture)).toEqual(['pyshop', 'sample', 'sample-v2']);
  });

  it.each(goldens.map((g) => [g.fixture, g] as const))('%s equals its golden file', (_name, g) => {
    expect(fs.existsSync(g.file)).toBe(true);
    expect(g.text).toBe(fs.readFileSync(g.file, 'utf8'));
    expect(g.text).toContain('"handler": "python"');
  });
});
