#!/usr/bin/env bash
# Rebuild only when the workspace dependency inputs change on trusted main.
set -euo pipefail
cd "$(dirname "$0")"
mirror="$1"
base="$2"
tools="$3"
job="finance-deps-$(cat /proc/sys/kernel/random/uuid)"
trap 'docker rm -f "$job" >/dev/null 2>&1 || true' EXIT
git -C "$mirror" archive "$base" -- package.json ':(glob)**/package.json' pnpm-lock.yaml pnpm-workspace.yaml patches |
  docker run -i --name "$job" --security-opt apparmor=cri-containerd.apparmor.d \
    --pull never "$tools" bash -ec 'tar -xf - && pnpm install --frozen-lockfile --ignore-scripts && mv /tmp/home /work/.seed-home' >&2
docker cp isolated.sh "$job:/isolated.sh"
docker commit --change 'CMD ["bash", "/isolated.sh"]' "$job"
