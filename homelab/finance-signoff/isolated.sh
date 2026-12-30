#!/usr/bin/env bash
set -euo pipefail

# Preserve pnpm's hardlinks inside a single, bounded writable filesystem.
cp -a /work /tmp/work
mv /tmp/work/.seed-home /tmp/home
cd /tmp/work
tar -xf - --no-same-owner
# The migration check compares git status before and after generation.
git init --quiet
git add -- packages/personal-finance-data/drizzle
export FC_SEED=20261215 FC_RUNS=2000
export MISE_DISABLE_TOOLS=node,github:pnpm/pnpm,python
# Hyperdrive requires a password field even with ephemeral loopback trust auth.
export TEST_DATABASE_URL="postgresql://postgres:${RANDOM}@127.0.0.1:5432/finance_test"
export ALLOW_INTEGRATION_DATABASE=1
export PATH="$(dirname "$(readlink -f /bin/initdb)"):$PATH"
initdb -A trust -U postgres -D /tmp/postgres --locale=C --encoding=UTF8
pg_ctl -D /tmp/postgres -l /tmp/postgres.log -o '-k /tmp -h 127.0.0.1' -w start
createdb -h 127.0.0.1 -U postgres finance_test
exec mise run //:finance:signoff
