#!/usr/bin/env bash
set -euo pipefail

if [[ "$#" -ne 1 ]]; then
  echo "Usage: AGE_IDENTITY_FILE=/path/to/key.txt SCRATCH_DATABASE_URL=postgresql://... CONFIRM_SCRATCH_DATABASE_RESET=1 $0 <backup.dump.age>" >&2
  exit 1
fi

for name in AGE_IDENTITY_FILE SCRATCH_DATABASE_URL; do
  if [[ -z "${!name:-}" ]]; then
    echo "Missing required environment variable: $name" >&2
    exit 1
  fi
done

if [[ "${CONFIRM_SCRATCH_DATABASE_RESET:-}" != 1 ]]; then
  echo "Set CONFIRM_SCRATCH_DATABASE_RESET=1 to confirm the target is disposable." >&2
  exit 1
fi

encrypted_backup="$1"
if [[ ! -r "$encrypted_backup" ]]; then
  echo "Encrypted backup is not readable: $encrypted_backup" >&2
  exit 1
fi
if [[ ! -r "$AGE_IDENTITY_FILE" ]]; then
  echo "Age identity is not readable: $AGE_IDENTITY_FILE" >&2
  exit 1
fi

schemas="${SCRATCH_DATABASE_SCHEMAS:-public}"
IFS=, read -r -a schema_names <<<"$schemas"
reset_sql=""
for schema in "${schema_names[@]}"; do
  if [[ ! "$schema" =~ ^[a-z_][a-z0-9_]*$ ]]; then
    echo "Invalid scratch schema name: $schema" >&2
    exit 1
  fi
  reset_sql+="DROP SCHEMA IF EXISTS \"$schema\" CASCADE; CREATE SCHEMA \"$schema\";"
done

postgres_image="postgres@sha256:742f40ea20b9ff2ff31db5458d127452988a2164df9e17441e191f3b72252193"
printf '%s\n' "$reset_sql" |
  docker run --rm --interactive --env SCRATCH_DATABASE_URL "$postgres_image" \
    sh -c 'psql --set=ON_ERROR_STOP=1 "$SCRATCH_DATABASE_URL"'

age --decrypt --identity "$AGE_IDENTITY_FILE" "$encrypted_backup" |
  docker run --rm --interactive --env SCRATCH_DATABASE_URL "$postgres_image" \
    sh -c 'pg_restore --exit-on-error --no-owner --no-privileges --dbname "$SCRATCH_DATABASE_URL"'

echo "Restored encrypted backup into the reset scratch database: $encrypted_backup"
