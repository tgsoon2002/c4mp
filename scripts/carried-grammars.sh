# carried-grammars.sh: the grammars the single-file binary and the release zip carry, in ONE place, and how they are
# staged and checked. Sourced by build-binary.sh and build-portable.sh (bash), never run:
#   . "$SCRIPT_DIR/carried-grammars.sh"      (the caller defines die)
#
# b1156 (K): this is the transition release. The six languages that move to language packs (MOVING_TO_PACKS in
# src/languages/builtin.ts) are carried beside TypeScript; LP-9 (b1066) takes them out again: then the list is
# "typescript tsx". php_only is left out: no code uses it. The staged SHA256SUMS lists only these files and decides the
# built-in languages at run time (src/languages/builtin.ts carriedLanguages); test/binary-selftest-languages.test.ts
# compares this list with what the built-in languages need.
C4MP_GRAMMARS="typescript tsx python rust csharp php cpp swift"

# c4mp_stage_grammars <project dir> <grammars dir>: create <grammars dir> with each carried grammar's wasm, SOURCE.txt
# and a SHA256SUMS of only those files, then check every file against it.
c4mp_stage_grammars() {
  local FROM="$1/grammars" TO="$2" G
  mkdir "$TO" || die "cannot create $TO"
  for G in $C4MP_GRAMMARS; do
    cp "$FROM/$G.wasm" "$TO/$G.wasm" || die "grammar $G.wasm missing in $FROM"
  done
  cp "$FROM/SOURCE.txt" "$TO/SOURCE.txt" || die "SOURCE.txt missing in $FROM"
  grep -E "  (SOURCE\.txt|(${C4MP_GRAMMARS// /|})\.wasm)\$" "$FROM/SHA256SUMS" > "$TO/SHA256SUMS" || die "SHA256SUMS lacks the grammars"
  [ "$(wc -l < "$TO/SHA256SUMS" | tr -d ' ')" = "$(( $(echo "$C4MP_GRAMMARS" | wc -w) + 1 ))" ] || die "SHA256SUMS does not list each of $C4MP_GRAMMARS once"
  (cd "$TO" && node -e '
    const fs = require("fs"), c = require("crypto");
    for (const l of fs.readFileSync("SHA256SUMS", "utf8").trim().split("\n")) {
      const [want, file] = l.split("  ");
      if (c.createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== want) { console.error(file + ": sha256 differs from SHA256SUMS"); process.exit(1); }
    }') || die "grammar check failed"
}

# c4mp_check_grammar_notices <notices file>: every carried grammar has its licence entry (b1073).
c4mp_check_grammar_notices() {
  local G
  for G in $C4MP_GRAMMARS; do
    grep -qE "^Built into: .*grammars/$G\.wasm" "$1" || die "$1 has no licence entry for $G.wasm"
  done
}
