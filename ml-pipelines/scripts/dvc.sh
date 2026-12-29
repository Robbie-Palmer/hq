#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

unset UV_PYTHON
uv_executable=$(mise --cd "$script_dir/.." which uv)
exec "$uv_executable" run --project "$script_dir/../dvc-tool" --frozen -- dvc "$@"
