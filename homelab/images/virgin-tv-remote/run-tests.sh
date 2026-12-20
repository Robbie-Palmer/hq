#!/usr/bin/env sh
set -eu

export COVERAGE_FILE=/tmp/virgin-tv-coverage

python -m coverage run \
  --branch \
  --source=schedule,token_store \
  -m unittest discover -s tests -p 'test_*.py'
python -m coverage report --show-missing --fail-under=80
