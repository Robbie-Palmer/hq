#!/usr/bin/env bash
set -euo pipefail

container_id=""
container_name=""
owner="$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')"

cleanup() {
  container_ref="${container_id:-$container_name}"
  if [[ -n "$container_ref" ]]; then
    integration_label=$(
      docker inspect \
        --format '{{ index .Config.Labels "personal-site.personal-finance-auth-integration" }}' \
        "$container_ref" 2>/dev/null || true
    )
    if [[ "$integration_label" == "$owner" ]]; then
      docker rm --force "$container_ref" >/dev/null 2>&1 || true
    fi
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -n "${TEST_DATABASE_URL:-}" ]]; then
  if [[ "${ALLOW_INTEGRATION_DATABASE:-}" != "1" ]]; then
    echo "ALLOW_INTEGRATION_DATABASE=1 is required with TEST_DATABASE_URL." >&2
    echo "The integration suite writes synthetic test users and finance records." >&2
    exit 1
  fi
  export DATABASE_URL="$TEST_DATABASE_URL"
else
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    echo "An available Docker daemon is required when TEST_DATABASE_URL is not provided." >&2
    exit 1
  fi

  db_password="$(head -c 24 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9')"
  container_name="personal-site-personal-finance-auth-integration-$owner"
  container_id=$(docker run --detach --rm \
    --name "$container_name" \
    --env POSTGRES_DB=personal_finance_auth_integration \
    --env POSTGRES_PASSWORD="$db_password" \
    --label personal-site.personal-finance-auth-integration="$owner" \
    --publish 127.0.0.1::5432 \
    postgres:17-alpine)
  if [[ ! "$container_id" =~ ^[a-f0-9]{12,64}$ ]]; then
    echo "Docker returned an invalid container ID." >&2
    exit 1
  fi

  for attempt in {1..30}; do
    if docker exec "$container_id" pg_isready --host 127.0.0.1 \
      --username postgres \
      --dbname personal_finance_auth_integration >/dev/null 2>&1; then
      break
    fi
    if [[ "$attempt" -eq 30 ]]; then
      echo "PostgreSQL did not become ready within 30 seconds." >&2
      exit 1
    fi
    sleep 1
  done

  published_port=$(docker inspect \
    --format '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}' \
    "$container_id")
  if [[ ! "$published_port" =~ ^[0-9]+$ ]]; then
    echo "Could not determine the disposable PostgreSQL port." >&2
    exit 1
  fi
  export DATABASE_URL="postgresql://postgres:${db_password}@127.0.0.1:${published_port}/personal_finance_auth_integration"
fi

mise //packages/personal-finance-data:db:migrate
FINANCE_INTEGRATION_DATABASE_URL="$DATABASE_URL" ./node_modules/.bin/vitest run --config vitest.integration.config.ts "$@"
