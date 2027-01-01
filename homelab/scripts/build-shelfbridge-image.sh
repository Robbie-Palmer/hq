#!/usr/bin/env bash
set -euo pipefail

profile="${COLIMA_K3S_PROFILE:-homelab-k3s}"
readonly image="homelab/shelfbridge-english:v0.1.0-4"

for command in colima docker git; do
  command -v "$command" >/dev/null 2>&1 || { echo "$command is required" >&2; exit 1; }
done

repository_root="$(git rev-parse --show-toplevel)"
colima status --profile "$profile" >/dev/null
docker --context "colima-$profile" build \
  --platform linux/arm64 \
  --pull=false \
  --tag "$image" \
  "$repository_root/containers/images/shelfbridge"

docker --context "colima-$profile" image inspect "$image" >/dev/null
echo "$image"
