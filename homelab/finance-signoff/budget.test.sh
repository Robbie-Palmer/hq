#!/usr/bin/env bash
set -euo pipefail
source scripts/run-finance-signoff.sh

[[ "$(remaining_memory_mb 17179869184 12884901888)" == 4096 ]]
[[ "$(remaining_memory_mb 4096 4096)" == 0 ]]
[[ "$(remaining_memory_mb 4096 8192)" == 0 ]]
[[ -z "$(remaining_memory_mb max 1024)" ]]

# Stub only the task dispatcher and inspect every nested invocation.
mise() {
  echo "invoked $*"
}
export -f mise
output="$(FINANCE_SIGNOFF_JOBS=2 TEST_DATABASE_URL=fixture bash scripts/run-finance-signoff.sh full)"
[[ "$(grep -c '^invoked run --jobs 2 ' <<< "$output")" == 3 ]]
grep -qx 'invoked run --jobs 2 //packages/personal-finance-data:check' <<< "$output"
grep -qx 'invoked run --jobs 2 //workers/personal-finance-api:test:integration' <<< "$output"
