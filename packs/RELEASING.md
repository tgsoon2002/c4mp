# Releasing the language packs

`scripts/release-packs.js` (LP-10, b1067) checks, tests, builds and `npm pack`s the packs under `Project/packs/` and writes a
release manifest. It never publishes: publishing is K's step, one `npm publish` per tarball, run by hand (b1045: each publish
to `@c4mp` only with K's go). Run every command in `Project/`.

## 1. Bump the version

A version is released once. Set the new version in BOTH `packs/<id>/package.json` and `packs/<id>/c4mp-pack.json` (the build
and the script refuse a mismatch), and add the CHANGELOG line of the change.

## 2. Dry run

```
node scripts/release-packs.js                         # every pack (each folder under packs/ with a package.json)
node scripts/release-packs.js --only python,rust      # some packs, by folder or package name (@c4mp/lang-python)
```

Per pack, in this order:

1. `package.json` and `c4mp-pack.json` agree on name and version; every grammar file has the manifest's sha256.
2. The version was not released before: not in `<out>/release-manifest.json` and not on the npm registry
   (`npm view <name>@<version>`, a read; `--offline` skips the registry and checks the manifest only).
   Steps 1 and 2 run for every chosen pack first: any problem stops the run before a test or a tarball is made.
3. The pack's tests: `npm test -- packs/<id>/` (`--skip-tests` skips them in a dry run; refused with `--yes`).
4. Build (`scripts/build-pack.js`) and `npm pack --json --ignore-scripts` into a temporary folder.
5. The tarball is read back: sha512 integrity (`sha512-<base64>`, the value npm puts in lockfiles), sha1 shasum, packed
   size (bytes of the `.tgz`), unpacked size (sum of its files), file count. Each must equal npm's own report. It must
   hold `package.json`, `c4mp-pack.json`, `LICENSE`, the main file, every grammar with the manifest's sha256 and a
   `grammars/LICENSE.*` (the grammar's licence notice).

The dry run prints name, version, tarball, sizes, integrity and grammar sha256 per pack, and writes nothing.

## 3. Write the release folder

```
node scripts/release-packs.js --yes                   # into $C4MP_RELEASE_DIR/packs, else <repo>/Release/packs (git-ignored)
node scripts/release-packs.js --yes --out <dir>       # another folder (made when missing)
```

`--yes` copies the tarballs into the folder (a tarball already there is never overwritten: the run stops) and appends one
entry per pack to `release-manifest.json`:

```
{ "schemaVersion": 1, "releases": [ { "name": "@c4mp/lang-go", "version": "0.1.0", "pack": "go",
  "tarball": "c4mp-lang-go-0.1.0.tgz", "integrity": "sha512-...", "shasum": "...", "packedSize": 61481,
  "unpackedSize": 278349, "fileCount": 14, "grammars": [ { "name": "go", "file": "grammars/go.wasm",
  "sha256": "...", "size": 218889 } ], "tests": "passed", "releasedAt": "2026-12-11T20:03:50.665Z" } ] }
```

The manifest is the history the "already released" check reads: keep it with the tarballs. A pack that was packed but
never published (the run went wrong): remove its entry and its tarball by hand, then run again. `--json` prints the result
as JSON instead of text.

## 4. Publish (K)

The script ends with the exact commands, one per tarball, for example:

```
npm publish /path/to/Release/packs/c4mp-lang-go-0.1.0.tgz --access public
```

K runs them, logged in to npm as a member of the `@c4mp` organisation (`npm whoami`). The script reads no token and never
calls `npm publish`. After a publish, `npm view @c4mp/lang-go@0.1.0 dist.integrity` must equal the manifest's `integrity`.
