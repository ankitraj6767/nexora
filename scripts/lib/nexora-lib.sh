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

# Drops the cached principals, so a role granted directly in the database applies
# at once instead of after the 30-second cache TTL.
#
# Scoped to `nexora:v1:principal:*`, separately from the rate-limit sweep above,
# because the two are wanted at different moments and for different reasons: rate
# limits are cleared to make a suite re-runnable, and this is cleared to make a
# grant visible. A single "clear everything" helper would mean every suite that
# only needed one of them silently did both, and a suite that depended on a
# cached principal staying cached would break for a reason nobody could see.
#
# The API itself invalidates this key when a role changes through the admin
# endpoints. This is the equivalent for a grant made with an INSERT, which is how
# the first staff role in any deployment has to be created.
#
# Silent on failure: a stale principal costs a wait, not a wrong answer.
nexora_clear_principal_cache() {
  if command -v redis-cli >/dev/null 2>&1 \
      && redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" PING >/dev/null 2>&1; then
    redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" --scan \
        --pattern 'nexora:v1:principal:*' 2>/dev/null \
      | xargs -r redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" del \
        >/dev/null 2>&1
    return 0
  fi

  docker exec "$NEXORA_REDIS_CONTAINER" sh -c \
      "redis-cli --scan --pattern 'nexora:v1:principal:*' | xargs -r redis-cli del" >/dev/null 2>&1
}

nexora_redis_describe() {
  if command -v redis-cli >/dev/null 2>&1 \
      && redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" PING >/dev/null 2>&1; then
    printf '%s:%s (direct)' "$NEXORA_REDIS_HOST" "$NEXORA_REDIS_PORT"
  else
    printf '%s (docker exec)' "$NEXORA_REDIS_CONTAINER"
  fi
}

# ---------------------------------------------------------------- mail

# Reads one variable out of the newest `log` provider mail addressed to one recipient.
#
#   nexora_mail_variable <log-path> <recipient> <template> <variable>
#
# Why this is not a grep
# ----------------------
# Every suite used to do this:
#
#   grep -A12 "template : auth.email-verification" "$LOG" \
#     | grep -oE 'code = [0-9]{6}' | tail -1
#
# which means "the last verification code anywhere in the log". That is correct only
# while nothing else in the system sends a verification mail, and it fails in the
# nastiest possible way when something does: the suite gets a real, well-formed,
# six-digit code belonging to a different account, and the failure surfaces as
# OTP_INVALID — which reads as a broken OTP implementation rather than as a broken
# test harness. It cost exactly that misdiagnosis once already.
#
# It also degrades as the log grows: `-A12` assumes the variable stays within twelve
# lines of the template line, which is a fact about log formatting rather than about
# anything we mean.
#
# So this parses blocks and matches the recipient. A suite asks for *its own* code and
# cannot be handed somebody else's, which makes concurrent suites and background mail
# harmless instead of a source of intermittent failure.
#
# `grep -a` is used before the parse because a log that has accumulated any non-UTF-8
# byte is treated as binary by grep, which then prints "Binary file matches" and
# yields nothing at all.
nexora_mail_variable() {
  local log_path="$1" recipient="$2" template="$3" variable="$4"

  [[ -r "$log_path" ]] || return 1

  python3 - "$log_path" "$recipient" "$template" "$variable" <<'PY'
import sys

log_path, recipient, template, variable = sys.argv[1:5]

# Blocks are delimited by the ---- MAIL (log provider) banner. The sender emits the
# whole block in one logging call, so a block is never interleaved with other events
# even under load — but it IS preceded by a timestamped log prefix, so the banner is
# matched as a substring rather than anchored.
import os
BANNER = os.environ.get("NEXORA_LOG_BANNER", "MAIL (log provider)")

best = None
current = None

with open(log_path, "r", encoding="utf-8", errors="replace") as handle:
    for line in handle:
        if BANNER in line:
            current = {}
            continue
        if current is None:
            continue
        stripped = line.rstrip("\n")
        if stripped.startswith("-----"):
            # End of block. Keep it only if it is the one asked for; later blocks
            # overwrite earlier ones, so `best` ends up as the newest match.
            if (current.get("to") == recipient
                    and current.get("template") == template
                    and variable in current):
                best = current
            current = None
            continue
        if ":" in stripped and not stripped.startswith("  "):
            key, _, value = stripped.partition(":")
            current[key.strip()] = value.strip()
        elif stripped.startswith("  ") and "=" in stripped:
            key, _, value = stripped.strip().partition("=")
            current[key.strip()] = value.strip()

if best is None:
    sys.exit(1)
print(best[variable])
PY
}

# The newest mail to one address in Mailpit, as plain text. Used when the API runs with
# a real mail provider (NEXORA_MAIL_PROVIDER=smtp against Mailpit), where nothing is
# written to the log. Polls briefly, because SMTP delivery is asynchronous.
nexora_mailpit_text() {
  local recipient="$1" mailpit="${NEXORA_MAILPIT_URL:-http://localhost:8025}"
  python3 - "$recipient" "$mailpit" <<'PY'
import json, sys, time, urllib.parse, urllib.request
recipient, base = sys.argv[1], sys.argv[2]
for _ in range(20):
    try:
        query = urllib.parse.quote(f'to:"{recipient}"')
        found = json.load(urllib.request.urlopen(f"{base}/api/v1/search?query={query}&limit=1", timeout=3))
        messages = found.get("messages") or []
        if messages:
            message = json.load(urllib.request.urlopen(f"{base}/api/v1/message/{messages[0]['ID']}", timeout=3))
            print(message.get("Text", ""))
            sys.exit(0)
    except Exception:
        pass
    time.sleep(0.5)
sys.exit(1)
PY
}

# The six-digit email verification code for one address. The common case.
#
# Read from the log provider's output first, then from Mailpit, so every suite works
# whether the API runs with `log` mail (the default) or with SMTP into Mailpit.
nexora_verification_code() {
  local code
  if code="$(nexora_mail_variable "$1" "$2" "auth.email-verification" "code")" && [[ -n "$code" ]]; then
    printf '%s\n' "$code"
    return 0
  fi
  nexora_mailpit_text "$2" | grep -oE '\b[0-9]{6}\b' | head -1
}

# ---------------------------------------------------------------- sms

# The newest texted code for one number.
#
#   nexora_sms_code <log-path> <e164> [template]
#
# Read from the `log` SMS provider's block first (same format as mail, different banner), then from the
# Twilio stand-in in scripts/dev/mock-push-provider.py when the API runs with scripts/run-api-providers.sh.
# The mock is polled because Twilio sends are asynchronous.
nexora_sms_code() {
  local log_path="$1" number="$2" template="${3:-auth.phone-sign-in}" code
  if code="$(NEXORA_LOG_BANNER="SMS (log provider)" nexora_mail_variable "$log_path" "$number" "$template" code)" \
      && [[ -n "$code" ]]; then
    printf '%s\n' "$code"
    return 0
  fi
  python3 - "$number" "${NEXORA_MOCK_PUSH_URL:-http://127.0.0.1:18090}" <<'PY'
import json, re, sys, time, urllib.request
number, base = sys.argv[1], sys.argv[2]
for _ in range(20):
    try:
        sent = json.load(urllib.request.urlopen(f"{base}/requests", timeout=3))
        texts = [r["form"] for r in sent if r.get("form", {}).get("To") == number]
        if texts:
            match = re.search(r"\b(\d{6})\b", texts[-1].get("Body", ""))
            if match:
                print(match.group(1))
                sys.exit(0)
    except Exception:
        pass
    time.sleep(0.5)
sys.exit(1)
PY
}
