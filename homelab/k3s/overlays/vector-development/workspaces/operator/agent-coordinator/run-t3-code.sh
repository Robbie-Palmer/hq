#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
controller_origin=${T3_ORIGIN:-http://127.0.0.1:3773}
controller_issuer=${T3_CONTROLLER_ISSUER_SCRIPT:-${script_dir}/issue-controller-token}

case ${1:-run} in
  health)
    "${controller_issuer}" bootstrap-health
    curl --fail --max-time 2 --silent --output /dev/null "${controller_origin}/"
    ;;
  run)
    "${controller_issuer}" bootstrap
    exec t3 serve \
      --host=0.0.0.0 \
      --port=3773 \
      --base-dir="${T3CODE_HOME:-/data/home/.t3}" \
      /data/workspaces
    ;;
  *)
    echo "usage: run-t3-code.sh [run|health]" >&2
    exit 64
    ;;
esac
