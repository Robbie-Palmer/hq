#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
restore_script="$script_dir/restore-backup.sh"
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/database-restore-test.XXXXXX")
trap 'rm -rf "$test_dir"' EXIT

fake_bin="$test_dir/bin"
mkdir -p "$fake_bin"
touch "$test_dir/archive.dump.age" "$test_dir/identity.txt"
export TEST_LOG="$test_dir/invocations.log"

cat >"$fake_bin/age" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'age:%s\n' "$*" >>"$TEST_LOG"
printf 'archive-bytes'
EOF

cat >"$fake_bin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'docker:%s\n' "$*" >>"$TEST_LOG"
input=$(cat)
printf 'stdin:%s\n' "$input" >>"$TEST_LOG"
EOF
chmod +x "$fake_bin/age" "$fake_bin/docker"

run_restore() {
  PATH="$fake_bin:$PATH" \
  AGE_IDENTITY_FILE="$test_dir/identity.txt" \
  SCRATCH_DATABASE_URL='postgresql://scratch.invalid/database' \
    "$restore_script" "$test_dir/archive.dump.age"
}

if run_restore >"$test_dir/missing-confirmation.log" 2>&1; then
  echo "Restore unexpectedly accepted a target without confirmation" >&2
  exit 1
fi
grep -Fq 'CONFIRM_SCRATCH_DATABASE_RESET=1' "$test_dir/missing-confirmation.log"

if CONFIRM_SCRATCH_DATABASE_RESET=1 \
  SCRATCH_DATABASE_DROP_SCHEMAS='public,bad-name' \
  run_restore >"$test_dir/invalid-schema.log" 2>&1; then
  echo "Restore unexpectedly accepted an invalid schema name" >&2
  exit 1
fi
grep -Fq 'Invalid scratch schema name: bad-name' "$test_dir/invalid-schema.log"

CONFIRM_SCRATCH_DATABASE_RESET=1 \
SCRATCH_DATABASE_DROP_SCHEMAS='public,drizzle' \
  run_restore >"$test_dir/success.log"

grep -Fq 'DROP SCHEMA IF EXISTS "public" CASCADE;' "$TEST_LOG"
grep -Fq 'DROP SCHEMA IF EXISTS "drizzle" CASCADE;' "$TEST_LOG"
grep -Fq 'CREATE SCHEMA "public";' "$TEST_LOG"
if grep -Fq 'CREATE SCHEMA "drizzle";' "$TEST_LOG"; then
  echo "Restore unexpectedly precreated an archive-owned schema" >&2
  exit 1
fi
grep -Fq 'pg_restore --exit-on-error --no-owner --no-privileges' "$TEST_LOG"
grep -Fq 'stdin:archive-bytes' "$TEST_LOG"
grep -Fq 'Restored encrypted backup into the reset scratch database' "$test_dir/success.log"

echo "Database restore tests passed."
