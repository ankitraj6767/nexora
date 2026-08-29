#!/usr/bin/env bash
# Runs the WebSocket gateway against the local dependency stack.
#
# Why this exists, beyond convenience
# -----------------------------------
# `cd backend/realtime && mvn spring-boot:run` resolves nexora-api and nexora-platform
# from ~/.m2, so it runs whatever was last installed. That is the same trap
# scripts/run-api.sh documents, one level worse: the gateway calls the messaging
# services directly, so a stale api jar means frames go through old business logic
# while the REST endpoints on port 8080 use the new one. Two write paths that were
# supposed to be one. So this installs platform and api first, every time.
#
# SERVER_PORT is exported here only to make the port visible at the launch site. The
# gateway defaults to 8081 in NexoraRealtimeApplication itself, along with disabling
# Flyway and springdoc — those two are correctness rather than convenience, so they live
# in code where a hand-rolled `docker run` cannot omit them. See that class.
#
# Usage:
#   scripts/run-realtime.sh                 # install platform + api, then run
#   scripts/run-realtime.sh --no-install    # skip the install
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

POSTGRES_PORT="${POSTGRES_PORT:-55432}"
REDIS_PORT="${REDIS_PORT:-56379}"

export SPRING_DATASOURCE_URL="jdbc:postgresql://localhost:${POSTGRES_PORT}/nexora"
export SPRING_DATASOURCE_USERNAME="${SPRING_DATASOURCE_USERNAME:-nexora}"
export SPRING_DATASOURCE_PASSWORD="${SPRING_DATASOURCE_PASSWORD:-nexora_local_only}"
export REDIS_HOST="${REDIS_HOST:-localhost}"
export REDIS_PORT

export SERVER_PORT="${NEXORA_REALTIME_PORT:-8081}"

# The gateway never signs a URL, but StorageConfiguration is on the classpath and its
# credential provider chain finds no role locally. Same local-only MinIO values the API
# uses; without them the context fails to start on a bean it will never call.
export NEXORA_S3_ACCESS_KEY="${NEXORA_S3_ACCESS_KEY:-nexora_minio}"
export NEXORA_S3_SECRET_KEY="${NEXORA_S3_SECRET_KEY:-nexora_minio_local_only}"

# The bootstrap admin is created by whichever process starts first and is idempotent,
# but there is no reason for the gateway to be that process.
export NEXORA_BOOTSTRAP_ADMIN_ENABLED="${NEXORA_BOOTSTRAP_ADMIN_ENABLED:-false}"

if [[ "${1:-}" != "--no-install" ]]; then
  echo "Installing the parent pom, nexora-platform and nexora-api…" >&2
  (cd "$REPO_ROOT/backend" && mvn -q --batch-mode install -pl .,platform,api -DskipTests)
fi

echo "Starting the realtime gateway on :${SERVER_PORT} against postgres:${POSTGRES_PORT} redis:${REDIS_PORT}…" >&2
cd "$REPO_ROOT/backend/realtime"
exec mvn --batch-mode spring-boot:run
