#!/usr/bin/env bash
set -euo pipefail
mirror="$1"
head="$2"
image="$3"
job="finance-$(cat /proc/sys/kernel/random/uuid)"
trap 'docker rm -f "$job" >/dev/null 2>&1 || true' EXIT
git -C "$mirror" archive "$head" |
  timeout --kill-after=10s 20m docker run --rm -i --name "$job" \
    --network none --cap-drop ALL --security-opt=no-new-privileges \
    --security-opt apparmor=cri-containerd.apparmor.d \
    --read-only --tmpfs /tmp:rw,exec,nosuid,nodev,size=10g,uid=1000,gid=1000,mode=0700 \
    --user 1000:1000 --memory 24g --cpus 24 --pids-limit 2048 --log-driver none \
    --pull never "$image"
