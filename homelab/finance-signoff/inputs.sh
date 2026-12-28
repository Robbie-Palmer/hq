#!/usr/bin/env bash
set -euo pipefail
git -C "$1" ls-tree -r "$2" |
  awk -F '\t' '$2 ~ /(^|\/)package\.json$/ || $2 ~ /^(pnpm-lock\.yaml$|pnpm-workspace\.yaml$|patches\/)/' |
  sha256sum | cut -d' ' -f1
