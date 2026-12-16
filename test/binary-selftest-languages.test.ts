import * as fs from 'fs';
import * as path from 'path';
import { carriedLanguages, MOVING_TO_PACKS } from '../src/languages/builtin';
import { activeRegistry } from '../src/languages/registry';

// LP-6 (b1059), b1156: the single-file binary and the portable zip carry the grammars of scripts/carried-grammars.sh: in
// this transition release those of every built-in language. scripts/binary-selftest.sh proves it from an empty folder:
// one outline per language, the pack hint for a language the binary does not carry, and an outline through a pack
// loaded from disk. Dev tooling may not import the registry, so this guard reads the scripts as text.

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const read = (name: string): string => fs.readFileSync(path.join(SCRIPTS, name), 'utf8');
const SELFTEST = read('binary-selftest.sh');
const BINARY = read('build-binary.sh');
const PORTABLE = read('build-portable.sh');
const GRAMMARS_DIR = path.join(__dirname, '..', 'grammars');

/** The grammars the binary and the zip carry: the `C4MP_GRAMMARS="..."` line of carried-grammars.sh. */
function carried(): string[] {
  const m = /^C4MP_GRAMMARS="([^"]+)"$/m.exec(read('carried-grammars.sh'));
  if (!m) throw new Error('no C4MP_GRAMMARS="..." line');
  return m[1].split(/\s+/);
}

describe('the binary and the zip carry every built-in language (the transition release, b1156)', () => {
  it('the carried grammars are exactly those the built-in languages need', () => {
    const { descriptors } = activeRegistry();
    expect(carried().sort()).toEqual([...new Set(descriptors.flatMap((d) => d.smoke.map((s) => s.grammar)))].sort());
    expect(carriedLanguages(descriptors, new Set(carried())).map((d) => d.id)).toEqual(['typescript', ...MOVING_TO_PACKS]);
    for (const g of carried()) expect(fs.existsSync(path.join(GRAMMARS_DIR, `${g}.wasm`))).toBe(true);
  });

  it('both builds stage the one list and check the licence notice of each grammar (b1073)', () => {
    for (const script of [BINARY, PORTABLE]) {
      expect(script).toMatch(/^\. "\$SCRIPT_DIR\/carried-grammars\.sh"$/m);
      expect(script).toMatch(/^c4mp_stage_grammars "\$PROJECT_DIR" "\$\S+\/grammars"$/m);
      expect(script).toMatch(/^c4mp_check_grammar_notices "\$/m);
      expect(script).not.toMatch(/^GRAMMARS=/m);
    }
  });

  it('build-binary.sh embeds the grammars and the web-tree-sitter core wasm, and patches nothing', () => {
    expect(BINARY).toMatch(/--asset grammars --asset web-tree-sitter/);
    expect(BINARY).toContain('web-tree-sitter/web-tree-sitter.wasm');
    expect(BINARY).not.toContain('patch-tree-sitter');
    expect(fs.existsSync(path.join(SCRIPTS, 'patch-tree-sitter.js'))).toBe(false);
  });

  it('both builds stop on a production package with an install script (no native module, no rebuild)', () => {
    for (const script of [BINARY, PORTABLE]) {
      expect(script).toContain('install-scripts.js" "$');
      expect(script).toMatch(/\[ -z "\$NATIVE_PKGS" \] \|\| die/);
      expect(script).not.toMatch(/npm rebuild/);
    }
  });

  it('the source checkout lists every grammar file in grammars/SHA256SUMS (all languages built in until LP-9)', () => {
    const listed = fs.readFileSync(path.join(GRAMMARS_DIR, 'SHA256SUMS'), 'utf8').split('\n')
      .map((l) => /^[0-9a-f]{64} {2}(\S+\.wasm)$/.exec(l)?.[1]).filter(Boolean).sort();
    expect(listed).toEqual(fs.readdirSync(GRAMMARS_DIR).filter((f) => f.endsWith('.wasm')).sort());
  });
});

describe('carriedLanguages: the built-in languages are those whose grammars ship', () => {
  const all = activeRegistry().descriptors;

  it('with every grammar: all languages, in list order', () => {
    const every = new Set(all.flatMap((d) => d.smoke.map((s) => s.grammar)));
    expect(carriedLanguages(all, every).map((d) => d.id)).toEqual(all.map((d) => d.id));
  });

  it('with typescript and tsx only (the binary and the zip after LP-9): typescript alone', () => {
    expect(carriedLanguages(all, new Set(['typescript', 'tsx'])).map((d) => d.id)).toEqual(['typescript']);
  });

  it('a language needs all its grammars: typescript without tsx is not carried, which is an error', () => {
    expect(() => carriedLanguages(all, new Set(['typescript', 'python']))).toThrow(/lacks typescript\.wasm or tsx\.wasm/);
  });
});

describe('binary-selftest.sh', () => {
  const line = (start: string): string | undefined => SELFTEST.split('\n').find((l) => l.startsWith(start));

  it.each(activeRegistry().descriptors.map((d) => d.id))('%s: outlines one named file of a copied fixture', (id) => {
    const check = line(`check "outline ${id}" `);
    expect(check).toMatch(new RegExp(`--lang ${id}$`));
    const [, file, fixture] = /outline (\S+) --repo "\$T\/fx\/([^"]+)"/.exec(check ?? '') ?? [];
    const copied = /^for FX in ([^;]+); do$/m.exec(SELFTEST)?.[1].split(' ') ?? [];
    // tsshop is made by the script itself; every other one is a test fixture.
    if (id === 'typescript') return expect(SELFTEST).toContain(`mkdir -p "$T/fx/${fixture}`);
    expect(copied).toContain(fixture);
    expect(fs.existsSync(path.join(__dirname, 'fixtures', fixture, file))).toBe(true);
  });

  it('refuses a language the binary does not carry (go) with the pack hint', () => {
    expect(SELFTEST).toMatch(/^check_fails "--lang go refused[^\n]*"language 'go' is not installed" \\\n[^\n]*--lang go$/m);
    expect(activeRegistry().descriptors.map((d) => d.id)).not.toContain('go');
  });

  it('loads the test pack from disk (path:) and outlines through it', () => {
    expect(SELFTEST).toContain('cp -RL "$FIXTURES/packs/toy" "$T/fx/toypack"');
    expect(line('check "outline through a path: pack" ')).toMatch(/--lang "path:\$T\/fx\/toypack"$/);
    expect(fs.existsSync(path.join(__dirname, 'fixtures', 'packs', 'toy', 'c4mp-pack.json'))).toBe(true);
  });
});
