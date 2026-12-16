#!/usr/bin/env node
// R0 golden net for the language refactor (b185).
// For every fixture in test/fixtures and its languages, record per file: the outline (elements; test cases and
// testBlocks of role-test files), parseError, lineCount, the raw imports and each resolve result. Uses the BUILT dist (run `npm run build` first).
//
//   node scripts/language-golden.js           write test/golden/languages/<fixture>.json (committed)
//                                             and out/golden-src.json (Project/src as TypeScript, git-ignored)
//   node scripts/language-golden.js --check   compare instead of writing; exit 1 on any difference
//   node scripts/language-golden.js --check --packs   LP-7 (b1060): the same check with every language that has a pack
//                                             under packs/<id>/ (python) given by that pack ALONE: `--lang path:<pack>`
//                                             and C4MP_BUILTIN_LANGUAGES=typescript leaves the built-in one out. The
//                                             committed goldens are the expected text, so a pack that differs from the
//                                             built-in handler shows as DIFF. Only the fixtures with such a language run.
//   b595 (LG-5): a fixture under packs/<id>/test/fixtures/<name>/ (Go: goshop) is read through that pack alone in every mode;
//                                             its golden is packs/<id>/test/golden/<name>.json (packFixtures).
//
// The data comes from the CLI (`node dist/bin/cli.js snapshot --repo <fixture> --lang <ids> --out <tmp>`, like
// scripts/real-repo-check.js): outline.json (files, elements, testBlocks) and imports.json (resolve results, and the
// `language` of each file). The script requires nothing from dist. Files no language owns and that are not file-only
// are not scanned by snapshot ("no handler" warning) and so have no record.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'dist', 'bin', 'cli.js');

const PACKS_DIR = path.join(ROOT, 'packs');
const FIXTURES_DIR = path.join(ROOT, 'test', 'fixtures');
const GOLDEN_DIR = path.join(ROOT, 'test', 'golden', 'languages');
const SRC_OUT = path.join(ROOT, 'out', 'golden-src.json');

/** Fixture folder -> languages (b185 binding details). */
const FIXTURES = {
  rustshop: ['rust'],
  phpshop: ['php'],
  cppshop: ['cpp'],
  csharpshop: ['csharp'],
  pyshop: ['python'],
  swiftshop: ['swift'],
  sample: ['typescript', 'python'],
  'sample-v2': ['typescript', 'python'],
  phofast: ['typescript'],
  level4: ['typescript'],
  tscases: ['typescript'],
  'java-tiny': ['files'],
};

/** Deep copy with object keys sorted, so the JSON text never depends on insertion order. */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonical(value[key]);
    }
    return out;
  }
  return value;
}

/** Runs `snapshot` on a repo folder and returns { outline, imports } read from the data files it wrote. */
function snapshotData(root, languages, packs) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'c4pm-golden-'));
  try {
    // An explicit --ignore keeps the anchor's .c4pm/config.json (the fixtures live under the C4PM repo) from changing the scan.
    // LP-7: a language in `packs` is read through its pack (absolute `path:` entry) and the built-in handlers other
    // than typescript are left out of this run, so the pack alone gives that language.
    const entries = languages.map((id) => (packs && packs[id] ? `path:${packs[id]}` : id));
    const args = [CLI, 'snapshot', '--repo', root, '--lang', entries.join(','), '--ignore', '.c4pm-golden-none', '--out', out];
    const env = packs ? { ...process.env, C4MP_BUILTIN_LANGUAGES: 'typescript' } : process.env;
    const r = spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env });
    if (r.status !== 0) throw new Error(`snapshot of ${root} failed (status ${r.status}): ${r.stderr || r.stdout}`);
    const read = (name) => JSON.parse(fs.readFileSync(path.join(out, name), 'utf8'));
    return { outline: read('outline.json'), imports: read('imports.json') };
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

/** Golden object of one repo folder for the given language ids. */
function buildGolden(repoRoot, languages, packs) {
  const root = path.resolve(repoRoot);
  const { outline, imports } = snapshotData(root, languages, packs);
  const importsByFile = new Map(imports.map((e) => [e.file, e]));
  const records = outline.map((o) => {
    const entry = importsByFile.get(o.file);
    // A file with an imports entry was read by that language; a file-only file has an outline but no entry.
    const handler = entry ? entry.language : o.fileOnly ? 'files' : null;
    const stored = entry ? entry.imports : [];
    return {
      file: o.file,
      handler,
      fileOnly: o.fileOnly,
      lineCount: o.lineCount,
      parseError: o.parseError,
      // b568: the content hash is the parse step's, not what a language reads; diff.test.ts covers it.
      elements: o.elements.map(({ hash, ...e }) => e),
      nested: o.nested,
      testBlocks: o.testBlocks,
      imports: stored.map(({ status, target, pkg, ...raw }) => ({ ...raw, resolved: { status, target, pkg } })),
    };
  });
  records.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return canonical({ languages, files: records });
}

/** JSON text of a golden object; fails when an absolute path of the repo leaked in. */
function goldenText(repoRoot, languages, packs) {
  const text = JSON.stringify(buildGolden(repoRoot, languages, packs), null, 2) + '\n';
  if (text.includes(path.resolve(repoRoot))) throw new Error(`absolute path in golden of ${repoRoot}`);
  return text;
}

/** The packs under packs/ that give a language id of the same name: { id: absolute folder } (LP-7). */
function packFolders() {
  const out = {};
  if (!fs.existsSync(PACKS_DIR)) return out;
  for (const e of fs.readdirSync(PACKS_DIR, { withFileTypes: true })) {
    if (e.isDirectory() && fs.existsSync(path.join(PACKS_DIR, e.name, 'c4mp-pack.json'))) out[e.name] = path.join(PACKS_DIR, e.name);
  }
  return out;
}

/**
 * Every committed golden: { fixture, file, text } for each fixture. With `packs` ({ id: pack folder }, see
 * packFolders) only the fixtures that have one of those languages, each read through the pack alone (LP-7).
 */
function fixtureGoldens(packs) {
  const own = packFixtures()
    .filter((f) => !packs || packs[f.language])
    .map((f) => ({ fixture: f.fixture, file: f.file, text: goldenText(f.root, [f.language], { [f.language]: f.dir }) }));
  return [...fixtureGoldensOfCore(packs), ...own];
}

function fixtureGoldensOfCore(packs) {
  return Object.entries(FIXTURES)
    .filter(([, languages]) => !packs || languages.some((id) => packs[id]))
    .map(([fixture, languages]) => ({
      fixture,
      file: path.join(GOLDEN_DIR, `${fixture}.json`),
      text: goldenText(path.join(FIXTURES_DIR, fixture), languages, packs),
    }));
}

/**
 * b595 (LG-5): the fixtures a pack brings itself, packs/<id>/test/fixtures/<name>/ (a language with no built-in handler: Go
 * has no copy to be equal to). Each is read with language <id> through that pack alone, and its golden is
 * packs/<id>/test/golden/<name>.json, committed (the review of the first output).
 */
function packFixtures() {
  const out = [];
  for (const [id, dir] of Object.entries(packFolders())) {
    // A pack of a language that still has a built-in handler is held to that handler (parity tests, the fixtures of test/fixtures);
    // its own extra fixtures (rust: callshop, cargoshop) are inputs of those tests, not golden fixtures. LP-9 removes the handler.
    if (fs.existsSync(path.join(ROOT, 'src', 'languages', id))) continue;
    const fixtures = path.join(dir, 'test', 'fixtures');
    if (!fs.existsSync(fixtures)) continue;
    for (const e of fs.readdirSync(fixtures, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      out.push({ fixture: e.name, language: id, dir, root: path.join(fixtures, e.name), file: path.join(dir, 'test', 'golden', `${e.name}.json`) });
    }
  }
  return out.sort((a, b) => (a.fixture < b.fixture ? -1 : 1));
}

function main() {
  const check = process.argv.includes('--check');
  const packs = process.argv.includes('--packs') ? packFolders() : undefined;
  if (packs && !check) throw new Error('--packs only checks: the committed goldens come from the built-in handlers');
  const goldens = fixtureGoldens(packs);
  if (!packs) goldens.push({ fixture: 'Project/src', file: SRC_OUT, text: goldenText(path.join(ROOT, 'src'), ['typescript']) });
  let diffs = 0;
  for (const g of goldens) {
    if (check) {
      const old = fs.existsSync(g.file) ? fs.readFileSync(g.file, 'utf8') : null;
      const same = old === g.text;
      if (!same) diffs++;
      console.log(`${same ? 'same' : 'DIFF'}  ${g.fixture}`);
    } else {
      fs.mkdirSync(path.dirname(g.file), { recursive: true });
      fs.writeFileSync(g.file, g.text);
      console.log(`wrote ${path.relative(ROOT, g.file)}`);
    }
  }
  if (diffs > 0) process.exitCode = 1;
}

module.exports = { FIXTURES, FIXTURES_DIR, GOLDEN_DIR, buildGolden, goldenText, fixtureGoldens, packFolders, packFixtures };

if (require.main === module) main();
