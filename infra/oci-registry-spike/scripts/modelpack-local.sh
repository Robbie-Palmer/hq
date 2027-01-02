#!/usr/bin/env bash
set -euo pipefail
source versions.env
export PATH="$PWD/.cache/bin:$PATH"
work=$(mktemp -d)
container=""
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
  rm -rf "$work"
}
trap cleanup EXIT
source scripts/start-local-zot.sh
mkdir "$work/test"
bash scripts/modelpack.sh "$work/test" "$endpoint" "$work/server.crt"
curl --disable --proto "=https" --proto-redir "=https" -fsSL \
  https://raw.githubusercontent.com/modelpack/model-spec/v0.0.7/schema/config-schema.json -o "$work/schema.json"
echo "c755da7f78371519c09df7d92e74c7997184f5c73472be20d9dfb840d0ebbe0a  $work/schema.json" | sha256sum -c -
uvx --from check-jsonschema==0.35.0 check-jsonschema --schemafile "$work/schema.json" "$work/test/"*.config.json
