#!/usr/bin/env node
// Release the language packs (Phase 39 LP-10, b1067): per pack, check, test, build and `npm pack` it, and write a
// release manifest with the npm integrity and sizes. It NEVER publishes: it prints the exact `npm publish` commands
// for K to run (no token is read or needed here).
//
//   node scripts/release-packs.js [--only <pack>[,<pack>...]] [--out <dir>] [--offline] [--skip-tests] [--yes] [--json]
//
// Packs: every folder under Project/packs/ with a package.json (no fixed list); --only picks some by folder name
// (`python`) or package name (`@c4mp/lang-python`). Per pack, in this order:
//   1. package.json and c4mp-pack.json agree on name and version; every grammar file has the manifest's sha256.
//   2. The version was not released before: not in <out>/release-manifest.json (the previous runs) and, unless
//      --offline, not on the npm registry (`npm view <name>@<version> version`, a read; E404 = not there).
//      Steps 1-2 run for every chosen pack first; any problem stops the run before a test or a pack is made.
//   3. Its tests: `npm test -- packs/<id>/` in Project (--skip-tests skips them; refused with --yes).
//   4. Build (scripts/build-pack.js) and `npm pack --json --ignore-scripts` into a staging folder.
//   5. The tarball is read back: sha512 integrity (as npm writes it: `sha512-<base64>`), sha1 shasum, packed size
//      (bytes of the .tgz), unpacked size (sum of the file sizes in it), file count; each must equal what npm
//      reported. The tarball must hold package.json, c4mp-pack.json, LICENSE, main, and every grammar with the
//      manifest's sha256 plus at least one grammars/LICENSE.* (the grammar's licence notice).
// Dry run by default: everything above runs, the tarballs are made in a temporary folder and removed, nothing is
// written to <out>. --yes: the tarballs move into <out> (a file already there is never overwritten: the run stops)
// and their entries are appended to <out>/release-manifest.json; then the publish commands are printed.
// <out> default: $C4MP_RELEASE_DIR/packs, else <repo>/Release/packs (Release/ is git-ignored).
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');
const { buildPack } = require('./build-pack');

const PROJECT = path.resolve(__dirname, '..');
const PACKS_ROOT = path.join(PROJECT, 'packs');
const MANIFEST_FILE = 'release-manifest.json';
const MANIFEST_SCHEMA = 1;

class ReleaseError extends Error {}

/** sha512 integrity of `bytes` the way npm writes it (`sha512-<base64>`), and its sha1 hex shasum. */
function integrityOf(bytes) {
  return {
    integrity: `sha512-${crypto.createHash('sha512').update(bytes).digest('base64')}`,
    shasum: crypto.createHash('sha1').update(bytes).digest('hex'),
  };
}

/** The regular files of a gzipped tar (ustar, as npm writes it): [{ path, size, data }], `package/` prefix removed. */
function readTarball(tgzBytes) {
  const tar = zlib.gunzipSync(tgzBytes);
  const files = [];
  const text = (buf, start, len) => { const s = buf.subarray(start, start + len); const z = s.indexOf(0); return s.subarray(0, z < 0 ? s.length : z).toString('utf8'); };
  let longName = null;
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const sizeText = text(header, 124, 12).trim();
    const size = sizeText === '' ? 0 : parseInt(sizeText, 8);
    if (!Number.isFinite(size)) throw new ReleaseError(`tarball: bad size field at byte ${offset}`);
    const type = String.fromCharCode(header[156] || 48);
    const prefix = text(header, 345, 155);
    let name = longName ?? (prefix ? `${prefix}/${text(header, 0, 100)}` : text(header, 0, 100));
    longName = null;
    const data = tar.subarray(offset + 512, offset + 512 + size);
    if (type === 'L') longName = data.toString('utf8').replace(/\0+$/, '');
    else if (type === 'x') {
      const m = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8'));
      if (m) longName = m[1];
    } else if (type === '0') {
      name = name.replace(/^package\//, '');
      files.push({ path: name, size, data: Buffer.from(data) });
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/** Integrity, sizes and contents of a pack tarball. */
function describeTarball(tgzPath) {
  const bytes = fs.readFileSync(tgzPath);
  const files = readTarball(bytes);
  return {
    ...integrityOf(bytes),
    packedSize: bytes.length,
    unpackedSize: files.reduce((sum, f) => sum + f.size, 0),
    fileCount: files.length,
    files,
  };
}

/** Every pack folder under `root` (a folder with a package.json), sorted by name. */
function discoverPacks(root = PACKS_ROOT) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, e.name, 'package.json')))
    .map((e) => e.name).sort()
    .map((id) => readPack(path.join(root, id)));
}

/** id (folder name), dir, name, version and grammars of one pack; throws naming the pack when its files disagree. */
function readPack(dir) {
  const id = path.basename(dir);
  const readJson = (file) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch (err) { throw new ReleaseError(`pack ${id}: cannot read ${file}: ${err.message}`); }
  };
  const pkg = readJson('package.json');
  const manifest = readJson('c4mp-pack.json');
  return { id, dir, name: pkg.name, version: pkg.version, main: manifest.main, pkg, manifest, grammars: manifest.grammars || [] };
}

/** Keeps the packs `only` names (folder or package names); an unknown name throws, listing the packs there are. */
function selectPacks(packs, only) {
  if (!only || only.length === 0) return packs;
  const out = [];
  for (const want of only) {
    const hit = packs.find((p) => p.id === want || p.name === want);
    if (!hit) throw new ReleaseError(`--only ${want}: no such pack (packs: ${packs.map((p) => p.id).join(', ') || 'none'})`);
    if (!out.includes(hit)) out.push(hit);
  }
  return out;
}

/** Problems of a pack before release: name/version agreement and grammar sha256 against c4mp-pack.json. */
function checkPack(pack) {
  const problems = [];
  if (pack.pkg.name !== pack.manifest.name || pack.pkg.version !== pack.manifest.version) {
    problems.push(`package.json (${pack.pkg.name} ${pack.pkg.version}) and c4mp-pack.json (${pack.manifest.name} ${pack.manifest.version}) disagree`);
  }
  if (!pack.name || !pack.version) problems.push('package.json has no name or version');
  for (const g of pack.grammars) {
    let bytes;
    try { bytes = fs.readFileSync(path.join(pack.dir, g.file)); } catch (err) { problems.push(`grammar ${g.file}: ${err.message}`); continue; }
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (sha !== g.sha256) problems.push(`grammar ${g.file}: sha256 is ${sha}, c4mp-pack.json says ${g.sha256}`);
  }
  return problems;
}

/** The release manifest in `outDir` ({ schemaVersion, releases: [] } when there is none yet). */
function readReleaseManifest(outDir) {
  const file = path.join(outDir, MANIFEST_FILE);
  if (!fs.existsSync(file)) return { schemaVersion: MANIFEST_SCHEMA, releases: [] };
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) { throw new ReleaseError(`${file}: ${err.message}`); }
  if (!data || data.schemaVersion !== MANIFEST_SCHEMA || !Array.isArray(data.releases)) {
    throw new ReleaseError(`${file}: not a release manifest (schemaVersion ${MANIFEST_SCHEMA} with a releases array)`);
  }
  return data;
}

/** Whether name@version is on the npm registry: true, false (E404), or throws on any other answer. */
function registryHas(name, version) {
  const r = spawnSync('npm', ['view', `${name}@${version}`, 'version', '--json'], { encoding: 'utf8', timeout: 60000 });
  if (r.status === 0) return r.stdout.trim() !== '';
  if (/E404/.test(`${r.stdout}${r.stderr}`)) return false;
  throw new ReleaseError(`npm view ${name}@${version} failed (${r.error ? r.error.message : `exit ${r.status}`}): ${(r.stderr || '').trim().split('\n').slice(-1)[0] || ''}; run with --offline to check the release manifest only`);
}

/** Why name@version may not be released again (null when it may): an earlier entry of the manifest, or the registry. */
function alreadyReleased(pack, previous, checkRegistry) {
  const before = previous.releases.find((r) => r.name === pack.name && r.version === pack.version);
  if (before) return `${pack.name}@${pack.version} was already released (${MANIFEST_FILE}: ${before.tarball}, ${before.integrity}, ${before.releasedAt}); bump the version in package.json and c4mp-pack.json`;
  if (checkRegistry(pack.name, pack.version)) return `${pack.name}@${pack.version} is already on the npm registry; bump the version in package.json and c4mp-pack.json`;
  return null;
}

/** Runs the pack's jest tests from Project; throws naming the pack when they fail. */
function runPackTests(pack) {
  const r = spawnSync('npm', ['test', '--', `packs/${pack.id}/`], { cwd: PROJECT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status !== 0) {
    const tail = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').slice(-15).join('\n');
    throw new ReleaseError(`pack ${pack.id}: tests failed (npm test -- packs/${pack.id}/, exit ${r.status})\n${tail}`);
  }
}

/**
 * `npm pack` of a built pack into `dest`; returns npm's JSON entry for it. npm reads text after "#" in a folder path as a
 * URL fragment (ENOENT; b1322, b1325), so the pack is packed from a copy under the OS temp folder when its path has a "#".
 */
function npmPack(pack, dest) {
  const copy = pack.dir.includes('#') ? fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-pack-copy-')) : null;
  try {
    if (copy) fs.cpSync(pack.dir, copy, { recursive: true, filter: (src) => path.basename(src) !== 'node_modules' });
    return npmPackIn(pack, copy || pack.dir, dest);
  } finally {
    if (copy) fs.rmSync(copy, { recursive: true, force: true });
  }
}

/** `npm pack` run in folder `cwd` (a copy of the pack, or the pack itself). */
function npmPackIn(pack, cwd, dest) {
  const r = spawnSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dest], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new ReleaseError(`pack ${pack.id}: npm pack failed (exit ${r.status}): ${(r.stderr || '').trim()}`);
  let entries;
  try { entries = JSON.parse(r.stdout.slice(r.stdout.indexOf('['))); } catch (err) { throw new ReleaseError(`pack ${pack.id}: cannot read npm pack --json output: ${err.message}`); }
  if (!Array.isArray(entries) || entries.length !== 1) throw new ReleaseError(`pack ${pack.id}: npm pack made ${Array.isArray(entries) ? entries.length : 'no'} tarballs, expected 1`);
  return entries[0];
}

/** Checks a tarball against npm's report and the pack's manifest; returns the release entry (without releasedAt). */
function verifyTarball(pack, tgzPath, reported) {
  const t = describeTarball(tgzPath);
  const fail = (text) => { throw new ReleaseError(`pack ${pack.id}: ${path.basename(tgzPath)}: ${text}`); };
  if (reported) {
    if (reported.integrity !== t.integrity) fail(`integrity ${t.integrity}, npm reported ${reported.integrity}`);
    if (reported.size !== t.packedSize) fail(`packed size ${t.packedSize}, npm reported ${reported.size}`);
    if (reported.unpackedSize !== t.unpackedSize) fail(`unpacked size ${t.unpackedSize}, npm reported ${reported.unpackedSize}`);
  }
  const byPath = new Map(t.files.map((f) => [f.path, f]));
  for (const need of ['package.json', 'c4mp-pack.json', 'LICENSE', pack.main]) {
    if (!byPath.has(need)) fail(`${need} is missing`);
  }
  const inPkg = JSON.parse(byPath.get('package.json').data.toString('utf8'));
  if (inPkg.name !== pack.name || inPkg.version !== pack.version) fail(`holds ${inPkg.name}@${inPkg.version}, expected ${pack.name}@${pack.version}`);
  const grammars = [];
  for (const g of pack.grammars) {
    const f = byPath.get(g.file);
    if (!f) fail(`grammar ${g.file} is missing`);
    const sha = crypto.createHash('sha256').update(f.data).digest('hex');
    if (sha !== g.sha256) fail(`grammar ${g.file}: sha256 is ${sha}, c4mp-pack.json says ${g.sha256}`);
    grammars.push({ name: g.name, file: g.file, sha256: sha, size: f.size });
  }
  if (pack.grammars.length > 0 && !t.files.some((f) => /^grammars\/LICENSE\./.test(f.path))) fail('no grammars/LICENSE.* (the grammar\'s licence notice)');
  return {
    name: pack.name,
    version: pack.version,
    pack: pack.id,
    tarball: path.basename(tgzPath),
    integrity: t.integrity,
    shasum: t.shasum,
    packedSize: t.packedSize,
    unpackedSize: t.unpackedSize,
    fileCount: t.fileCount,
    grammars,
  };
}

/** The publish command K runs for one released tarball. */
function publishCommand(outDir, entry) {
  const tgz = path.join(outDir, entry.tarball);
  // npm publish also reads "#" in a path as a URL fragment: a file: URL (which writes it as %23) is the form it accepts.
  if (tgz.includes('#')) return `npm publish ${JSON.stringify(pathToFileURL(tgz).href)} --access public`;
  return `npm publish ${JSON.stringify(tgz).replace(/^"(.*)"$/, (m, s) => (/[\s"'$`\\]/.test(s) ? m : s))} --access public`;
}

/**
 * Releases packs. Options: packsRoot, only[], outDir, yes, offline, skipTests, and for tests runTests(pack) and
 * checkRegistry(name, version). Returns { dryRun, outDir, entries, commands }; throws ReleaseError on any refusal.
 */
function releasePacks(opts = {}) {
  const outDir = path.resolve(opts.outDir || defaultOutDir());
  const log = opts.log || (() => {});
  if (opts.yes && opts.skipTests && !opts.runTests) throw new ReleaseError('--skip-tests is for dry runs only: a release (--yes) runs every pack\'s tests');
  const runTests = opts.runTests || (opts.skipTests ? null : runPackTests);
  const checkRegistry = opts.offline ? () => false : (opts.checkRegistry || registryHas);
  const packs = selectPacks(discoverPacks(opts.packsRoot || PACKS_ROOT), opts.only);
  if (packs.length === 0) throw new ReleaseError(`no packs under ${opts.packsRoot || PACKS_ROOT}`);
  const previous = readReleaseManifest(outDir);

  // Every check before any test or tarball: a refusal leaves nothing half done.
  const problems = [];
  for (const pack of packs) {
    for (const p of checkPack(pack)) problems.push(`pack ${pack.id}: ${p}`);
    const why = alreadyReleased(pack, previous, checkRegistry);
    if (why) problems.push(`pack ${pack.id}: ${why}`);
  }
  if (problems.length > 0) throw new ReleaseError(`refused, nothing was packed:\n  ${problems.join('\n  ')}`);

  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'c4mp-release-packs-'));
  const entries = [];
  try {
    for (const pack of packs) {
      if (runTests) { log(`test   ${pack.id}`); runTests(pack); } else log(`test   ${pack.id}: skipped (--skip-tests)`);
      log(`build  ${pack.id}`);
      buildPack(pack.dir);
      log(`pack   ${pack.id}`);
      const reported = npmPack(pack, staging);
      const entry = verifyTarball(pack, path.join(staging, reported.filename), reported);
      entry.tests = runTests ? 'passed' : 'skipped';
      entries.push(entry);
    }
    if (opts.yes) {
      fs.mkdirSync(outDir, { recursive: true });
      for (const e of entries) {
        if (fs.existsSync(path.join(outDir, e.tarball))) throw new ReleaseError(`${path.join(outDir, e.tarball)} exists; a released tarball is never overwritten (bump the version, or move the file away if it was never published)`);
      }
      const releasedAt = new Date().toISOString();
      for (const e of entries) {
        fs.copyFileSync(path.join(staging, e.tarball), path.join(outDir, e.tarball), fs.constants.COPYFILE_EXCL);
        e.releasedAt = releasedAt;
      }
      const manifest = { schemaVersion: MANIFEST_SCHEMA, releases: [...previous.releases, ...entries] };
      const tmp = path.join(outDir, `.${MANIFEST_FILE}.tmp`);
      fs.writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
      fs.renameSync(tmp, path.join(outDir, MANIFEST_FILE));
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
  return { dryRun: !opts.yes, outDir, entries, commands: entries.map((e) => publishCommand(outDir, e)) };
}

function defaultOutDir() {
  const env = process.env.C4MP_RELEASE_DIR || process.env.C4PM_RELEASE_DIR;
  return path.join(env ? path.resolve(env) : path.join(PROJECT, '..', 'Release'), 'packs');
}

function parseArgs(argv) {
  const opts = { only: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => { if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new ReleaseError(`${a} needs a value`); return argv[++i]; };
    if (a === '--only') opts.only.push(...value().split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--out') opts.outDir = value();
    else if (a === '--yes') opts.yes = true;
    else if (a === '--offline') opts.offline = true;
    else if (a === '--skip-tests') opts.skipTests = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else throw new ReleaseError(`unknown option ${a} (see --help)`);
  }
  return opts;
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`;

function main(argv) {
  let opts;
  try { opts = parseArgs(argv); } catch (err) { console.error(`error: ${err.message}`); return 2; }
  if (opts.help) {
    console.log('usage: node scripts/release-packs.js [--only <pack>[,<pack>]] [--out <dir>] [--offline] [--skip-tests] [--yes] [--json]\n'
      + 'Checks, tests, builds and npm-packs every pack under packs/; dry run unless --yes. Never publishes: prints the npm publish commands.');
    return 0;
  }
  let result;
  try {
    result = releasePacks({ ...opts, log: opts.json ? undefined : (line) => console.error(`[release-packs] ${line}`) });
  } catch (err) {
    if (!(err instanceof ReleaseError) && !/^pack /.test(err.message)) throw err;
    console.error(`error: ${err.message}`);
    return 1;
  }
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  for (const e of result.entries) {
    console.log(`${e.name}@${e.version}  ${e.tarball}  packed ${kb(e.packedSize)}  unpacked ${kb(e.unpackedSize)}  ${e.fileCount} files  tests ${e.tests}`);
    console.log(`  integrity ${e.integrity}`);
    for (const g of e.grammars) console.log(`  grammar ${g.file} sha256 ${g.sha256}`);
  }
  if (result.dryRun) {
    console.log(`\ndry run: nothing written. With --yes the tarballs and ${MANIFEST_FILE} go to ${result.outDir}`);
    return 0;
  }
  console.log(`\nwrote ${result.entries.length} tarball(s) and ${path.join(result.outDir, MANIFEST_FILE)}`);
  console.log('Publishing is K\'s step (logged in to npm as a member of @c4mp). Run, one by one:');
  for (const c of result.commands) console.log(`  ${c}`);
  return 0;
}

module.exports = { integrityOf, readTarball, describeTarball, discoverPacks, selectPacks, checkPack, readReleaseManifest, alreadyReleased, verifyTarball, publishCommand, releasePacks, parseArgs, ReleaseError, MANIFEST_FILE };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
