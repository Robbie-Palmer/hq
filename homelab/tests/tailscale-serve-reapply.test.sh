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

if [[ "$*" == "status" ]]; then
  exit 0
fi

if [[ "$*" == "serve status --json" ]]; then
  printf '%s\n' "${TAILSCALE_STATUS_JSON}"
  exit 0
fi

if [[ "$1" == "serve" ]]; then
  printf '%s\n' "$*" >>"${TAILSCALE_SERVE_TRACE}"
  if [[ -n "${TAILSCALE_FAIL_ARGUMENTS:-}" && "$*" == "${TAILSCALE_FAIL_ARGUMENTS}" ]]; then
    exit 1
  fi
  exit 0
fi

printf 'Unexpected tailscale arguments: %s\n' "$*" >&2
exit 1
EOF
chmod +x "${mock_tailscale}"

run_reapply() {
  local status_json="$1"
  TAILSCALE_COMMAND="${mock_tailscale}" \
  TAILSCALE_STATUS_JSON="${status_json}" \
  TAILSCALE_SERVE_TRACE="${trace_file}" \
    "${script}" >/dev/null
}

run_reapply_expect_failure() {
  local status_json="$1"
  if TAILSCALE_COMMAND="${mock_tailscale}" \
    TAILSCALE_STATUS_JSON="${status_json}" \
    TAILSCALE_SERVE_TRACE="${trace_file}" \
    TAILSCALE_FAIL_ARGUMENTS="serve --yes --bg --https=443 3001" \
      "${script}" >/dev/null; then
    echo "Expected re-apply to report a failed listener" >&2
    return 1
  fi
}

healthy_status='{
  "TCP": {"443": {"HTTPS": true}, "8445": {"HTTPS": true}},
  "Web": {
    "mac-mini.example.ts.net:443": {
      "Handlers": {"/": {"Proxy": "http://127.0.0.1:3001"}}
    },
    "mac-mini.example.ts.net:8445": {
      "Handlers": {"/": {"Proxy": "http://127.0.0.1:30775"}}
    }
  }
}'
run_reapply "${healthy_status}"
[[ ! -e "${trace_file}" ]]

wrong_target_status='{
  "TCP": {"443": {"HTTPS": true}, "8445": {"HTTPS": true}},
  "Web": {
    "mac-mini.example.ts.net:443": {
      "Handlers": {"/": {"Proxy": "http://127.0.0.1:9999"}}
    },
    "mac-mini.example.ts.net:8445": {
      "Handlers": {"/": {"Proxy": "http://127.0.0.1:30775"}}
    }
  }
}'
run_reapply "${wrong_target_status}"
[[ "$(<"${trace_file}")" == "serve --yes --bg --https=443 3001" ]]

: >"${trace_file}"
wrong_listener_status='{
  "TCP": {
    "8444": {"HTTPS": true},
    "8445": {"HTTPS": true}
  },
  "Web": {
    "mac-mini.example.ts.net:8444": {
      "Handlers": {"/": {"Proxy": "http://127.0.0.1:3001"}}
    },
    "mac-mini.example.ts.net:8445": {
      "Handlers": {"/": {"Proxy": "http://127.0.0.1:30775"}}
    }
  }
}'
run_reapply "${wrong_listener_status}"
[[ "$(<"${trace_file}")" == "serve --yes --bg --https=443 3001" ]]

: >"${trace_file}"
SB_PORT=3002 \
SB_HTTPS_PORT=9444 \
VIRGIN_TV_PORT=30776 \
VIRGIN_TV_HTTPS_PORT=9445 \
  run_reapply '{
  "TCP": {"9444": {"HTTPS": true}, "9445": {"HTTPS": true}},
  "Web": {
    "mac-mini.example.ts.net:9444": {
      "Handlers": {"/": {"Proxy": "http://127.0.0.1:3002"}}
    },
    "mac-mini.example.ts.net:9445": {
      "Handlers": {"/": {"Proxy": "http://127.0.0.1:30776"}}
    }
  }
}'
[[ ! -s "${trace_file}" ]]

: >"${trace_file}"
run_reapply_expect_failure '{}'
[[ "$(<"${trace_file}")" == $'serve --yes --bg --https=443 3001\nserve --yes --bg --https=8445 30775' ]]
