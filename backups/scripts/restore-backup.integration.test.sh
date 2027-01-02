#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
restore_script="$script_dir/restore-backup.sh"
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/database-restore-integration-test.XXXXXX")
test_suffix="${RANDOM}-$$"
network="database-restore-test-$test_suffix"
container="database-restore-source-$test_suffix"
postgres_image="postgres@sha256:742f40ea20b9ff2ff31db5458d127452988a2164df9e17441e191f3b72252193"

cleanup() {
  docker rm --force "$container" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf "$test_dir"
}
trap cleanup EXIT

docker network create "$network" >/dev/null
docker run --detach --rm \
  --name "$container" \
  --network "$network" \
  --env POSTGRES_PASSWORD=test-password \
  --env POSTGRES_DB=source \
  "$postgres_image" >/dev/null

for _ in {1..30}; do
  if docker exec "$container" pg_isready --host 127.0.0.1 --username postgres --dbname source >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker exec "$container" pg_isready --host 127.0.0.1 --username postgres --dbname source >/dev/null

docker exec --interactive "$container" psql --username postgres --dbname source --set=ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA drizzle;
CREATE TABLE drizzle.__drizzle_migrations (id integer PRIMARY KEY);
INSERT INTO drizzle.__drizzle_migrations VALUES (7);
CREATE TABLE public.work_items (id text PRIMARY KEY);
INSERT INTO public.work_items VALUES ('restored-item');
SQL
docker exec "$container" createdb --username postgres scratch
docker exec --interactive "$container" psql --username postgres --dbname scratch --set=ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA drizzle;
CREATE TABLE drizzle.stale (id integer);
CREATE TABLE public.stale (id integer);
SQL

docker exec "$container" pg_dump --username postgres --format=custom source >"$test_dir/source.dump"
age-keygen --output "$test_dir/identity.txt" >/dev/null 2>&1
recipient=$(age-keygen --y "$test_dir/identity.txt")
age --recipient "$recipient" --output "$test_dir/source.dump.age" "$test_dir/source.dump"

AGE_IDENTITY_FILE="$test_dir/identity.txt" \
SCRATCH_DATABASE_URL="postgresql://postgres:test-password@$container:5432/scratch" \
SCRATCH_DATABASE_DROP_SCHEMAS=public,drizzle \
SCRATCH_DATABASE_DOCKER_NETWORK="$network" \
CONFIRM_SCRATCH_DATABASE_RESET=1 \
  "$restore_script" "$test_dir/source.dump.age"

restored_item=$(docker exec "$container" psql --username postgres --dbname scratch \
  --tuples-only --no-align --command 'SELECT id FROM public.work_items')
migration_id=$(docker exec "$container" psql --username postgres --dbname scratch \
  --tuples-only --no-align --command 'SELECT id FROM drizzle.__drizzle_migrations')
if [[ "$restored_item" != restored-item || "$migration_id" != 7 ]]; then
  echo "Restored database did not contain the expected public and drizzle data" >&2
  exit 1
fi

echo "Database restore integration test passed."
