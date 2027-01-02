#!/usr/bin/env bash
set -euo pipefail

# Only the local browser harness supplies this disposable container. Never
# accept a database URL or connect to a host database for fixture cleanup.
container="${WEDDING_TEST_CONTAINER:-}"
if [[ ! "$container" =~ ^[0-9a-f]{64}$ ]] ||
  [[ "$(docker inspect --format '{{ index .Config.Labels "personal-site.wedding-planner-integration" }}' "$container")" != true ]]; then
  echo "The shared-plan fixture requires the disposable Wedding Planner database." >&2
  exit 1
fi

docker exec -i "$container" psql -X --username postgres --dbname wedding_planner_integration \
  --set ON_ERROR_STOP=1 --single-transaction --file=- <<'SQL'
CREATE TEMP TABLE browser_pair ON COMMIT DROP AS
  SELECT id FROM wedding_user WHERE email IN ('ash@example.test', 'river@example.test');
DELETE FROM wedding_playlist WHERE owner_id IN (SELECT id FROM browser_pair);
DELETE FROM wedding_plan WHERE owner_id IN (SELECT id FROM browser_pair);
DELETE FROM wedding_user WHERE id IN (SELECT id FROM browser_pair);
SQL
