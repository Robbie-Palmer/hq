#!/usr/bin/env sh
set -eu

export COVERAGE_FILE=/tmp/virgin-tv-coverage

python -m coverage run \
  --branch \
  --source=schedule,settings,token_store \
  -m pytest -p no:cacheprovider tests
python -m coverage report --show-missing --fail-under=80

# The container runs read-only. Only the repository task exports a CI report.
if [ "${1:-}" = "--xml" ]; then
  cd ../../..
  python -m coverage xml -o python/apps/virgin-tv-remote/coverage.xml
fi
