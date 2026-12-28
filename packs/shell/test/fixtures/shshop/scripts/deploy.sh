#!/bin/bash
# deploy.sh: copies the shop to a host.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGETS=(web db)

. "$SCRIPT_DIR/../lib/util.sh"
. "$SCRIPT_DIR/../lib/common"
source lib/log.bash
source /etc/os-release
source "$PLUGIN/x.sh"
source "$SCRIPT_DIR/../lib/missing.sh"

upload() {
  local cmd=rsync
  command -v "$cmd" >/dev/null || die "no $cmd"
  sudo "$cmd" -a . "host:/srv/shop"
  "$cmd" --version
  cat <<EOF
uploaded ${TARGETS[*]}
EOF
}

for t in "${TARGETS[@]}"; do
  case $t in
    web) upload ;;
    db) log::warn "db is manual" ;;
  esac
done
