LOG_PREFIX=shop
declare -a LOG_LEVELS=(info warn)

log::info() {
  printf '%s: %s\n' "$LOG_PREFIX" "$*"
}

log::warn() (
  log::info "warning $*" >&2
)
