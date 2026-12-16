import * as fs from 'fs';
import * as path from 'path';

// b597 (LG-7): the language golden net (scripts/language-golden.js) for the fixtures the Ruby pack brings itself
// (packs/ruby/test/fixtures/rubyshop): read through the pack alone, equal to the committed golden packs/ruby/test/golden/rubyshop.json.
// Ruby has no built-in handler, so the golden is the reviewed first output, not a copy of another handler's. Never regenerate it
// to make this pass: read the difference first (`node scripts/language-golden.js --check --packs`).

// eslint-disable-next-line @typescript-eslint/no-var-requires
const golden = require('../../../scripts/language-golden.js') as {
  packFolders(): Record<string, string>;
  fixtureGoldens(packs?: Record<string, string>): { fixture: string; file: string; text: string }[];
};

describe('language golden net through the ruby pack alone', () => {
  const packs = golden.packFolders();
  const goldens = golden.fixtureGoldens({ ruby: packs.ruby });

  it('runs the fixtures that have ruby', () => {
    expect(Object.keys(packs)).toContain('ruby');
    expect(goldens.map((g) => g.fixture)).toEqual(['rubyshop']);
    expect(path.relative(path.resolve(__dirname, '..'), goldens[0].file)).toBe(path.join('test', 'golden', 'rubyshop.json'));
  });

  it.each(goldens.map((g) => [g.fixture, g] as const))('%s equals its golden file', (_name, g) => {
    expect(fs.existsSync(g.file)).toBe(true);
    expect(g.text).toBe(fs.readFileSync(g.file, 'utf8'));
    expect(g.text).toContain('"handler": "ruby"');
    expect(g.text).not.toContain('"parseError": true');
  });

  it('the golden has what the fixture is for: requires (internal, stdlib), methods, generated accessors, stubs, RSpec and Minitest cases', () => {
    const text = fs.readFileSync(goldens[0].file, 'utf8');
    for (const want of ['"lib/rubyshop/order.rb"', '"Order.total"', '"Order.refund!"', '"Money.cents"', '"Rubyshop.currency="', '"LineItem.sku="', '"Error"',
      '"stub": "todo"', '"kind": "test"', '"MoneyTest.test_zero"', '"PricingTest.test_adds_twenty_percent_VAT"', 'Rubyshop::Order \u203a #total \u203a adds the lines and the VAT', '"optparse"']) {
      expect(text).toContain(want);
    }
    expect(text).not.toContain('tmp/scratch');   // ignoreDirs
    expect(text).not.toContain('log/debug');
    expect(text).not.toContain('vendor/');       // the core skips vendor
  });
});
