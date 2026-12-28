# util.sh: helpers, sourced only (no shebang).
source "${BASH_SOURCE%/*}/log.bash"
# $0 is the caller here, so this folder is not known.
source "$(dirname "$0")/log.bash"

if ! type die >/dev/null 2>&1; then
  die() {
    log::warn "$*"
    exit 1
  }
fi

trim() {
  local value=$1
  strip_spaces() { value=${value// /}; }
  strip_spaces
  echo "$value"
}
