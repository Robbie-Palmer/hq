#!/usr/bin/env bash
set -euo pipefail

# The shared state can change between PR review and the fresh plan on main.
# Inspect the exact saved plan the next step will apply. Never log its values.
if ! terraform show -json .planfile 2>/dev/null | jq -e -s '
  length == 1 and (.[0] |
    .errored == false and .complete == true and
    (.resource_changes | type == "array" and all(.[];
      .change.actions | IN(["no-op"], ["read"], ["create"], ["update"])
    ))
  )
' >/dev/null 2>/dev/null; then
  echo "Automatic apply blocked. Check that the saved plan is readable, complete and free of deletions or replacements." >&2
  exit 1
fi
