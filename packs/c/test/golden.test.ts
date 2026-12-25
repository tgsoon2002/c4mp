import * as fs from 'fs';
import * as path from 'path';

// b1366 (C3): the language golden net (scripts/language-golden.js) for the fixture the C pack brings itself
// (packs/c/test/fixtures/cshop): read through the pack alone, equal to the committed golden packs/c/test/golden/cshop.json.
// C has no built-in handler, so the golden is the reviewed first output, not a copy of another handler's. Never regenerate it
// to make this pass: read the difference first (`node scripts/language-golden.js --check --packs`).

// eslint-disable-next-line @typescript-eslint/no-var-requires
const golden = require('../../../scripts/language-golden.js') as {
  packFolders(): Record<string, string>;
  fixtureGoldens(packs?: Record<string, string>): { fixture: string; file: string; text: string }[];
};

describe('language golden net through the c pack alone', () => {
  const packs = golden.packFolders();
  const goldens = golden.fixtureGoldens({ c: packs.c });
  const cshop = goldens.find((g) => g.fixture === 'cshop')!;

  it('runs the fixtures that have c', () => {
    expect(Object.keys(packs)).toContain('c');
    expect(goldens.map((g) => g.fixture)).toEqual(['cshop']);
    expect(path.relative(path.resolve(__dirname, '..'), cshop.file)).toBe(path.join('test', 'golden', 'cshop.json'));
  });

  it('cshop equals its golden file', () => {
    expect(fs.existsSync(cshop.file)).toBe(true);
    expect(cshop.text).toBe(fs.readFileSync(cshop.file, 'utf8'));
    expect(cshop.text).toContain('"handler": "c"');
    expect(cshop.text).not.toContain('"parseError": true');
  });

  it('the golden has what the fixture is for: types, macros as functions, include resolve of every kind, the retried files', () => {
    const text = fs.readFileSync(cshop.file, 'utf8');
    for (const want of ['"money_t"', '"ratio_t"', '"rounding"', '"cell"', '"hooks_t"', '"money_is_zero"', '"money_round"', '"money_dump"',
      '"<stdio.h>"', '"deps/minilib/minilib.h"', '"src/platform_unix.c"', '"unix_setup"', '"nothing.h"', '"status": "unresolved"']) expect(text).toContain(want);
    expect(text).not.toContain('"vendor/');
  });
});
