#!/usr/bin/env bash
# shop.sh: the command line of a small shop.
. "$(dirname "$0")/../lib/util.sh"
. "$(dirname "$0")/../lib/net.sh"

readonly VERSION=1.2
export SHOP_HOME="${SHOP_HOME:-$HOME/.shop}"

cart_total() {
  local total=0
  for price in "$@"; do
    total=$((total + price))
  done
  echo "$total"
}

checkout() {
  local total
  total=$(cart_total "$@")
  log::info "total $total"
  if ! fetch_rate "$total"; then
    die "no rate"
  fi
}

function main {
  case "${1:-}" in
    checkout) shift; checkout "$@" ;;
    version) echo "$VERSION" ;;
    *) die "unknown command" ;;
  esac
}

main "$@"
