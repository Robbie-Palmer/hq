#!/usr/bin/env sh
set -eu

export COVERAGE_FILE=/tmp/virgin-tv-coverage

python -m coverage run \
  --branch \
  --source=schedule,settings,token_store \
  -m pytest -p no:cacheprovider tests
python -m coverage report --show-missing --fail-under=80
