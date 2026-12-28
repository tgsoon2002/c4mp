import * as fs from 'fs';
import * as path from 'path';

// b1370 (S1): the language golden net (scripts/language-golden.js) for the fixture the Shell pack brings itself
// (packs/shell/test/fixtures/shshop): read through the pack alone, equal to the committed golden
// packs/shell/test/golden/shshop.json. Shell has no built-in handler, so the golden is the reviewed first output. Never
// regenerate it to make this pass: read the difference first (`node scripts/language-golden.js --check --packs`).

// eslint-disable-next-line @typescript-eslint/no-var-requires
const golden = require('../../../scripts/language-golden.js') as {
  packFolders(): Record<string, string>;
  fixtureGoldens(packs?: Record<string, string>): { fixture: string; file: string; text: string }[];
};

describe('language golden net through the shell pack alone', () => {
  const packs = golden.packFolders();
  const goldens = golden.fixtureGoldens({ shell: packs.shell });
  const shshop = goldens.find((g) => g.fixture === 'shshop')!;

  it('runs the fixtures that have shell', () => {
    expect(Object.keys(packs)).toContain('shell');
    expect(goldens.map((g) => g.fixture)).toEqual(['shshop']);
    expect(path.relative(path.resolve(__dirname, '..'), shshop.file)).toBe(path.join('test', 'golden', 'shshop.json'));
  });

  it('shshop equals its golden file', () => {
    expect(fs.existsSync(shshop.file)).toBe(true);
    expect(shshop.text).toBe(fs.readFileSync(shshop.file, 'utf8'));
    expect(shshop.text).toContain('"handler": "shell"');
    expect(shshop.text).not.toContain('"parseError": true');
  });

  it('the golden has what the fixture is for: nested and conditional functions, source of every kind', () => {
    const text = fs.readFileSync(shshop.file, 'utf8');
    for (const want of ['"cart_total"', '"die"', '"trim.strip_spaces"', '"log::info"', '"$SCRIPT_DIR/../lib/util.sh"', '"lib/util.sh"',
      '"lib/log.bash"', '"system"', '"status": "unresolved"', '"$PLUGIN/x.sh"']) expect(text).toContain(want);
    expect(text).not.toContain('"file": "bin/shop",');   // no extension: not walked
    expect(text).not.toContain('"file": "lib/common"');
  });
});
