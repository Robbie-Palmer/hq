#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
stack=${1:?missing stack}
legacy="$root/../../../homelab/hosts/mac-mini/$stack"
for item in .env data; do
  old="$legacy/$item"
  if [[ -e "$old" || -L "$old" ]] && [[ ! "$old" -ef "$root/$stack/$item" ]]; then
    echo "Refusing to start $stack while $old exists separately. See shell/apps/mac-mini/README.md." >&2
    exit 1
  fi
done
