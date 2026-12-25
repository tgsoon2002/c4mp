#!/usr/bin/env bash
# make-vsix.sh: build the VS Code extension and write <Release>/<version>/c4mp-vscode-<version>.vsix (a hand-made zip, no vsce).
# Usage: make-vsix.sh   (no options)
# Env:   C4MP_RELEASE_DIR (default <repo>/Release; the <version> folder inside is created when missing).
#        C4MP_VSIX_MAPS=1 also packs the .map files.
# Install by hand: code --install-extension <Release>/<version>/c4mp-vscode-<version>.vsix
# Never overwrites; never publishes anything.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=names.sh
. "$SCRIPT_DIR/names.sh"
log() { echo "[make-vsix] $*"; }
die() { echo "[make-vsix] ERROR: $*" >&2; exit 1; }
EXT="$PROJECT_DIR/editors/vscode"
for TOOL in zip unzip node npm; do
  command -v "$TOOL" >/dev/null 2>&1 || die "$TOOL not found on PATH (need zip, unzip, node, npm)"
done
[ -f "$EXT/package.json" ] || die "no extension at $EXT"
REPO_DIR="$(c4mp_top "$PROJECT_DIR")"
REL="$(c4mp_env RELEASE_DIR)"
REL="${REL:-$REPO_DIR/Release}"
[ -d "$REL" ] || die "release folder $REL does not exist (never created by this script)"
VERSION="$(node -p "require('$PROJECT_DIR/package.json').version")"
EXTVER="$(node -p "require('$EXT/package.json').version")"
# The Marketplace takes a version once, so a fix of the extension alone raises only its last number.
[ "${EXTVER%.*}" = "${VERSION%.*}" ] || die "extension version $EXTVER does not go with c4mp $VERSION"
OUT="$REL/$VERSION"
NAME="$(c4mp_vsix_name "$EXTVER")"
[ ! -e "$OUT/$NAME" ] || die "$OUT/$NAME already exists (not overwritten)"

log "building the extension"
(cd "$EXT" && npm run build >/dev/null) || die "extension build failed (nothing written)"
MAIN="$(node -p "require('$EXT/package.json').main")"
[ -f "$EXT/$MAIN" ] || die "built main file $MAIN is missing"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/${C4MP_NAME}-vsix.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
S="$TMP/stage"
mkdir -p "$S/extension"
cp "$EXT/package.json" "$EXT/README.md" "$EXT/LICENSE" "$S/extension/" || die "copying package files failed"
if [ -f "$EXT/CHANGELOG.md" ]; then cp "$EXT/CHANGELOG.md" "$S/extension/changelog.md"; fi
# out/ holds js (and .map files, packed only with C4MP_VSIX_MAPS=1).
(cd "$EXT" && find out -type f | while IFS= read -r F; do
  case "$F" in *.map) [ "${C4MP_VSIX_MAPS:-}" = "1" ] || continue ;; esac
  mkdir -p "$S/extension/$(dirname "$F")"
  cp "$F" "$S/extension/$F"
done)
if [ -d "$EXT/media" ]; then cp -R "$EXT/media" "$S/extension/media"; fi
cp "$SCRIPT_DIR/vsix/content-types.xml" "$S/[Content_Types].xml"
node "$SCRIPT_DIR/vsix/render-manifest.js" "$SCRIPT_DIR/vsix/extension.vsixmanifest" "$EXT/package.json" > "$S/extension.vsixmanifest" || die "manifest failed"

# [Content_Types].xml first (-nw: its brackets are not a wildcard), then the rest.
(cd "$S" && zip -X -q -nw "$TMP/$NAME" '[Content_Types].xml' && zip -X -D -q -r "$TMP/$NAME" extension.vsixmanifest extension) || die "zip failed"
unzip -tq "$TMP/$NAME" >/dev/null || die "vsix failed zip test"
[ -d "$OUT" ] || mkdir "$OUT" || die "cannot create $OUT"
[ ! -e "$OUT/$NAME" ] || die "$OUT/$NAME already exists (not overwritten)"
mv "$TMP/$NAME" "$OUT/$NAME"
log "vsix: $OUT/$NAME"
