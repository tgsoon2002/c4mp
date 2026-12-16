#!/usr/bin/env bash
# build-grammars.sh: builds the WebAssembly file of every tree-sitter grammar C4MP reads into Project/grammars/
# (b799 W1a, Phase 39 D1: grammars move to web-tree-sitter). Never runs during tests; the files are committed.
#
# Usage:  scripts/build-grammars.sh [--work <folder>] [--licenses-only]   (run from anywhere; needs node, npm and network
#         to npm + GitHub)
#   --work           scratch folder for the CLI and the grammar copies (default: a new mktemp -d folder)
#   --licenses-only  only step 5 (fetches the packages, no CLI, no build; the .wasm, SHA256SUMS, SOURCE.txt stay)
#   env TREE_SITTER=<path to a tree-sitter binary>  use that CLI instead of installing tree-sitter-cli from npm
#
# How: each grammar is built from its npm package at the exact version of the GRAMMARS table below (b800: the
# packages are no longer installed in Project/; `npm pack` fetches each tarball into the work folder) by
# `tree-sitter build --wasm` of tree-sitter-cli $CLI_VERSION. That CLI compiles the grammar's committed src/parser.c
# (it does not regenerate it, so the ABI stays the package's) with wasi-sdk, which it downloads itself from GitHub
# into its cache on the first run: no Docker, no emscripten. A grammar bump = change its version here, rerun.
#
# Writes (replacing the old ones): grammars/<name>.wasm, grammars/SHA256SUMS (scripts/sha256sums.sh format) and
# grammars/SOURCE.txt (package version, CLI and wasi-sdk version, ABI, size, source patches, and how the wasm the npm
# package ships, if any, compares). test/web-grammars.test.ts checks the folder against both files and parses with
# every file several times.
# Then (b1073) the licences: grammars/licenses/<package>@<version>/ (each package's top-level LICENSE*/COPYING*/
# NOTICE* files and a package.json of name, version, license; the grammars are no npm dependency, so no node_modules
# holds them) and Project/THIRD-PARTY-NOTICES.txt (the npm package's notices: scripts/third-party-notices.js --npm).
# build-portable.sh reads the same folder for the zip's notices (and through them the binaries').
#
# Reproducible (b1071, Darwin arm64): the wasm stores no path of the build folder; two builds in different --work
# folders gave the same bytes for all 9 files, and an unpatched swift build equals b799's swift.wasm.
set -euo pipefail
log() { echo "[build-grammars] $*"; }
die() { echo "[build-grammars] ERROR: $*" >&2; exit 1; }

CLI_VERSION="0.26.13"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/grammars"

# name | npm package@exact version | grammar folder in the package | wasm the package ships (empty: none)
# (test/web-grammars.test.ts checks SOURCE.txt against these versions.)
GRAMMARS=(
  "typescript|tree-sitter-typescript@0.21.2|typescript|"
  "tsx|tree-sitter-typescript@0.21.2|tsx|"
  "python|tree-sitter-python@0.21.0|.|"
  "rust|tree-sitter-rust@0.23.1|.|tree-sitter-rust.wasm"
  "csharp|tree-sitter-c-sharp@0.23.1|.|tree-sitter-c_sharp.wasm"
  "php|tree-sitter-php@0.23.12|php|tree-sitter-php.wasm"
  "php_only|tree-sitter-php@0.23.12|php_only|tree-sitter-php_only.wasm"
  "cpp|tree-sitter-cpp@0.23.4|.|tree-sitter-cpp.wasm"
  "swift|tree-sitter-swift@0.7.1|.|"
)

WORK=""
LICENSES_ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --work) [ $# -ge 2 ] || die "--work needs a folder"; WORK="$2"; shift 2 ;;
    --licenses-only) LICENSES_ONLY=yes; shift ;;
    *) die "unknown argument: $1 (usage: build-grammars.sh [--work <folder>] [--licenses-only])" ;;
  esac
done
[ -n "$WORK" ] || WORK="$(mktemp -d)"
mkdir -p "$WORK"
WORK="$(cd "$WORK" && pwd)"
if command -v shasum >/dev/null 2>&1; then HASH=(shasum -a 256)
elif command -v sha256sum >/dev/null 2>&1; then HASH=(sha256sum)
else die "neither shasum nor sha256sum found on PATH"
fi
sha() { "${HASH[@]}" "$1" | cut -d' ' -f1; }
bytes() { wc -c < "$1" | tr -d ' '; }
# Does the binary start? (A subshell, so bash's "Killed: 9" for a broken binary goes to /dev/null too.)
cli_runs() { ( "$1" --version ) >/dev/null 2>&1; }
pkgname() { echo "${1%@*}"; }

# fetch_pkg <package@version>: unpack the npm tarball into $WORK/src/<package> once (npm pack into $WORK/pkgs).
fetch_pkg() {
  local SPEC="$1" PKG TGZ
  PKG="$(pkgname "$SPEC")"
  [ ! -d "$WORK/src/$PKG" ] || return 0
  log "fetching $SPEC (npm pack)"
  mkdir -p "$WORK/pkgs"
  TGZ="$(cd "$WORK/pkgs" && npm pack --silent "$SPEC" | tail -1)" || die "npm pack $SPEC failed"
  mkdir -p "$WORK/src/$PKG"
  tar xzf "$WORK/pkgs/$TGZ" -C "$WORK/src/$PKG" --strip-components 1 || die "cannot unpack $TGZ"
}

# 5. Licences (b1073): grammars/licenses/<package>@<version>/ from the unpacked packages, then the npm notices.
write_licenses() {
  local LIC="$OUT/licenses" ENTRY NAME SPEC DIR SHIPPED PKGDIR DEST F FOUND
  rm -rf "$LIC"
  mkdir -p "$LIC"
  for ENTRY in "${GRAMMARS[@]}"; do
    IFS='|' read -r NAME SPEC DIR SHIPPED <<< "$ENTRY"
    DEST="$LIC/$SPEC"
    [ ! -d "$DEST" ] || continue
    fetch_pkg "$SPEC"
    PKGDIR="$WORK/src/$(pkgname "$SPEC")"
    mkdir "$DEST"
    FOUND=""
    for F in "$PKGDIR"/*; do
      [ -f "$F" ] || continue
      case "$(basename "$F" | tr '[:upper:]' '[:lower:]')" in
        licen[cs]e|licen[cs]e.*|licen[cs]e-*|copying|copying.*|notice|notice.*|thirdpartynotice*)
          cp "$F" "$DEST/" && chmod 644 "$DEST/$(basename "$F")" && FOUND="$FOUND $(basename "$F")" ;;
      esac
    done
    (cd "$PKGDIR" && node -e '
      const p = require("./package.json");
      const want = process.argv[1];
      if (`${p.name}@${p.version}` !== want) { console.error(`package.json is ${p.name}@${p.version}, want ${want}`); process.exit(1); }
      const license = typeof p.license === "string" ? p.license : (p.license && p.license.type) || "";
      if (!license) { console.error(`${want} has no license field`); process.exit(1); }
      process.stdout.write(JSON.stringify({ name: p.name, version: p.version, license }, null, 2) + "\n");' "$SPEC") \
      > "$DEST/package.json" || die "no package.json licence of $SPEC"
    [ -n "$FOUND" ] || die "$SPEC has no licence file at its top level"
    log "licences of $SPEC:$FOUND ($(node -p "require('$DEST/package.json').license"))"
  done
  [ -d "$ROOT/node_modules/web-tree-sitter" ] || die "web-tree-sitter is not installed in $ROOT/node_modules (run npm ci) for THIRD-PARTY-NOTICES.txt"
  node "$ROOT/scripts/third-party-notices.js" --npm "$ROOT" > "$ROOT/THIRD-PARTY-NOTICES.txt.tmp" \
    || { rm -f "$ROOT/THIRD-PARTY-NOTICES.txt.tmp"; die "third-party-notices.js --npm failed"; }
  mv "$ROOT/THIRD-PARTY-NOTICES.txt.tmp" "$ROOT/THIRD-PARTY-NOTICES.txt"
  log "wrote $LIC and $ROOT/THIRD-PARTY-NOTICES.txt"
}

if [ -n "$LICENSES_ONLY" ]; then
  rm -rf "$WORK/src"
  write_licenses
  log "licences only; scratch kept in $WORK"
  exit 0
fi

# 1. The CLI: $TREE_SITTER, or tree-sitter-cli@$CLI_VERSION from npm into $WORK/cli. Its binary comes from the npm
#    package's install script (a GitHub release download); run it by hand when npm skipped or cut it short.
TS="${TREE_SITTER:-}"
if [ -z "$TS" ]; then
  CLI_DIR="$WORK/cli"
  mkdir -p "$CLI_DIR"
  [ -f "$CLI_DIR/package.json" ] || echo '{"private":true}' > "$CLI_DIR/package.json"
  log "installing tree-sitter-cli@$CLI_VERSION into $CLI_DIR"
  (cd "$CLI_DIR" && npm install --no-audit --no-fund --save-exact "tree-sitter-cli@$CLI_VERSION" >/dev/null)
  PKG="$CLI_DIR/node_modules/tree-sitter-cli"
  TS="$PKG/tree-sitter"
  if ! cli_runs "$TS"; then
    log "downloading the tree-sitter binary (npm install script)"
    rm -f "$TS"
    (cd "$PKG" && node install.js) || true
    chmod +x "$TS" 2>/dev/null || true
  fi
  # install.js can stop before the gunzip stream is flushed (seen behind an HTTPS proxy: a binary ~45 KB short,
  # which macOS kills on start). Then fetch the same release asset with curl.
  if ! cli_runs "$TS"; then
    command -v curl >/dev/null 2>&1 || die "$TS does not run and curl is missing to download it again"
    ASSET="$(cd "$PKG" && node -e '
      const p = { darwin: "macos", linux: "linux", win32: "windows" }[process.platform];
      const a = { arm64: "arm64", x64: "x64", arm: "arm", ia32: "x86", x86: "x86", ppc64: "powerpc64" }[process.arch];
      console.log(`https://github.com/tree-sitter/tree-sitter/releases/download/v${require("./package.json").version}/tree-sitter-${p}-${a}.gz`);')"
    log "downloading the tree-sitter binary again with curl: $ASSET"
    rm -f "$TS"
    curl -fsSL "$ASSET" | gunzip -c > "$TS" || die "download of $ASSET failed"
    chmod +x "$TS"
  fi
fi
GOT="$("$TS" --version 2>&1 | head -1)" || die "$TS does not run: $GOT"
case "$GOT" in
  "tree-sitter $CLI_VERSION"*) ;;
  *) die "expected tree-sitter $CLI_VERSION, $TS is: $GOT" ;;
esac
log "CLI: $GOT"

# 2. Build every grammar into $WORK/out from its npm package, unpacked into $WORK/src/<package> (npm pack).
# Source patches, applied to the copy (never to node_modules) and listed in SOURCE.txt (b1071):
#   swift: tree-sitter-swift 0.7.1 src/scanner.c creates its scanner state with calloc(0, sizeof(struct ScannerState))
#   and then writes it. Native malloc hands back a usable minimum block; the wasm heap does not, so every parse after
#   the first in a process reports errors, is ~12x slower and can take GBs (LP-0, Document/Roadmap/Phase39/
#   LP0_WASM_BENCH.md risk 1). Patched to calloc(1, ...). Skipped (and not listed) once upstream no longer has it.
PATCHES=()
patch_grammar() {
  local name="$1" dir="$2"
  case "$name" in
    swift)
      local bad='calloc(0, sizeof(struct ScannerState))'
      if grep -qF "$bad" "$dir/src/scanner.c"; then
        sed -i.orig 's/calloc(0, sizeof(struct ScannerState))/calloc(1, sizeof(struct ScannerState))/' "$dir/src/scanner.c"
        rm -f "$dir/src/scanner.c.orig"
        grep -qF "$bad" "$dir/src/scanner.c" && die "could not patch $dir/src/scanner.c"
        log "patched $name: src/scanner.c calloc(0, ...) -> calloc(1, ...)"
        PATCHES+=("swift.wasm: src/scanner.c tree_sitter_swift_external_scanner_create: calloc(0, sizeof(struct ScannerState)) -> calloc(1, ...) (b1071)")
      fi
      ;;
  esac
}
rm -rf "$WORK/src" "$WORK/out"
mkdir -p "$WORK/src" "$WORK/out"
mkdir -p "$WORK/pkgs"
for ENTRY in "${GRAMMARS[@]}"; do
  IFS='|' read -r NAME SPEC DIR SHIPPED <<< "$ENTRY"
  PKG="$(pkgname "$SPEC")"
  fetch_pkg "$SPEC"
  [ -d "$WORK/src/$PKG/$DIR/src" ] || die "$SPEC has no $DIR/src"
  patch_grammar "$NAME" "$WORK/src/$PKG/$DIR"
  log "building $NAME from $SPEC ($DIR)"
  (cd "$WORK/src/$PKG/$DIR" && "$TS" build --wasm -o "$WORK/out/$NAME.wasm" .) \
    || die "tree-sitter build --wasm failed for $NAME"
  [ -s "$WORK/out/$NAME.wasm" ] || die "no output for $NAME"
done

# 3. wasi-sdk version from the CLI's cache (informational).
WASI="unknown"
for CACHE in "${XDG_CACHE_HOME:-$HOME/.cache}/tree-sitter/wasi-sdk" "$HOME/Library/Caches/tree-sitter/wasi-sdk"; do
  if [ -f "$CACHE/VERSION" ]; then
    WASI="wasi-sdk $(head -1 "$CACHE/VERSION") ($(grep '^llvm-version:' "$CACHE/VERSION" | sed 's/: / /' || true))"
    break
  fi
done

# 4. SOURCE.txt, then replace the folder's files.
SOURCE="$WORK/out/SOURCE.txt"
{
  echo "# Project/grammars: WebAssembly tree-sitter grammars (b799). Written by scripts/build-grammars.sh; do not edit."
  echo "# built-with: tree-sitter-cli $CLI_VERSION (tree-sitter build --wasm), $WASI"
  echo "# built-on: $(uname -s) $(uname -m), $(date -u +%Y-%m-%d)"
  echo "# source: the grammar's npm package at the version below (scripts/build-grammars.sh), its committed src/parser.c, not regenerated"
  for P in ${PATCHES[@]+"${PATCHES[@]}"}; do echo "# patched: $P"; done
  echo "# columns: file  package@version  folder  abi  bytes  shipped (the wasm the npm package ships, if any:"
  echo "#          none | same | differs:<sha256>:<bytes>)"
  for ENTRY in "${GRAMMARS[@]}"; do
    IFS='|' read -r NAME SPEC DIR SHIPPED <<< "$ENTRY"
    PKGDIR="$WORK/src/$(pkgname "$SPEC")"
    FILE="$WORK/out/$NAME.wasm"
    ABI="$(grep -m1 '#define LANGUAGE_VERSION' "$PKGDIR/$DIR/src/parser.c" | awk '{print $3}')"
    STATE="none"
    if [ -n "$SHIPPED" ]; then
      [ -f "$PKGDIR/$SHIPPED" ] || die "$SPEC should ship $SHIPPED but it is missing"
      if [ "$(sha "$PKGDIR/$SHIPPED")" = "$(sha "$FILE")" ]; then STATE="same"
      else STATE="differs:$(sha "$PKGDIR/$SHIPPED"):$(bytes "$PKGDIR/$SHIPPED")"
      fi
    fi
    echo "$NAME.wasm  $SPEC  $DIR  abi=$ABI  bytes=$(bytes "$FILE")  shipped=$STATE"
  done
} > "$SOURCE"

mkdir -p "$OUT"
rm -f "$OUT"/*.wasm "$OUT/SHA256SUMS" "$OUT/SOURCE.txt"
cp "$WORK/out"/*.wasm "$SOURCE" "$OUT/"
chmod 644 "$OUT"/*.wasm "$OUT/SOURCE.txt"
"$ROOT/scripts/sha256sums.sh" "$OUT"
write_licenses
log "wrote $OUT ($(ls "$OUT"/*.wasm | wc -l | tr -d ' ') grammars); scratch kept in $WORK"
