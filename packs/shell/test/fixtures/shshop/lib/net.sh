# net.sh: calls cart_total, which only bin/shop.sh defines.
RATE_URL=https://example.test/rate

fetch_rate() {
  local total
  total=$(cart_total "$1")
  curl -fsS "$RATE_URL?amount=$total" | jq -r .rate
}
