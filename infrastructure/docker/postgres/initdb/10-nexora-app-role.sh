#!/bin/sh
# Runs once, on a fresh postgres-data volume (docker-entrypoint-initdb.d is skipped
# when the data directory already exists). For an existing volume use
# infrastructure/docker/postgres/ensure-app-role.sh, which applies the same SQL.
set -eu

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  -v app_user="${NEXORA_DB_APP_USER:-nexora_api}" \
  -v app_password="${NEXORA_DB_APP_PASSWORD:-nexora_api_local_only}" \
  -f /nexora/postgres/app-role.sql
