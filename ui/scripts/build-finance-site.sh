#!/usr/bin/env bash
set -euo pipefail

# Give Next a separate app tree. Only the finance routes, their imports and
# the listed static assets can enter this export.
build=.finance-build
rm -rf "$build"
cp -R finance-site "$build"
cp -R app/assettracker "$build/app/"
cp -R public/company-logos "$build/public/"
cp postcss.config.mjs "$build/"
pnpm exec next build "$build"

# Refuse an unexpected export before the production upload.
for page in app/assettracker/page.tsx app/assettracker/*/page.tsx; do
  route="${page#app/}"
  [[ -s "$build/out/${route%/page.tsx}.html" ]]
done
for path in "$build"/out/*; do
  case "${path##*/}" in
    404.html|_headers|_redirects|_next|assettracker|assettracker.html|assettracker.txt|company-logos) ;;
    *) echo "Unexpected finance export: $path" >&2; exit 1 ;;
  esac
done
