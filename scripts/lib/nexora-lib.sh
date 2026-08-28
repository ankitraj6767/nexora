#!/usr/bin/env bash
# Shared helpers for reaching PostgreSQL and Redis, sourced by every verification script.
#
# Why this exists
# ---------------
# Seven scripts each hardcoded `docker exec nexora-postgres psql …` and a
# byte-identical copy of clear_rate_limits. That worked on a laptop running
# scripts/dev-up.sh and nowhere else: GitHub Actions service containers get
# generated names, so none of the suites could run in CI — which is the single
# thing standing between "these tests pass on my machine" and "these tests gate
# a pull request".
#
# So access is resolved at runtime, preferring a direct network connection and
# falling back to docker exec:
#
#   1. a local psql / redis-cli binary reaching the published port  (CI, and any
#      developer with the clients installed)
#   2. docker exec into the named container                        (the laptop path)
#
# Every value is overridable by environment variable, so nothing has to be
# special-cased per environment.
#
# Usage:
#   source "$(dirname "${BASH_SOURCE[0]}")/lib/nexora-lib.sh"

# ---------------------------------------------------------------- configuration

NEXORA_PG_HOST="${NEXORA_PG_HOST:-localhost}"
NEXORA_PG_PORT="${NEXORA_PG_PORT:-${POSTGRES_PORT:-55432}}"
NEXORA_PG_USER="${NEXORA_PG_USER:-nexora}"
NEXORA_PG_DB="${NEXORA_PG_DB:-nexora}"
NEXORA_PG_PASSWORD="${NEXORA_PG_PASSWORD:-nexora_local_only}"
NEXORA_PG_CONTAINER="${NEXORA_PG_CONTAINER:-nexora-postgres}"

NEXORA_REDIS_HOST="${NEXORA_REDIS_HOST:-${REDIS_HOST:-localhost}}"
NEXORA_REDIS_PORT="${NEXORA_REDIS_PORT:-${REDIS_PORT:-56379}}"
NEXORA_REDIS_CONTAINER="${NEXORA_REDIS_CONTAINER:-nexora-redis}"

# ---------------------------------------------------------------- postgres

# True when a local psql can reach the database over the network.
_nexora_pg_direct() {
  command -v psql >/dev/null 2>&1 \
    && PGPASSWORD="$NEXORA_PG_PASSWORD" psql -h "$NEXORA_PG_HOST" -p "$NEXORA_PG_PORT" \
         -U "$NEXORA_PG_USER" -d "$NEXORA_PG_DB" -tAc 'SELECT 1' >/dev/null 2>&1
}

# Resolved once. Probing on every call would add a round trip to each of the
# hundreds of queries verify-schema.sh issues.
if [[ -z "${NEXORA_PG_MODE:-}" ]]; then
  if _nexora_pg_direct; then
    NEXORA_PG_MODE=direct
  else
    NEXORA_PG_MODE=docker
  fi
fi
export NEXORA_PG_MODE

# Runs psql, forwarding every argument and stdin.
#
# Deliberately argument-transparent so call sites read as ordinary psql
# invocations and can keep using -tAq, -c and heredocs unchanged.
nexora_psql_raw() {
  if [[ "$NEXORA_PG_MODE" == "direct" ]]; then
    PGPASSWORD="$NEXORA_PG_PASSWORD" psql -h "$NEXORA_PG_HOST" -p "$NEXORA_PG_PORT" \
        -U "$NEXORA_PG_USER" -d "$NEXORA_PG_DB" "$@"
  else
    docker exec -i "$NEXORA_PG_CONTAINER" psql -U "$NEXORA_PG_USER" -d "$NEXORA_PG_DB" "$@"
  fi
}

nexora_pg_isready() {
  if [[ "$NEXORA_PG_MODE" == "direct" ]]; then
    PGPASSWORD="$NEXORA_PG_PASSWORD" psql -h "$NEXORA_PG_HOST" -p "$NEXORA_PG_PORT" \
        -U "$NEXORA_PG_USER" -d "$NEXORA_PG_DB" -tAc 'SELECT 1' >/dev/null 2>&1
  else
    docker exec "$NEXORA_PG_CONTAINER" pg_isready \
        -U "$NEXORA_PG_USER" -d "$NEXORA_PG_DB" >/dev/null 2>&1
  fi
}

# How the database is being reached, for a script that wants to report it.
nexora_pg_describe() {
  if [[ "$NEXORA_PG_MODE" == "direct" ]]; then
    printf '%s:%s/%s (direct)' "$NEXORA_PG_HOST" "$NEXORA_PG_PORT" "$NEXORA_PG_DB"
  else
    printf '%s/%s (docker exec)' "$NEXORA_PG_CONTAINER" "$NEXORA_PG_DB"
  fi
}

# ---------------------------------------------------------------- redis

# Clears every rate-limit bucket.
#
# The smoke suites register several accounts in seconds, which no real user does
# and which every signup limiter is built to refuse. Clearing the buckets is
# what makes the suites re-runnable; it is scoped to the `nexora:v1:rl:*` prefix
# so it cannot touch a session or a cached principal.
#
# Silent on failure. A suite that cannot reach Redis will fail its own
# assertions with a clearer message than this could produce.
nexora_clear_rate_limits() {
  if command -v redis-cli >/dev/null 2>&1 \
      && redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" PING >/dev/null 2>&1; then
    redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" --scan \
        --pattern 'nexora:v1:rl:*' 2>/dev/null \
      | xargs -r redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" del \
        >/dev/null 2>&1
    return 0
  fi

  docker exec "$NEXORA_REDIS_CONTAINER" sh -c \
      "redis-cli --scan --pattern 'nexora:v1:rl:*' | xargs -r redis-cli del" >/dev/null 2>&1
}

nexora_redis_describe() {
  if command -v redis-cli >/dev/null 2>&1 \
      && redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" PING >/dev/null 2>&1; then
    printf '%s:%s (direct)' "$NEXORA_REDIS_HOST" "$NEXORA_REDIS_PORT"
  else
    printf '%s (docker exec)' "$NEXORA_REDIS_CONTAINER"
  fi
}
