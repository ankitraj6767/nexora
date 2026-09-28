#!/usr/bin/env bash
# Creates or repairs the non-owner application login (nexora_api) in a RUNNING
# local PostgreSQL container, without restarting it and without touching data.
#
# Needed once per existing postgres-data volume: the init script in
# postgres/initdb only runs when the volume is created. Idempotent.
#
#   infrastructure/docker/postgres/ensure-app-role.sh
#
# Environment (all optional):
#   NEXORA_POSTGRES_CONTAINER  container name        (default nexora-postgres)
#   POSTGRES_USER / POSTGRES_DB  owner and database  (default nexora / nexora)
#   NEXORA_DB_APP_USER         login to create       (default nexora_api)
#   NEXORA_DB_APP_PASSWORD     its password          (default nexora_api_local_only)
#
# The grants arrive with migration V1050 the next time the API starts (Flyway
# runs as the owner). Then start the API with
#   SPRING_DATASOURCE_USERNAME=nexora_api SPRING_DATASOURCE_PASSWORD=nexora_api_local_only
#   NEXORA_DB_MIGRATION_USER=nexora NEXORA_DB_MIGRATION_PASSWORD=nexora_local_only
# See LOCAL_SETUP.md, "Database roles".
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
container="${NEXORA_POSTGRES_CONTAINER:-nexora-postgres}"

if ! docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null | grep -q true; then
  echo "Container '$container' is not running. Start it with scripts/dev-up.sh first." >&2
  exit 1
fi

docker exec -i "$container" psql -v ON_ERROR_STOP=1 \
  -U "${POSTGRES_USER:-nexora}" -d "${POSTGRES_DB:-nexora}" \
  -v app_user="${NEXORA_DB_APP_USER:-nexora_api}" \
  -v app_password="${NEXORA_DB_APP_PASSWORD:-nexora_api_local_only}" \
  < "$here/app-role.sql"
