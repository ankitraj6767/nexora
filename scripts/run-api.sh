#!/usr/bin/env bash
# Runs the API against the local dependency stack.
#
# Why this exists
# ---------------
# `cd backend/api && mvn spring-boot:run` looks like it works and quietly does the
# wrong thing. `nexora-api` depends on `nexora-platform` as an ordinary Maven
# artifact, so running the api module alone resolves platform from ~/.m2 — the jar
# from whenever somebody last ran `mvn install`. Edit a platform class, run the api,
# and you execute the *old* platform. The failure is a ClassNotFoundException for a
# class you can see on disk, which sends you looking in entirely the wrong place.
#
# So this installs platform first, every time. It takes a few seconds and removes a
# whole category of confusing failure.
#
# It also exports the local stack's ports, which are deliberately not 5432/6379
# (see scripts/dev-up.sh for that reasoning). Pointing the app at the default ports
# on a machine that also runs another Postgres connects successfully to the wrong
# database, which is worse than failing.
#
# Usage:
#   scripts/run-api.sh                 # install platform, then run the API
#   scripts/run-api.sh --no-install    # skip the install (platform unchanged)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# shellcheck source=lib/nexora-lib.sh
source "$REPO_ROOT/scripts/lib/nexora-lib.sh" 2>/dev/null || true

POSTGRES_PORT="${POSTGRES_PORT:-55432}"
REDIS_PORT="${REDIS_PORT:-56379}"

export SPRING_DATASOURCE_URL="jdbc:postgresql://localhost:${POSTGRES_PORT}/nexora"
export SPRING_DATASOURCE_USERNAME="${SPRING_DATASOURCE_USERNAME:-nexora}"
export SPRING_DATASOURCE_PASSWORD="${SPRING_DATASOURCE_PASSWORD:-nexora_local_only}"
export REDIS_HOST="${REDIS_HOST:-localhost}"
export REDIS_PORT

# MinIO's root credentials. The SDK's default provider chain finds no role locally,
# so StorageConfiguration falls back to these two variables. Local-only values that
# match infrastructure/docker/docker-compose.yml.
export NEXORA_S3_ACCESS_KEY="${NEXORA_S3_ACCESS_KEY:-nexora_minio}"
export NEXORA_S3_SECRET_KEY="${NEXORA_S3_SECRET_KEY:-nexora_minio_local_only}"

if [[ "${1:-}" != "--no-install" ]]; then
  # `.` as well as `platform`, and that is not redundant. The parent pom holds the
  # dependencyManagement that gives platform's dependencies their versions, so
  # installing platform alone leaves .m2 with a fresh platform jar resolved against a
  # stale parent — which fails with "'dependencies.dependency.version' is missing" for
  # whichever dependency was added most recently.
  echo "Installing the parent pom and nexora-platform so the API resolves neither stale…" >&2
  (cd "$REPO_ROOT/backend" && mvn -q --batch-mode install -pl .,platform -DskipTests)
fi

echo "Starting the API against postgres:${POSTGRES_PORT} redis:${REDIS_PORT}…" >&2
cd "$REPO_ROOT/backend/api"
exec mvn --batch-mode spring-boot:run
