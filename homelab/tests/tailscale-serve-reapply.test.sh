#!/usr/bin/env bash

set -euo pipefail

homelab_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
script="${homelab_root}/hosts/mac-mini/tailscale-serve/scripts/re-apply.sh"
fixture_root="$(mktemp -d)"
trace_file="${fixture_root}/serve.trace"
mock_tailscale="${fixture_root}/tailscale"
trap 'rm -rf -- "${fixture_root}"' EXIT

bash -n "${script}"
shellcheck "$0" "${script}"

cat >"${mock_tailscale}" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

case "$*" in
  status)
    exit 0
    ;;
  "serve status --json")
    printf '%s\n' "${TAILSCALE_STATUS_JSON}"
    ;;
  "serve --bg "*)
    printf '%s\n' "$*" >>"${TAILSCALE_SERVE_TRACE}"
    ;;
  *)
    printf 'Unexpected tailscale arguments: %s\n' "$*" >&2
    exit 1
    ;;
esac
EOF
chmod +x "${mock_tailscale}"

run_reapply() {
  local status_json="$1"
  TAILSCALE_COMMAND="${mock_tailscale}" \
  TAILSCALE_STATUS_JSON="${status_json}" \
  TAILSCALE_SERVE_TRACE="${trace_file}" \
    "${script}" >/dev/null
}

healthy_status='{
  "TCP": {"443": {"HTTPS": true}},
  "Web": {
    "mac-mini.example.ts.net:443": {
      "Handlers": {"/": {"Proxy": "http://127.0.0.1:3001"}}
    }
  }
}'
run_reapply "${healthy_status}"
[[ ! -e "${trace_file}" ]]

wrong_target_status='{
  "TCP": {"443": {"HTTPS": true}},
  "Web": {
    "mac-mini.example.ts.net:443": {
      "Handlers": {"/": {"Proxy": "http://127.0.0.1:9999"}}
    }
  }
}'
run_reapply "${wrong_target_status}"
[[ "$(<"${trace_file}")" == "serve --bg 3001" ]]

: >"${trace_file}"
wrong_listener_status='{
  "TCP": {"443": {"HTTPS": true}, "8445": {"HTTPS": true}},
  "Web": {
    "mac-mini.example.ts.net:8445": {
      "Handlers": {"/": {"Proxy": "http://127.0.0.1:3001"}}
    }
  }
}'
run_reapply "${wrong_listener_status}"
[[ "$(<"${trace_file}")" == "serve --bg 3001" ]]

: >"${trace_file}"
SB_PORT=3002 run_reapply '{
  "TCP": {"443": {"HTTPS": true}},
  "Web": {
    "mac-mini.example.ts.net:443": {
      "Handlers": {"/": {"Proxy": "http://127.0.0.1:3002"}}
    }
  }
}'
[[ ! -s "${trace_file}" ]]
