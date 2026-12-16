#!/usr/bin/env node
// wasm-bench.js - parse speed and memory of the native tree-sitter grammars against the WebAssembly grammars of
// Project/grammars (web-tree-sitter), per language; and a full-scan comparison (Phase 39 LP-0, b1051).
//
// b800: c4mp itself now runs on web-tree-sitter, and tree-sitter and the grammar packages left Project/package.json.
// The `native` mode and `--scan` (its preload fills the pre-b800 shared slot) need a checkout before b800 with its
// `npm ci` (e.g. a worktree of 977aea67); the wasm modes still run here. Kept as LP-0's record.
//
// How to run (from Project/, after `npm ci`; --scan also needs `npm run build`):
//   node scripts/wasm-bench.js                                 fixtures + Project/src, all 7 languages, 5 runs
//   node scripts/wasm-bench.js --set flat=<dir> --set pyd=<dir> more inputs (every file whose extension a language owns)
//   node scripts/wasm-bench.js --scan <repo> --lang <ids> --work <dir>   full `snapshot`, native vs wasm
//
// Options:
//   --runs <N>          timed runs per file set, default 5 (the median run is reported)
//   --langs <ids>       comma list, default typescript,python,rust,csharp,php,cpp,swift
//   --set <name>=<dir>  one more input set (repeatable); files under node_modules, .git, target, dist, build are skipped
//   --no-default-sets   only the --set inputs (default sets: `fixtures` = the golden fixtures of each language, the
//                       fixture list of scripts/language-golden.js; `c4mp-src` = Project/src as TypeScript)
//   --modes <list>      default native,wasm,wasm-nodelete
//                         native         require('tree-sitter') + the grammar packages (what c4mp runs today)
//                         wasm           web-tree-sitter, tree.delete() after each file
//                         wasm-nodelete  web-tree-sitter, trees only dropped (memory growth without delete())
//   --wts <dir>         folder whose node_modules holds the web-tree-sitter to use, default Project/ (the
//                       devDependency); lets one compare versions: --wts <dir with web-tree-sitter@0.25.10>
//   --exec <path>       runtime of the child processes, default this node (e.g. a bun executable: the single-file
//                       binary runs on Bun, whose JavaScriptCore compiles wasm differently from Node's V8)
//   --exec-args "<a b>" flags for that runtime, e.g. "--liftoff-only" (V8: no optimizing wasm compiler)
//   --grammars <dir>    folder of the <name>.wasm files, default Project/grammars (e.g. a rebuilt swift.wasm)
//   --json <file>       write every result as JSON too
//   --scan <repo>       instead of the per-language bench: time `node dist/bin/cli.js snapshot --repo <repo>` with the
//                       native grammars and with the wasm grammars (a preload puts a web-tree-sitter Parser into
//                       treesitter.ts's shared slot; trees are not deleted by the scan, 0.27 frees them on GC), --runs
//                       times each; prints wall ms, peak RSS and whether outline.json and imports.json are equal
//   --lang <ids>        with --scan: the --lang of snapshot (default: the repo's config)
//   --work <dir>        with --scan: where the snapshot output folders go (default os.tmpdir()); deleted after
//
// Each (set, language, mode) runs in its own child process, so peak RSS (process.resourceUsage().maxRSS) belongs to
// that mode alone. Per file: parse time and walk time (every named node: type, startPosition, namedChildren; text of
// named leaves - what the outline readers touch). Same input bytes, same grammar versions (b799 built the wasm from the
// installed grammar sources); node counts and hasError of native and wasm are compared as a cheap parity check.
// Exit code: 0 ok, 1 a child failed or a parity check differed, 2 bad options.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let GRAMMARS = path.join(ROOT, 'grammars'); // --grammars changes it (child processes get it passed on)
const FIXTURES = path.join(ROOT, 'test', 'fixtures');
const SKIP_DIRS = new Set(['node_modules', '.git', 'target', 'dist', 'build', '.venv', 'venv', '__pycache__']);

/** Language -> { extension -> grammar name } (the grammar names are the wasm file names in Project/grammars). */
const LANGS = {
  typescript: { '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'tsx', '.js': 'tsx', '.jsx': 'tsx', '.mjs': 'tsx', '.cjs': 'tsx' },
  python: { '.py': 'python' },
  rust: { '.rs': 'rust' },
  csharp: { '.cs': 'csharp' },
  php: { '.php': 'php', '.phtml': 'php' },
  cpp: { '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hh': 'cpp', '.hxx': 'cpp', '.h': 'cpp' },
  swift: { '.swift': 'swift' },
};
/** Grammar name -> the native grammar object (the same requires as src/languages). */
const NATIVE = {
  typescript: () => require('tree-sitter-typescript').typescript,
  tsx: () => require('tree-sitter-typescript').tsx,
  python: () => require('tree-sitter-python'),
  rust: () => require('tree-sitter-rust'),
  csharp: () => require('tree-sitter-c-sharp'),
  php: () => require('tree-sitter-php').php,
  cpp: () => require('tree-sitter-cpp'),
  swift: () => require('tree-sitter-swift'),
};
/** Native grammar `name` -> wasm file name (only c-sharp differs). */
const WASM_OF_NATIVE = { 'c-sharp': 'csharp' };
/** Golden fixtures per language (scripts/language-golden.js FIXTURES, read the other way round). */
const GOLDEN = {
  typescript: ['sample', 'sample-v2', 'phofast', 'level4', 'tscases'],
  python: ['pyshop', 'sample', 'sample-v2'],
  rust: ['rustshop'],
  csharp: ['csharpshop'],
  php: ['phpshop'],
  cpp: ['cppshop'],
  swift: ['swiftshop'],
};

function die(msg) {
  process.stderr.write(`wasm-bench: ${msg}\n`);
  process.exit(2);
}

/** web-tree-sitter as found from <dir>/node_modules; 0.22 exports the Parser class, 0.25+ { Parser, Language }. */
function loadWts(dir) {
  const req = require('module').createRequire(path.join(path.resolve(dir), 'noop.js'));
  const mod = req('web-tree-sitter');
  // package.json is not in the exports map of 0.25+: walk up from the entry file to it.
  let pkgDir = path.dirname(req.resolve('web-tree-sitter'));
  while (!fs.existsSync(path.join(pkgDir, 'package.json'))) pkgDir = path.dirname(pkgDir);
  const version = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version;
  const Parser = mod.Parser || mod;
  return { Parser, language: () => mod.Language || Parser.Language, version };
}

/** All files under dir whose extension is in exts (sorted, so every mode reads the same list). */
function listFiles(dir, exts) {
  const out = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) walk(path.join(d, ent.name));
      } else if (ent.isFile() && exts[path.extname(ent.name).toLowerCase()]) {
        out.push(path.join(d, ent.name));
      }
    }
  };
  walk(dir);
  return out.sort();
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const ms = (t0) => Number(process.hrtime.bigint() - t0) / 1e6;
const mb = (bytes) => bytes / (1024 * 1024);

/** Visits every named node the way the outline readers do; returns [named nodes, characters of named-leaf text]. */
function walkTree(root) {
  let nodes = 0;
  let chars = 0;
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    nodes++;
    void node.type;
    void node.startPosition.row;
    const kids = node.namedChildren;
    if (kids.length === 0) chars += node.text.length;
    for (let i = kids.length - 1; i >= 0; i--) if (kids[i]) stack.push(kids[i]);
  }
  return [nodes, chars];
}

// ---------------------------------------------------------------------------------------------------------------
// Child: one (files, mode) measurement. Prints one JSON line.

async function child(opts) {
  const files = JSON.parse(fs.readFileSync(opts.list, 'utf8'));
  const exts = LANGS[opts.lang];
  const sources = files.map((f) => fs.readFileSync(f, 'utf8'));
  const grammarOf = files.map((f) => exts[path.extname(f).toLowerCase()]);
  const needed = [...new Set(grammarOf)];
  const rssStart = process.memoryUsage().rss;
  const t0 = process.hrtime.bigint();
  const parsers = {};
  let version;
  let free = () => {};
  if (opts.mode === 'native') {
    const Parser = require('tree-sitter');
    version = require('tree-sitter/package.json').version;
    for (const g of needed) {
      const p = new Parser();
      p.setLanguage(NATIVE[g]());
      parsers[g] = (code) => {
        try {
          return p.parse(code);
        } catch {
          return p.parse(code, undefined, { bufferSize: Math.max(1024 * 1024, code.length * 2) }); // as treesitter.ts
        }
      };
    }
  } else {
    const wts = loadWts(opts.wts);
    version = wts.version;
    await wts.Parser.init();
    const Language = wts.language();
    for (const g of needed) {
      const lang = await Language.load(fs.readFileSync(path.join(GRAMMARS, `${g}.wasm`)));
      const p = new wts.Parser();
      p.setLanguage(lang);
      parsers[g] = (code) => p.parse(code);
    }
    if (opts.mode === 'wasm') free = (tree) => tree.delete();
  }
  const startupMs = ms(t0);
  const rssLoaded = process.memoryUsage().rss;

  const runs = [];
  const perFile = files.map(() => ({ parse: [], walk: [] }));
  let parity = null;
  let rssMax = rssLoaded;
  for (let r = 0; r < opts.runs; r++) {
    let parseTotal = 0;
    let walkTotal = 0;
    const shape = [];
    for (let i = 0; i < files.length; i++) {
      const tp = process.hrtime.bigint();
      const tree = parsers[grammarOf[i]](sources[i]);
      const parseMs = ms(tp);
      const tw = process.hrtime.bigint();
      const [nodes, chars] = walkTree(tree.rootNode);
      const hasError = tree.rootNode.hasError;
      const walkMs = ms(tw);
      free(tree);
      parseTotal += parseMs;
      walkTotal += walkMs;
      perFile[i].parse.push(parseMs);
      perFile[i].walk.push(walkMs);
      if (r === 0) shape.push(`${nodes}:${chars}:${hasError ? 1 : 0}`);
    }
    if (r === 0) parity = shape;
    runs.push({ parse: parseTotal, walk: walkTotal });
    rssMax = Math.max(rssMax, process.memoryUsage().rss);
  }
  const bytes = sources.reduce((n, s) => n + Buffer.byteLength(s), 0);
  const result = {
    mode: opts.mode,
    version,
    files: files.length,
    bytes,
    startupMs,
    parseMs: median(runs.map((x) => x.parse)),
    walkMs: median(runs.map((x) => x.walk)),
    firstRunMs: runs[0].parse + runs[0].walk,
    perFileParseMs: perFile.map((f) => median(f.parse)),
    rssStartMB: mb(rssStart),
    rssLoadedMB: mb(rssLoaded),
    rssEndMB: mb(process.memoryUsage().rss),
    rssMaxSampledMB: mb(rssMax),
    peakRssMB: process.resourceUsage().maxRSS / 1024, // kilobytes on every platform (Node docs)
    parity,
  };
  process.stdout.write(JSON.stringify(result) + '\n');
}

// ---------------------------------------------------------------------------------------------------------------
// Parent: per-language bench.

function runChild(lang, files, mode, opts, listFile) {
  fs.writeFileSync(listFile, JSON.stringify(files));
  const args = [__filename, '--child', '--lang', lang, '--mode', mode, '--list', listFile, '--runs', String(opts.runs), '--wts', opts.wts, '--grammars', GRAMMARS];
  const r = spawnSync(opts.exec, [...opts.execArgs, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) return { error: `child ${lang} ${mode} failed (status ${r.status}): ${(r.stderr || r.stdout).slice(-2000)}` };
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

const fmt = (x, d = 1) => (x === undefined || x === null || Number.isNaN(x) ? '-' : x.toFixed(d));

function bench(opts) {
  const sets = [];
  if (opts.defaultSets) {
    for (const lang of opts.langs) {
      const files = [...new Set(GOLDEN[lang].flatMap((f) => listFiles(path.join(FIXTURES, f), LANGS[lang])))].sort();
      sets.push({ set: 'fixtures', lang, files });
    }
    if (opts.langs.includes('typescript')) sets.push({ set: 'c4mp-src', lang: 'typescript', files: listFiles(path.join(ROOT, 'src'), LANGS.typescript) });
  }
  for (const [name, dir] of opts.sets) {
    for (const lang of opts.langs) {
      const files = listFiles(dir, LANGS[lang]);
      if (files.length) sets.push({ set: name, lang, files });
    }
  }
  const tmp = fs.mkdtempSync(path.join(opts.work, 'wasm-bench-'));
  const results = [];
  let failed = false;
  try {
    for (const s of sets) {
      const row = { set: s.set, lang: s.lang, files: s.files.length };
      for (const mode of opts.modes) {
        process.stderr.write(`wasm-bench: ${s.set} ${s.lang} ${mode} (${s.files.length} files)\n`);
        row[mode] = runChild(s.lang, s.files, mode, opts, path.join(tmp, 'files.json'));
        if (row[mode].error) {
          failed = true;
          process.stderr.write(`wasm-bench: ${row[mode].error}\n`);
        }
      }
      if (row.native && row.wasm && !row.native.error && !row.wasm.error) {
        const diff = row.native.parity.findIndex((p, i) => p !== row.wasm.parity[i]);
        row.parityEqual = diff < 0;
        if (diff >= 0) row.parityFirstDiff = `${path.relative(process.cwd(), s.files[diff])}: native ${row.native.parity[diff]} wasm ${row.wasm.parity[diff]}`;
      }
      for (const mode of opts.modes) if (row[mode] && !row[mode].error) delete row[mode].parity;
      results.push(row);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const head = ['set', 'language', 'files', 'KB', 'native parse ms', 'wasm parse ms', 'parse x', 'native walk ms', 'wasm walk ms', 'walk x',
    'native ms/file', 'wasm ms/file', 'total x', 'native peak MB', 'wasm peak MB', 'no-delete peak MB', 'mem x', 'parity'];
  const lines = [head];
  for (const r of results) {
    const n = r.native && !r.native.error ? r.native : null;
    const w = r.wasm && !r.wasm.error ? r.wasm : null;
    const k = r['wasm-nodelete'] && !r['wasm-nodelete'].error ? r['wasm-nodelete'] : null;
    const tot = (x) => (x ? x.parseMs + x.walkMs : NaN);
    lines.push([
      r.set, r.lang, String(r.files), fmt(((n || w || {}).bytes || 0) / 1024, 0),
      fmt(n && n.parseMs), fmt(w && w.parseMs), fmt(n && w && w.parseMs / n.parseMs, 2),
      fmt(n && n.walkMs), fmt(w && w.walkMs), fmt(n && w && w.walkMs / n.walkMs, 2),
      fmt(n && tot(n) / r.files, 3), fmt(w && tot(w) / r.files, 3), fmt(n && w && tot(w) / tot(n), 2),
      fmt(n && n.peakRssMB, 0), fmt(w && w.peakRssMB, 0), fmt(k && k.peakRssMB, 0), fmt(n && w && w.peakRssMB / n.peakRssMB, 2),
      r.parityEqual === undefined ? '-' : r.parityEqual ? 'equal' : 'DIFF',
    ]);
  }
  printTable(lines);
  const versions = [...new Set(results.flatMap((r) => opts.modes.map((m) => r[m] && r[m].version && `${m}=${r[m].version}`)).filter(Boolean))];
  const runtime = `${path.basename(opts.exec)} ${opts.execArgs.join(' ')}`.trim();
  process.stdout.write(`\nruns ${opts.runs} (median run); ${versions.join(', ')}; children: ${runtime}; parent node ${process.version} ${process.platform}-${process.arch}\n`);
  for (const r of results) if (r.parityFirstDiff) process.stdout.write(`parity: ${r.set} ${r.lang}: ${r.parityFirstDiff}\n`);
  if (opts.json) fs.writeFileSync(opts.json, JSON.stringify({ runs: opts.runs, node: process.version, results }, null, 2) + '\n');
  if (results.some((r) => r.parityEqual === false)) failed = true;
  process.exitCode = failed ? 1 : 0;
}

function printTable(lines) {
  const widths = lines[0].map((_, c) => Math.max(...lines.map((l) => l[c].length)));
  for (const l of lines) process.stdout.write(l.map((cell, c) => (c < 2 ? cell.padEnd(widths[c]) : cell.padStart(widths[c]))).join('  ') + '\n');
}

// ---------------------------------------------------------------------------------------------------------------
// Full scan: native vs wasm, through a preload that fills treesitter.ts's shared slot (require('util').__c4pmTreeSitter).

/** Called by the --scan preload (ESM, top-level await) before dist/bin/cli.js runs. */
async function installWasmParser(wtsDir, grammarsDir) {
  if (grammarsDir) GRAMMARS = grammarsDir;
  const wts = loadWts(wtsDir);
  await wts.Parser.init();
  const Language = wts.language();
  const langs = {};
  for (const f of fs.readdirSync(GRAMMARS).filter((n) => n.endsWith('.wasm'))) {
    langs[f.slice(0, -5)] = await Language.load(fs.readFileSync(path.join(GRAMMARS, f)));
  }
  class WasmParser {
    setLanguage(nativeGrammar) {
      const name = WASM_OF_NATIVE[nativeGrammar.name] || nativeGrammar.name;
      if (!langs[name]) throw new Error(`wasm-bench: no wasm grammar for ${nativeGrammar.name}`);
      this.parser = new wts.Parser();
      this.parser.setLanguage(langs[name]);
    }
    parse(code) {
      return this.parser.parse(code);
    }
  }
  require('util').__c4pmTreeSitter = { Parser: WasmParser, grammars: {} };
}

/** Preload source: prints the peak RSS at exit; with wasm also installs the wasm Parser first. */
function preload(wasm, wtsDir) {
  const lines = [
    `process.on('exit', () => process.stderr.write('wasm-bench-maxrss ' + process.resourceUsage().maxRSS + '\\n'));`,
  ];
  if (wasm) {
    lines.unshift(
      `import { createRequire } from 'module';`,
      `await createRequire(${JSON.stringify(__filename)})(${JSON.stringify(__filename)}).installWasmParser(${JSON.stringify(wtsDir)}, ${JSON.stringify(GRAMMARS)});`,
    );
  }
  return 'data:text/javascript,' + encodeURIComponent(lines.join('\n'));
}

function scan(opts) {
  const cli = path.join(ROOT, 'dist', 'bin', 'cli.js');
  if (!fs.existsSync(cli)) die(`${cli} not found: run npm run build first`);
  const rows = [];
  const outputs = {};
  let failed = false;
  for (const mode of ['native', 'wasm']) {
    const times = [];
    const peaks = [];
    for (let r = 0; r < opts.runs; r++) {
      const out = fs.mkdtempSync(path.join(opts.work, `wasm-bench-scan-${mode}-`));
      try {
        const args = ['--import', preload(mode === 'wasm', opts.wts), cli, 'snapshot', '--repo', opts.scan, '--out', out];
        if (opts.lang) args.push('--lang', opts.lang);
        const t0 = process.hrtime.bigint();
        const res = spawnSync(opts.exec, [...opts.execArgs, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
        const wall = ms(t0);
        if (res.status !== 0) {
          failed = true;
          process.stderr.write(`wasm-bench: ${mode} scan failed (status ${res.status}): ${(res.stderr || res.stdout).slice(-3000)}\n`);
          break;
        }
        const peak = /wasm-bench-maxrss (\d+)/.exec(res.stderr);
        times.push(wall);
        peaks.push(peak ? Number(peak[1]) / 1024 : NaN);
        if (r === 0) {
          outputs[mode] = ['outline.json', 'imports.json'].map((f) => (fs.existsSync(path.join(out, f)) ? fs.readFileSync(path.join(out, f), 'utf8') : ''));
        }
      } finally {
        fs.rmSync(out, { recursive: true, force: true });
      }
      process.stderr.write(`wasm-bench: scan ${mode} run ${r + 1}: ${fmt(times[times.length - 1], 0)} ms\n`);
    }
    rows.push({ mode, wallMs: times.length ? median(times) : NaN, min: Math.min(...times), peakMB: peaks.length ? Math.max(...peaks) : NaN });
  }
  const [n, w] = rows;
  const lines = [['mode', 'median wall ms', 'min wall ms', 'peak RSS MB']];
  for (const r of rows) lines.push([r.mode, fmt(r.wallMs, 0), fmt(r.min, 0), fmt(r.peakMB, 0)]);
  printTable(lines);
  const equal = outputs.native && outputs.wasm && outputs.native.every((t, i) => t === outputs.wasm[i]);
  process.stdout.write(`\nscan ${opts.scan}${opts.lang ? ` --lang ${opts.lang}` : ''}: wasm/native wall ${fmt(w.wallMs / n.wallMs, 2)}x, peak RSS ${fmt(w.peakMB / n.peakMB, 2)}x; ` +
    `outline.json + imports.json ${equal ? 'equal' : 'DIFFER'}; runs ${opts.runs}; web-tree-sitter ${loadWts(opts.wts).version}\n`);
  if (opts.json) fs.writeFileSync(opts.json, JSON.stringify({ scan: opts.scan, lang: opts.lang, runs: opts.runs, rows, outputsEqual: equal }, null, 2) + '\n');
  process.exitCode = failed ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    runs: 5, langs: Object.keys(LANGS), sets: [], defaultSets: true, modes: ['native', 'wasm', 'wasm-nodelete'],
    wts: ROOT, exec: process.execPath, execArgs: [], json: null, scan: null, lang: null, work: os.tmpdir(), child: false, mode: null, list: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) die(`${a} needs a value`);
      return argv[++i];
    };
    switch (a) {
      case '--runs': opts.runs = Number(val()); if (!(opts.runs >= 1)) die('--runs must be >= 1'); break;
      case '--langs': opts.langs = val().split(','); for (const l of opts.langs) if (!LANGS[l]) die(`unknown language ${l}`); break;
      case '--set': { const v = val(); const eq = v.indexOf('='); if (eq < 1) die('--set needs <name>=<dir>'); opts.sets.push([v.slice(0, eq), path.resolve(v.slice(eq + 1))]); break; }
      case '--no-default-sets': opts.defaultSets = false; break;
      case '--modes': opts.modes = val().split(','); for (const m of opts.modes) if (!['native', 'wasm', 'wasm-nodelete'].includes(m)) die(`unknown mode ${m}`); break;
      case '--wts': opts.wts = path.resolve(val()); break;
      case '--exec': opts.exec = val(); break;
      case '--exec-args': opts.execArgs = val().split(' ').filter(Boolean); break;
      case '--grammars': GRAMMARS = path.resolve(val()); break;
      case '--json': opts.json = path.resolve(val()); break;
      case '--scan': opts.scan = path.resolve(val()); break;
      case '--lang': opts.lang = val(); break;
      case '--work': opts.work = path.resolve(val()); break;
      case '--child': opts.child = true; break;
      case '--mode': opts.mode = val(); break;
      case '--list': opts.list = val(); break;
      case '-h': case '--help':
        process.stdout.write(fs.readFileSync(__filename, 'utf8').split('\n').slice(1).filter((l) => l.startsWith('//')).map((l) => l.replace(/^\/\/ ?/, '')).join('\n') + '\n');
        process.exit(0);
      default: die(`unknown argument ${a} (see --help)`);
    }
  }
  return opts;
}

if (require.main === module) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.child) {
    child(opts).catch((e) => {
      process.stderr.write(`${e && e.stack ? e.stack : e}\n`);
      process.exit(1);
    });
  } else if (opts.scan) {
    scan(opts);
  } else {
    bench(opts);
  }
} else {
  module.exports = { installWasmParser };
}
