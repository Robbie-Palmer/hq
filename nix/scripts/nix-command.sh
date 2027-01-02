#!/usr/bin/env bash
set -euo pipefail

if command -v nix >/dev/null 2>&1; then
  exec nix --extra-experimental-features "nix-command flakes" "$@"
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "nix is not installed and the Docker fallback is unavailable" >&2
  exit 1
fi

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
nix_dir=$(cd -- "${script_dir}/.." && pwd)
nix_image="nixos/nix@sha256:c7cc6c8cb5d81bed19997247629604708fda95c99c43ac362daa05b6a68e8a24"
# The CI Docker daemon may run outside the checkout's filesystem. Stream
# tracked inputs for checks and no-link builds without including local credentials.
if [[ ${1:-} == flake && ${2:-} == check ]] ||
  [[ ${1:-} == build && ${2:-} == --no-link ]]; then
  cd "${nix_dir}/.."
  git ls-files -z -- nix shell/apps/remote-development-backup |
    while IFS= read -r -d '' file; do
      if [[ -f "$file" || -L "$file" ]]; then
        printf '%s\0' "$file"
      fi
    done |
    COPYFILE_DISABLE=1 tar --no-recursion --null -T - -cf - |
    docker run --rm -i \
      -e "NIX_CONFIG=experimental-features = nix-command flakes" \
      -v personal-site-nix-store:/nix \
      -w /workspace \
      "${nix_image}" \
      bash -ec 'tar -xf - && mv shell/apps/remote-development-backup nix/backup-app && cd nix && exec nix "$@"' bash "$@"
  exit 0
fi

docker run --rm \
  -e "NIX_CONFIG=experimental-features = nix-command flakes" \
  -v personal-site-nix-store:/nix \
  -v "${nix_dir}:/workspace" \
  --mount "type=bind,src=${nix_dir}/../shell/apps/remote-development-backup,dst=/workspace/backup-app,readonly" \
  -w /workspace \
  "${nix_image}" \
  nix "$@"
