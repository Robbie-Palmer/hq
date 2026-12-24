#!/usr/bin/env bash
set -euo pipefail
source scripts/run-finance-signoff.sh

[[ "$(remaining_memory_mb 17179869184 12884901888)" == 4096 ]]
[[ "$(remaining_memory_mb 4096 4096)" == 0 ]]
[[ "$(remaining_memory_mb 4096 8192)" == 0 ]]
[[ -z "$(remaining_memory_mb max 1024)" ]]

# The two destructive integration suites must share an ordering edge, even
# though the rest of the sign-off no longer waits for either one.
mise tasks info //:finance:signoff:shared-db --json | node -e '
  const assert = require("node:assert/strict")
  const task = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  assert.deepEqual(task.depends, ["//packages/personal-finance-data:check"])
  assert.deepEqual(task.depends_post, ["//workers/personal-finance-api:test:integration"])
'

# Inspect the actual dispatcher arguments without running any finance tests.
stubs="$(mktemp -d)"
trap 'rm -rf "$stubs"' EXIT
cat > "$stubs/mise" <<'STUB'
#!/usr/bin/env bash
echo "workers=${FINANCE_UNIT_WORKERS:-default} $*"
STUB
chmod +x "$stubs/mise"
export PATH="$stubs:$PATH"
unset FINANCE_UNIT_WORKERS TEST_DATABASE_URL
nproc() { echo "${TEST_CPUS:-24}"; }
export -f nproc
common="//ui:finance:test ::: //ui:finance:build ::: //:finance:check ::: //packages/personal-finance-contracts:check ::: //workers/personal-finance-api:check"
full="$common ::: //:finance:test:fuzz"
shared="$full ::: //:finance:signoff:shared-db"

dispatch() {
  local jobs="$1" mode="$2"
  FINANCE_SIGNOFF_JOBS="$jobs" bash scripts/run-finance-signoff.sh "$mode" | grep '^workers='
}

[[ "$(TEST_DATABASE_URL=fixture dispatch 5 full)" == "workers=8 run --jobs 5 $shared" ]]
[[ "$(TEST_DATABASE_URL=fixture dispatch 2 full)" == "workers=default run --jobs 2 $shared" ]]
[[ "$(TEST_CPUS=8 dispatch 5 full)" == "workers=default run --jobs 5 $full ::: //packages/personal-finance-data:check ::: //workers/personal-finance-api:test:integration" ]]
[[ "$(TEST_DATABASE_URL=fixture dispatch 5 quick)" == "workers=default run --jobs 5 $common" ]]
