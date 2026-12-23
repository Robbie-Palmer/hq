#!/usr/bin/env bash
set -euo pipefail

tar -xf - --no-same-owner
# The migration check compares git status before and after generation.
git config --global --add safe.directory /work
git init --quiet
git add -- packages/personal-finance-data/drizzle
export FC_SEED=20261215 FC_RUNS=2000
export FINANCE_SIGNOFF_JOBS=6 MISE_DISABLE_TOOLS=node,github:pnpm/pnpm,python
# Hyperdrive requires a password field even with ephemeral loopback trust auth.
export TEST_DATABASE_URL="postgresql://postgres:${RANDOM}@127.0.0.1:5432/finance_test"
export ALLOW_INTEGRATION_DATABASE=1
export PATH="$(dirname "$(readlink -f /bin/initdb)"):$PATH"
initdb -A trust -U postgres -D /tmp/postgres --locale=C --encoding=UTF8
pg_ctl -D /tmp/postgres -l /tmp/postgres.log -o '-k /tmp -h 127.0.0.1' -w start
createdb -h 127.0.0.1 -U postgres finance_test
exec mise run //:finance:signoff
