#!/usr/bin/env bash
# Brings up the local Nexora dependency stack and prints the environment the
# backend needs to reach it.
#
# Why this exists
# ---------------
# The compose file publishes PostgreSQL on 5432 and Redis on 6379, which are the
# right defaults. On a developer machine those ports are frequently already taken
# by a Homebrew or Postgres.app install, and the failure mode is nasty: the
# container starts, `docker ps` shows the port mapped inside the VM, and the
# application connects successfully - to the *other* server. You then spend an hour
# wondering why the rows you inserted are not there.
#
# This script picks high ports that nothing else claims, so the stack a developer
# runs is unambiguously the stack the compose file describes.
#
# Usage:
#   eval "$(scripts/dev-up.sh)"      # start the stack and export the env
#   scripts/dev-up.sh --print        # just print the env, start nothing
#   scripts/dev-up.sh --down         # stop the stack
#
# Everything the script says to a human goes to stderr, so `eval "$(...)"` only
# ever consumes the export lines.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$REPO_ROOT/infrastructure/docker/docker-compose.yml"

# Deliberately not 5432/6379. See the comment above.
export POSTGRES_PORT="${POSTGRES_PORT:-55432}"
export REDIS_PORT="${REDIS_PORT:-56379}"

say() { printf '%s\n' "$*" >&2; }

print_env() {
  cat <<ENV
export SPRING_DATASOURCE_URL=jdbc:postgresql://localhost:$POSTGRES_PORT/nexora
export SPRING_DATASOURCE_USERNAME=nexora
export SPRING_DATASOURCE_PASSWORD=nexora_local_only
export REDIS_HOST=localhost
export REDIS_PORT=$REDIS_PORT
export POSTGRES_PORT=$POSTGRES_PORT
ENV
}

case "${1:-}" in
  --print)
    print_env
    exit 0
    ;;
  --down)
    say "Stopping the Nexora local stack…"
    docker compose -f "$COMPOSE_FILE" down >&2
    exit $?
    ;;
esac

# A port that is already listening on the host would be silently shadowed, so check.
for port in "$POSTGRES_PORT" "$REDIS_PORT"; do
  if nc -z 127.0.0.1 "$port" >/dev/null 2>&1; then
    say "WARNING: something is already listening on 127.0.0.1:$port."
    say "         The container may be shadowed by it. Override with"
    say "         POSTGRES_PORT=… REDIS_PORT=… $0"
  fi
done

say "Starting postgres, redis and minio (postgres:$POSTGRES_PORT redis:$REDIS_PORT)…"
docker compose -f "$COMPOSE_FILE" up -d postgres redis minio >&2 || exit 1

# minio-init is a one-shot that creates the buckets. It has to be named explicitly:
# `up -d minio` starts the server and not its initialiser, so the stack comes up
# looking healthy with no buckets in it. The failure that produces is a 404
# NoSuchBucket on the first presigned PUT, which reads as a broken media pipeline
# rather than as missing local setup — and it only appears once somebody uploads.
say "Creating buckets (minio-init)…"
docker compose -f "$COMPOSE_FILE" up minio-init >&2 || exit 1

# Wait for the two the backend cannot start without.
say -n "Waiting for postgres… "
for _ in $(seq 1 60); do
  if docker exec nexora-postgres pg_isready -U nexora -d nexora >/dev/null 2>&1; then
    say "ready"
    break
  fi
  sleep 1
done

say -n "Waiting for redis… "
for _ in $(seq 1 30); do
  if docker exec nexora-redis redis-cli PING >/dev/null 2>&1; then
    say "ready"
    break
  fi
  sleep 1
done

# Prove the published ports reach *these* containers and not something else. This is
# the check that would have saved the hour described at the top of this file.
verify_identity() {
  local expected_pg expected_redis
  expected_pg="$(docker exec nexora-postgres psql -U nexora -d nexora -tAc \
      "select 'nexora-pg'" 2>/dev/null | tr -d '[:space:]')"
  if [[ "$expected_pg" != "nexora-pg" ]]; then
    say "WARNING: could not query nexora-postgres directly."
    return
  fi

  # Write a marker through the container, read it back over the published port.
  local marker="dev-up-$$"
  docker exec nexora-postgres psql -U nexora -d nexora -c \
      "CREATE TABLE IF NOT EXISTS _dev_up_marker(id text primary key); \
       INSERT INTO _dev_up_marker VALUES ('$marker') ON CONFLICT DO NOTHING;" \
      >/dev/null 2>&1
  local seen
  seen="$(PGPASSWORD=nexora_local_only psql -h localhost -p "$POSTGRES_PORT" -U nexora \
          -d nexora -tAc "select id from _dev_up_marker where id='$marker'" 2>/dev/null \
          | tr -d '[:space:]')"
  if [[ -z "$seen" ]] && command -v psql >/dev/null 2>&1; then
    say "WARNING: localhost:$POSTGRES_PORT does not appear to be nexora-postgres."
  fi
  docker exec nexora-postgres psql -U nexora -d nexora -c \
      "DROP TABLE IF EXISTS _dev_up_marker" >/dev/null 2>&1
}
verify_identity

say ""
say "Stack is up. Run the API with:"
say "  eval \"\$(scripts/dev-up.sh --print)\" && (cd backend/api && mvn spring-boot:run)"
say ""

print_env
