#!/usr/bin/env bash
set -euo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin

# Stream a disposable copy. No host mounts, Actions command files, network,
# credentials or Docker socket reach the updated dependency.
tar --exclude=.git -cf - . | docker run --rm -i --network none \
  --cap-drop ALL --security-opt no-new-privileges --user node --workdir /tmp \
  node:24.21.0-trixie-slim@sha256:173f125896c3b47ddf056734c7ea789d04595a6a08769a8f78e0df642781fb66 \
  bash -eu -c '
    mkdir repo
    cd repo
    tar -xf -
    for project in "$@"; do
      (cd "$project" && node node_modules/vitest/vitest.mjs run)
    done
  ' test "$@" 2>&1 | sed 's/^/test | /'
