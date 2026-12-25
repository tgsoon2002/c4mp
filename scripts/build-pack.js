#!/usr/bin/env node
// Builds one language pack (Phase 39 LP-7, b1060): TypeScript in <pack>/src -> CommonJS in <pack>/dist, then checks the
// pack the way the loader will. No bundler: each file is transpiled on its own (typescript's transpileModule), so
// `import type` of c4mp types (packs/<id>/src/kit.ts) is erased and nothing of c4mp is required at run time. Type
// checking is a separate step (`tsc -p packs/<id>/tsconfig.json`, or `npm run typecheck` of Project).
//
//   node scripts/build-pack.js [<pack folder>...]     default: every folder under packs/ with a c4mp-pack.json
//
// Checks (each failure names the pack and the file): c4mp-pack.json is valid for this c4mp (the loader's
// validatePackManifest, needs `npm run build` of Project first); package.json and the manifest agree on name and
// version; every grammar file exists and has the manifest's sha256; main exists after the build; every `require()` in
// dist is a relative file of dist or the node built-in `path` or `fs` (a pack may not need anything else).
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const PROJECT = path.resolve(__dirname, '..');
const ALLOWED_BUILTINS = new Set(['path', 'fs']);

function sourceFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out.sort();
}

/** Builds the pack at `dir`; returns { name, version, files } and throws an Error naming the pack on any problem. */
function buildPack(dir) {
  dir = path.resolve(dir);
  const fail = (text) => { throw new Error(`pack ${path.relative(PROJECT, dir) || dir}: ${text}`); };
  const readJson = (file) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch (err) { return fail(`cannot read ${file}: ${err.message}`); }
  };
  const manifest = readJson('c4mp-pack.json');
  const pkg = readJson('package.json');
  if (pkg.name !== manifest.name || pkg.version !== manifest.version) {
    fail(`package.json (${pkg.name} ${pkg.version}) and c4mp-pack.json (${manifest.name} ${manifest.version}) must agree on name and version`);
  }
  // The loader's own manifest check, when c4mp is built.
  const api = path.join(PROJECT, 'dist', 'src', 'languages', 'packApi.js');
  if (fs.existsSync(api)) {
    const problems = require(api).validatePackManifest(manifest, 'c4mp-pack.json');
    if (problems.length > 0) fail(problems.join('; '));
  }
  for (const g of manifest.grammars || []) {
    let bytes;
    try { bytes = fs.readFileSync(path.join(dir, g.file)); } catch (err) { fail(`grammar ${g.file}: ${err.message}`); }
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (sha !== g.sha256) fail(`grammar ${g.file}: sha256 is ${sha}, c4mp-pack.json says ${g.sha256}`);
  }

  const src = path.join(dir, 'src');
  const dist = path.join(dir, 'dist');
  fs.rmSync(dist, { recursive: true, force: true });
  const files = [];
  for (const file of sourceFiles(src)) {
    const rel = path.relative(src, file).replace(/\.ts$/, '.js');
    const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      fileName: file,
      reportDiagnostics: true,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: false, sourceMap: false, newLine: ts.NewLineKind.LineFeed },
    });
    const errors = (out.diagnostics || []).filter((d) => d.category === ts.DiagnosticCategory.Error);
    if (errors.length > 0) fail(`${path.relative(dir, file)}: ${errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('; ')}`);
    fs.mkdirSync(path.dirname(path.join(dist, rel)), { recursive: true });
    fs.writeFileSync(path.join(dist, rel), out.outputText);
    files.push(rel);
  }
  if (!fs.existsSync(path.join(dir, manifest.main))) fail(`main ${manifest.main} was not built (is there a src/${path.basename(manifest.main, '.js')}.ts?)`);
  for (const rel of files) {
    const text = fs.readFileSync(path.join(dist, rel), 'utf8');
    for (const m of text.matchAll(/\brequire\((["'])([^"']+)\1\)/g)) {
      const spec = m[2];
      if (spec.startsWith('.')) {
        const target = path.resolve(path.dirname(path.join(dist, rel)), spec);
        if (!fs.existsSync(`${target}.js`) && !fs.existsSync(target)) fail(`dist/${rel} requires ${spec}, which is not in dist`);
      } else if (!ALLOWED_BUILTINS.has(spec)) {
        fail(`dist/${rel} requires '${spec}': a pack may require only ${[...ALLOWED_BUILTINS].join(', ')} (everything else comes from the PackHost)`);
      }
    }
  }
  return { name: manifest.name, version: manifest.version, files };
}

/** Every pack folder under packs/ (a folder with c4mp-pack.json). */
function allPacks() {
  const root = path.join(PROJECT, 'packs');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, e.name, 'c4mp-pack.json'))).map((e) => path.join(root, e.name));
}

function newestMtime(dir, accept) {
  let newest = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) newest = Math.max(newest, newestMtime(p, accept));
    else if (accept(e.name)) newest = Math.max(newest, fs.statSync(p).mtimeMs);
  }
  return newest;
}

/** True when <pack>/dist holds the manifest's main and is newer than the pack's src, manifest, package.json and this script. */
function packIsFresh(dir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'c4mp-pack.json'), 'utf8'));
    const main = path.join(dir, manifest.main);
    if (!fs.existsSync(main)) return false;
    const dist = path.join(dir, 'dist');
    const built = Math.min(statOldest(dist), fs.statSync(main).mtimeMs);
    const inputs = Math.max(
      newestMtime(path.join(dir, 'src'), (n) => n.endsWith('.ts')),
      fs.statSync(path.join(dir, 'c4mp-pack.json')).mtimeMs,
      fs.statSync(path.join(dir, 'package.json')).mtimeMs,
      fs.statSync(__filename).mtimeMs,
    );
    return built > inputs;
  } catch {
    return false;
  }
}

function statOldest(dir) {
  let oldest = Infinity;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    oldest = Math.min(oldest, e.isDirectory() ? statOldest(p) : fs.statSync(p).mtimeMs);
  }
  return oldest;
}

const LOCK_FILE = path.join(PROJECT, 'node_modules', '.c4mp-pack-build.lock');
const LOCK_WAIT_MS = 120000; // give up waiting (and fail) after this long
const LOCK_STALE_MS = 60000; // a lock older than this belongs to a killed run and is taken over

/** Runs fn() holding an exclusive lock file (O_EXCL create), so two processes never build the packs at once (b1329). */
function withBuildLock(fn) {
  fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true });
  const start = Date.now();
  for (;;) {
    try {
      fs.closeSync(fs.openSync(LOCK_FILE, 'wx'));
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try {
        if (Date.now() - fs.statSync(LOCK_FILE).mtimeMs > LOCK_STALE_MS) fs.rmSync(LOCK_FILE, { force: true });
      } catch { /* the holder just released it */ }
      if (Date.now() - start > LOCK_WAIT_MS) throw new Error(`pack build lock ${LOCK_FILE} still held after ${LOCK_WAIT_MS} ms`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(LOCK_FILE, { force: true });
  }
}

/** Builds every pack that is missing or stale, under the build lock; a second process waits, then finds them fresh and skips. */
function ensurePacksBuilt() {
  if (allPacks().every(packIsFresh)) return;
  withBuildLock(() => {
    for (const dir of allPacks()) if (!packIsFresh(dir)) buildPack(dir);
  });
}

module.exports = { buildPack, allPacks, ensurePacksBuilt };

if (require.main === module) {
  const args = process.argv.slice(2);
  const dirs = args.length > 0 ? args : allPacks();
  try {
    for (const dir of dirs) {
      const r = buildPack(dir);
      console.log(`built ${r.name}@${r.version}: ${r.files.length} files in ${path.relative(process.cwd(), path.join(path.resolve(dir), 'dist')) || 'dist'}`);
    }
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
