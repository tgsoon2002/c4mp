#!/usr/bin/env bash
# build-grammar.sh: builds grammars/bash.wasm of the Shell pack from the tree-sitter-bash npm package (Phase 19, b1370 S1).
# Same method as packs/c/scripts/build-grammar.sh and Project/scripts/build-grammars.sh (the core's grammars, b799): the
# package is fetched with `npm pack` at an exact version, compiled by `tree-sitter build --wasm` of tree-sitter-cli
# $CLI_VERSION (it compiles the package's committed src/parser.c and src/scanner.c with wasi-sdk, which the CLI downloads
# from GitHub into its cache on first use), the ABI is the package's. No source patch. No package script is run: the CLI
# is installed with --ignore-scripts and its binary comes from the CLI's GitHub release. Run it by hand when the grammar
# version changes; tests never run it (the wasm is committed).
#
# Usage:  packs/shell/scripts/build-grammar.sh [--work <folder>]    (needs node, npm, curl and network to npm + GitHub)
# Writes: packs/shell/grammars/bash.wasm, SOURCE.txt, LICENSE.tree-sitter-bash; prints the sha256 for c4mp-pack.json.
#
# Reproducible: the wasm stores no path of the build folder; two builds in different --work folders give the same bytes.
set -euo pipefail
log() { echo "[build-grammar] $*"; }
die() { echo "[build-grammar] ERROR: $*" >&2; exit 1; }

CLI_VERSION="0.26.13"          # keep equal to Project/scripts/build-grammars.sh
GRAMMAR_SPEC="tree-sitter-bash@0.25.1"
GRAMMAR_NAME="bash"
PKG="${GRAMMAR_SPEC%@*}"

PACK="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$PACK/grammars"
WORK=""
while [ $# -gt 0 ]; do
  case "$1" in
    --work) [ $# -ge 2 ] || die "--work needs a folder"; WORK="$2"; shift 2 ;;
    *) die "unknown argument: $1 (usage: build-grammar.sh [--work <folder>])" ;;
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
cli_runs() { ( "$1" --version ) >/dev/null 2>&1; }

# 1. The CLI: npm install without its install script, then the release asset with curl.
CLI_DIR="$WORK/cli"
mkdir -p "$CLI_DIR"
[ -f "$CLI_DIR/package.json" ] || echo '{"private":true}' > "$CLI_DIR/package.json"
log "installing tree-sitter-cli@$CLI_VERSION into $CLI_DIR"
(cd "$CLI_DIR" && npm install --ignore-scripts --no-audit --no-fund --save-exact "tree-sitter-cli@$CLI_VERSION" >/dev/null 2>&1)
CLI_PKG="$CLI_DIR/node_modules/tree-sitter-cli"
TS="$CLI_PKG/tree-sitter"
if ! cli_runs "$TS"; then
  command -v curl >/dev/null 2>&1 || die "curl is missing: cannot download the tree-sitter binary"
  ASSET="$(cd "$CLI_PKG" && node -e '
    const p = { darwin: "macos", linux: "linux", win32: "windows" }[process.platform];
    const a = { arm64: "arm64", x64: "x64", arm: "arm", ia32: "x86", x86: "x86", ppc64: "powerpc64" }[process.arch];
    console.log(`https://github.com/tree-sitter/tree-sitter/releases/download/v${require("./package.json").version}/tree-sitter-${p}-${a}.gz`);')"
  log "downloading the tree-sitter binary with curl: $ASSET"
  rm -f "$TS"
  curl -fsSL "$ASSET" | gunzip -c > "$TS" || die "download of $ASSET failed"
  chmod +x "$TS"
fi
GOT="$("$TS" --version 2>&1 | head -1)" || die "$TS does not run: $GOT"
case "$GOT" in "tree-sitter $CLI_VERSION"*) ;; *) die "expected tree-sitter $CLI_VERSION, $TS is: $GOT" ;; esac
log "CLI: $GOT"

# 2. The grammar package, unpacked from its npm tarball.
rm -rf "$WORK/src" "$WORK/out"
mkdir -p "$WORK/src/$PKG" "$WORK/out" "$WORK/pkgs"
TGZ="$(cd "$WORK/pkgs" && npm pack --silent "$GRAMMAR_SPEC" | tail -1)" || die "npm pack $GRAMMAR_SPEC failed"
tar xzf "$WORK/pkgs/$TGZ" -C "$WORK/src/$PKG" --strip-components 1 || die "cannot unpack $TGZ"
SRC="$WORK/src/$PKG"
[ -d "$SRC/src" ] || die "$GRAMMAR_SPEC has no src/"
node -e '
  const p = require(process.argv[1] + "/package.json");
  if (`${p.name}@${p.version}` !== process.argv[2]) { console.error(`package.json is ${p.name}@${p.version}`); process.exit(1); }' "$SRC" "$GRAMMAR_SPEC" \
  || die "unpacked package is not $GRAMMAR_SPEC"

# 3. Build. tree-sitter-bash has an external scanner (src/scanner.c, heredocs): it allocates with calloc and destroy frees
#    everything; the repeat-parse and flat-heap tests of the pack prove it (the swift bug b1071).
log "building $GRAMMAR_NAME from $GRAMMAR_SPEC"
(cd "$SRC" && "$TS" build --wasm -o "$WORK/out/$GRAMMAR_NAME.wasm" .) || die "tree-sitter build --wasm failed"
[ -s "$WORK/out/$GRAMMAR_NAME.wasm" ] || die "no output"

WASI="unknown"
for CACHE in "${XDG_CACHE_HOME:-$HOME/.cache}/tree-sitter/wasi-sdk" "$HOME/Library/Caches/tree-sitter/wasi-sdk"; do
  if [ -f "$CACHE/VERSION" ]; then
    WASI="wasi-sdk $(head -1 "$CACHE/VERSION") ($(grep '^llvm-version:' "$CACHE/VERSION" | sed 's/: / /' || true))"
    break
  fi
done
ABI="$(grep -m1 '#define LANGUAGE_VERSION' "$SRC/src/parser.c" | awk '{print $3}')"
FILE="$WORK/out/$GRAMMAR_NAME.wasm"
BYTES="$(wc -c < "$FILE" | tr -d ' ')"
SHIPPED="none"
if [ -f "$SRC/$PKG.wasm" ]; then
  if [ "$(sha "$SRC/$PKG.wasm")" = "$(sha "$FILE")" ]; then SHIPPED="same"
  else SHIPPED="differs:$(sha "$SRC/$PKG.wasm"):$(wc -c < "$SRC/$PKG.wasm" | tr -d ' ')"
  fi
fi

# 4. The licence of the grammar package (top-level LICENSE*/COPYING*/NOTICE* files) and SOURCE.txt, then replace the files.
FOUND=""
for F in "$SRC"/*; do
  [ -f "$F" ] || continue
  case "$(basename "$F" | tr '[:upper:]' '[:lower:]')" in
    licen[cs]e|licen[cs]e.*|licen[cs]e-*|copying|copying.*|notice|notice.*) FOUND="$F" ;;
  esac
done
[ -n "$FOUND" ] || die "$GRAMMAR_SPEC has no licence file at its top level"
{
  echo "# @c4mp/lang-shell grammar: WebAssembly tree-sitter grammar. Written by packs/shell/scripts/build-grammar.sh; do not edit."
  echo "# built-with: tree-sitter-cli $CLI_VERSION (tree-sitter build --wasm), $WASI"
  echo "# built-on: $(uname -s) $(uname -m), $(date -u +%Y-%m-%d)"
  echo "# source: the grammar's npm package at the version below, its committed src/parser.c and src/scanner.c, not regenerated; no source patch"
  echo "# columns: file  package@version  folder  abi  bytes  shipped (the wasm the npm package ships, if any:"
  echo "#          none | same | differs:<sha256>:<bytes>)"
  echo "$GRAMMAR_NAME.wasm  $GRAMMAR_SPEC  .  abi=$ABI  bytes=$BYTES  shipped=$SHIPPED"
  echo "# sha256: $(sha "$FILE")"
  echo "# licence: LICENSE.$PKG ($(node -p "require('$SRC/package.json').license"))"
} > "$WORK/out/SOURCE.txt"
mkdir -p "$OUT"
cp "$FILE" "$OUT/$GRAMMAR_NAME.wasm"
cp "$WORK/out/SOURCE.txt" "$OUT/SOURCE.txt"
cp "$FOUND" "$OUT/LICENSE.$PKG"
chmod 644 "$OUT/$GRAMMAR_NAME.wasm" "$OUT/SOURCE.txt" "$OUT/LICENSE.$PKG"
log "wrote $OUT: $GRAMMAR_NAME.wasm abi=$ABI bytes=$BYTES sha256=$(sha "$FILE") shipped=$SHIPPED"
