#!/usr/bin/env bash
set -euo pipefail

build=personal-finance-app
pnpm exec next build "$build"

# Refuse an unexpected export before the production upload.
for page in personal-finance-app/app/assettracker/page.tsx personal-finance-app/app/assettracker/*/page.tsx; do
  route="${page#personal-finance-app/app/}"
  [[ -s "$build/out/${route%/page.tsx}.html" ]]
done
for path in "$build"/out/*; do
  case "${path##*/}" in
    404.html|_headers|_redirects|_next|assettracker|assettracker.html|assettracker.txt|company-logos) ;;
    *) echo "Unexpected finance export: $path" >&2; exit 1 ;;
  esac
done
