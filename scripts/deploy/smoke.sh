#!/usr/bin/env bash
# Post-deploy smoke test, run by .github/workflows/deploy.yml after every rollout.
#
#   scripts/deploy/smoke.sh https://api.staging.nexora.app https://staging.nexora.app
#
# Deliberately shallow: it answers "did this deploy break the front door?", not "does the product
# work" — that is what the end-to-end suites in ci.yml are for. Two checks, through the public ALB so
# that DNS, the certificate, the WAF and the listener rules are all on the path:
#
#   api  GET /actuator/health/readiness must return HTTP 200 with a JSON status of UP. Readiness,
#        not liveness: it is false until the context is up and the database is reachable.
#   web  GET /favicon.ico must be below 500 (the same rule as infrastructure/docker/next-healthcheck.mjs
#        — no app ships a favicon, so 404 is healthy), and GET / must be below 400: it renders through
#        the API, so a web tier that cannot reach the API fails here.
#
# Retries, because a target that just registered can take a health-check interval or two to receive
# traffic. A failure exits non-zero, and the workflow rolls back.
set -uo pipefail

API="${1:-}"
WEB="${2:-}"
ATTEMPTS="${SMOKE_ATTEMPTS:-10}"
DELAY="${SMOKE_DELAY_SECONDS:-6}"

if [[ -z "$API" || -z "$WEB" ]]; then
  echo "smoke: API_BASE_URL and WEB_BASE_URL must be set on the GitHub environment" >&2
  exit 1
fi

if ! command -v python3 >/dev/null || ! readiness_body="$(mktemp)"; then
  echo "smoke: cannot inspect the API readiness response" >&2
  exit 1
fi
trap 'rm -f -- "$readiness_body"' EXIT

readiness_is_up() {
  python3 - "$readiness_body" 2>/dev/null <<'PY'
import json
import sys

def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate key")
        result[key] = value
    return result

try:
    with open(sys.argv[1], encoding="utf-8") as response:
        bounded = response.read(16385)
    if len(bounded) > 16384:
        sys.exit(1)
    payload = json.loads(bounded, object_pairs_hook=unique_object)
except (OSError, ValueError, RecursionError):
    sys.exit(1)
sys.exit(0 if isinstance(payload, dict) and payload.get("status") == "UP" else 1)
PY
}

# check <label> <url> <max-status-exclusive> [exact-status] [readiness]
check() {
  local label="$1" url="$2" below="$3" exact="${4:-}" validate="${5:-}"
  local code=000 detail="" i
  local -a output=(-o /dev/null)
  if [[ "$validate" == readiness ]]; then
    output=(-o "$readiness_body" --max-filesize 16384)
  fi
  for ((i = 1; i <= ATTEMPTS; i++)); do
    detail=""
    # Curl can print 000 (or a status from an incomplete response) before exiting nonzero.
    # A failed transfer is never evidence of a healthy endpoint.
    if ! code="$(curl -q -sS "${output[@]}" -w '%{http_code}' -m 10 -- "$url" 2>/dev/null)"; then
      code=000
    fi
    if [[ "$code" =~ ^[1-5][0-9]{2}$ ]] &&
      { [[ -n "$exact" && "$code" == "$exact" ]] || [[ -z "$exact" && "$code" -lt "$below" ]]; }; then
      if [[ "$validate" != readiness ]] || readiness_is_up; then
        echo "  ✓ ${label}: ${code} (${url})"
        return 0
      fi
      detail=" (readiness response was not UP)"
    fi
    sleep "$DELAY"
  done
  echo "  ✗ ${label}: ${code}${detail} after ${ATTEMPTS} attempts (${url})" >&2
  return 1
}

status=0
check 'api readiness' "${API%/}/actuator/health/readiness" 0 200 readiness || status=1
check 'web server up' "${WEB%/}/favicon.ico" 500 || status=1
check 'web renders' "${WEB%/}/" 400 || status=1

if [[ $status -ne 0 ]]; then
  echo "smoke: failed" >&2
  exit 1
fi
echo "smoke: passed"
