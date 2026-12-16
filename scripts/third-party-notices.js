#!/usr/bin/env node
// third-party-notices.js <node_modules dir>      print THIRD-PARTY-NOTICES text for every package in that folder
//   [--grammars <grammars dir> [--grammar-licenses <dir>]]  ... plus the section of the wasm grammars that folder ships
// third-party-notices.js --npm <project dir>     print the notices of the npm package (THIRD-PARTY-NOTICES.txt there)
// third-party-notices.js --bun-section <version> print only the Bun runtime section (for the binaries)
// Walks the folder itself (npm ls fails on a path holding '#'): <dir>/<name>, <dir>/@scope/<name> and nested
// <pkg>/node_modules/... Per package: name, version, license from package.json, the full text of each licence
// file and NOTICE file at the package's top level. One block per name@version, sorted by name then version.
// A package with no license field and no licence file says "license: UNKNOWN" and warns on stderr; exit stays 0.
//
// Grammar section (b1073): since b800 the grammars/*.wasm files are built from npm-packed grammar packages that are no
// dependency (scripts/build-grammars.sh), so no node_modules folder holds their licences. build-grammars.sh copies
// each package's licence files into grammars/licenses/<package>@<version>/ (with a package.json of name, version,
// license). The section lists every *.wasm in <grammars dir>/SHA256SUMS (the files that channel ships: all nine in
// the npm package, those of carried-grammars.sh in the zip and the binaries), grouped by the
// package@version SOURCE.txt names for it, with that package's licence texts and any source patch SOURCE.txt lists. A
// shipped wasm missing from SOURCE.txt, or a package without its licences folder or without a licence, is an error
// (exit 1): no grammar ships unlisted.
// --npm: the npm package installs its dependencies with their own licence files; this lists what is built into it:
// web-tree-sitter (from <project>/node_modules, the runtime of the grammars) and the grammar section of
// <project>/grammars. No c4mp version in it, so the committed file stays the same across version bumps.
'use strict';
const fs = require('fs');
const path = require('path');

const RULE = '-'.repeat(72);
const LICENSE_FILE = /^(licen[cs]e|copying)(\.[a-z]+|-[a-z0-9.-]+)?$/i;
const NOTICE_FILE = /^(notice|thirdpartynotice(text)?)(\.[a-z]+)?$/i;

function usage() {
  console.error('usage: third-party-notices.js <node_modules dir> [--grammars <grammars dir> [--grammar-licenses <dir>]]');
  console.error('       third-party-notices.js --npm <project dir> | --bun-section <bun version>');
  process.exit(2);
}

function fail(message) {
  console.error(`[third-party-notices] ERROR: ${message}`);
  process.exit(1);
}

function bunSection(version) {
  return [
    RULE,
    `Bun runtime ${version} (MIT)`,
    RULE,
    'The c4mp single-file executables embed the Bun runtime (https://bun.sh), MIT licensed. Bun itself includes',
    'third-party code (for example JavaScriptCore from WebKit, LGPL-2) under their own licences, listed at',
    'https://bun.sh/docs/project/licensing',
    '',
  ].join('\n');
}

// license field: a string, {type}, or a licenses array of strings / {type}.
function licenseOf(pkg) {
  const one = (l) => (typeof l === 'string' ? l : l && typeof l.type === 'string' ? l.type : '');
  if (pkg.license) return one(pkg.license);
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map(one).filter(Boolean).join(' OR ');
  return '';
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function subdirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch { return []; }
}

// Every package folder under a node_modules dir, nested node_modules included.
function walk(modulesDir, out) {
  for (const name of subdirs(modulesDir)) {
    if (name === '.bin' || name.startsWith('.')) continue;
    if (name.startsWith('@')) {
      for (const sub of subdirs(path.join(modulesDir, name))) visit(path.join(modulesDir, name, sub), out);
    } else {
      visit(path.join(modulesDir, name), out);
    }
  }
  return out;
}

function visit(pkgDir, out) {
  const pkg = readJson(path.join(pkgDir, 'package.json'));
  if (pkg && pkg.name) out.push({ dir: pkgDir, pkg });
  const nested = path.join(pkgDir, 'node_modules');
  if (fs.existsSync(nested)) walk(nested, out);
}

function filesMatching(dir, re) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && re.test(e.name)).map((e) => e.name).sort();
  } catch { return []; }
}

function block({ dir, pkg }) {
  const license = licenseOf(pkg);
  const licenseFiles = filesMatching(dir, LICENSE_FILE);
  const noticeFiles = filesMatching(dir, NOTICE_FILE).filter((f) => !licenseFiles.includes(f));
  const shown = license || (licenseFiles.length ? 'no license field; see the licence text' : 'license: UNKNOWN');
  const lines = [RULE, `${pkg.name} ${pkg.version || '?'} (${shown})`, RULE];
  if (!license && licenseFiles.length === 0) {
    console.error(`[third-party-notices] WARNING: ${pkg.name}@${pkg.version || '?'} has no license field and no licence file (license: UNKNOWN)`);
    lines.push('(no licence file in the package; package.json license: UNKNOWN)');
  } else if (licenseFiles.length === 0) {
    lines.push(`(no licence file in the package; package.json license: ${license})`);
  }
  for (const f of licenseFiles) lines.push(fs.readFileSync(path.join(dir, f), 'utf8').trimEnd());
  for (const f of noticeFiles) {
    lines.push('', `--- NOTICE (${f}) ---`, fs.readFileSync(path.join(dir, f), 'utf8').trimEnd());
  }
  lines.push('');
  return lines.join('\n');
}

function isDir(dir) {
  return Boolean(fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory());
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (err) { return fail(`cannot read ${file}: ${err.message}`); }
}

// The *.wasm files a grammars folder ships: its SHA256SUMS lines `<sha256>  <name>.wasm`.
function shippedWasm(grammarsDir) {
  const names = [];
  for (const line of readText(path.join(grammarsDir, 'SHA256SUMS')).split('\n')) {
    const m = /^[0-9a-f]{64} {2}(\S+\.wasm)$/.exec(line.trim());
    if (m) names.push(m[1]);
  }
  return names.sort();
}

// SOURCE.txt (build-grammars.sh): `<file>  <package>@<version>  ...` rows and `# patched: <file>: <what>` lines.
function grammarSources(grammarsDir) {
  const rows = new Map();
  const patches = [];
  for (const line of readText(path.join(grammarsDir, 'SOURCE.txt')).split('\n')) {
    const patched = /^# patched: (\S+): (.*)$/.exec(line);
    if (patched) patches.push({ file: patched[1], what: patched[2] });
    if (line.trim() === '' || line.startsWith('#')) continue;
    const [file, spec] = line.trim().split(/\s+/);
    const at = spec ? spec.lastIndexOf('@') : -1;
    if (at <= 0) fail(`bad SOURCE.txt row in ${grammarsDir}: ${line}`);
    rows.set(file, { name: spec.slice(0, at), version: spec.slice(at + 1) });
  }
  return { rows, patches };
}

function grammarSection(grammarsDir, licensesDir) {
  const wasm = shippedWasm(grammarsDir);
  if (wasm.length === 0) fail(`${path.join(grammarsDir, 'SHA256SUMS')} lists no .wasm grammar`);
  const { rows, patches } = grammarSources(grammarsDir);
  const byPackage = new Map();
  for (const file of wasm) {
    const row = rows.get(file);
    if (!row) fail(`${file} is in ${path.join(grammarsDir, 'SHA256SUMS')} but not in SOURCE.txt (package and version unknown)`);
    const key = `${row.name}@${row.version}`;
    if (!byPackage.has(key)) byPackage.set(key, { ...row, files: [] });
    byPackage.get(key).files.push(file);
  }
  const blocks = [...byPackage.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, entry]) => {
    const dir = path.join(licensesDir, key);
    const pkg = readJson(path.join(dir, 'package.json'));
    if (!pkg || pkg.name !== entry.name || pkg.version !== entry.version) {
      fail(`no licences of ${key} in ${dir} (run scripts/build-grammars.sh)`);
    }
    if (!licenseOf(pkg) || filesMatching(dir, LICENSE_FILE).length === 0) fail(`${key}: no license field or no licence file in ${dir}`);
    const text = block({ dir, pkg }).split('\n');
    const extra = [`Built into: ${entry.files.map((f) => `grammars/${f}`).join(', ')} (WebAssembly, compiled from the package's src/; grammars/SOURCE.txt)`];
    for (const p of patches.filter((patch) => entry.files.includes(patch.file))) extra.push(`Modified: ${p.file}: ${p.what}`);
    text.splice(3, 0, ...extra, '');
    return text.join('\n');
  });
  const head = [
    '',
    'WebAssembly grammars',
    '====================',
    'The grammars/*.wasm files are built from these tree-sitter grammar packages (scripts/build-grammars.sh) and run by',
    'web-tree-sitter.',
    '',
  ];
  return head.join('\n') + '\n' + blocks.join('\n');
}

function npmNotices(projectDir) {
  const wts = path.join(projectDir, 'node_modules', 'web-tree-sitter');
  const pkg = readJson(path.join(wts, 'package.json'));
  if (!pkg) fail(`web-tree-sitter is not installed in ${path.join(projectDir, 'node_modules')} (run npm ci)`);
  const head = [
    'c4mp third-party notices (npm package)',
    '======================================',
    'npm installs the dependencies of c4mp with their own licence files. Built into the package or run by it:',
    '',
  ];
  return head.join('\n') + '\n' + block({ dir: wts, pkg }) + grammarSection(path.join(projectDir, 'grammars'), path.join(projectDir, 'grammars', 'licenses'));
}

function main(argv) {
  if (argv[0] === '--bun-section') {
    if (!argv[1]) usage();
    process.stdout.write(bunSection(argv[1]));
    return;
  }
  if (argv[0] === '--npm') {
    if (!argv[1] || argv.length > 2) usage();
    if (!isDir(argv[1])) fail(`${argv[1]} is not a folder`);
    process.stdout.write(npmNotices(argv[1]));
    return;
  }
  const modulesDir = argv[0];
  if (!modulesDir || modulesDir.startsWith('--')) usage();
  let grammarsDir = '';
  let licensesDir = '';
  for (let i = 1; i < argv.length; i += 2) {
    if (argv[i] === '--grammars' && argv[i + 1]) grammarsDir = argv[i + 1];
    else if (argv[i] === '--grammar-licenses' && argv[i + 1]) licensesDir = argv[i + 1];
    else usage();
  }
  if (licensesDir && !grammarsDir) usage();
  if (!isDir(modulesDir)) fail(`${modulesDir} is not a folder`);
  if (grammarsDir && !isDir(grammarsDir)) fail(`${grammarsDir} is not a folder`);
  const seen = new Set();
  const pkgs = walk(modulesDir, [])
    .filter(({ pkg }) => {
      const key = `${pkg.name}@${pkg.version}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (a.pkg.name < b.pkg.name ? -1 : a.pkg.name > b.pkg.name ? 1
      : String(a.pkg.version).localeCompare(String(b.pkg.version), 'en', { numeric: true })));
  const project = readJson(path.join(path.resolve(modulesDir), '..', 'package.json'));
  const head = ['c4mp third-party notices', '========================'];
  head.push(project && project.version
    ? `c4mp ${project.version} includes these packages.`
    : 'c4mp includes these packages.');
  const grammars = grammarsDir ? grammarSection(grammarsDir, licensesDir || path.join(grammarsDir, 'licenses')) : '';
  process.stdout.write(head.join('\n') + '\n\n' + pkgs.map(block).join('\n') + grammars);
}

main(process.argv.slice(2));
