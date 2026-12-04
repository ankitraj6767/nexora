#!/usr/bin/env bash
# Post-deploy smoke test, run by .github/workflows/deploy.yml after every rollout.
#
#   scripts/deploy/smoke.sh https://api.staging.nexora.app https://staging.nexora.app
#
# Deliberately shallow: it answers "did this deploy break the front door?", not "does the product
# work" — that is what the end-to-end suites in ci.yml are for. Two checks, through the public ALB so
# that DNS, the certificate, the WAF and the listener rules are all on the path:
#
#   api  GET /actuator/health/readiness must be 200. Readiness, not liveness: it is false until the
#        context is up and the database is reachable, which is the state a bad migration leaves.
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

# check <label> <url> <max-status-exclusive> [exact-status]
check() {
  local label="$1" url="$2" below="$3" exact="${4:-}"
  local code=000
  for ((i = 1; i <= ATTEMPTS; i++)); do
    # Curl can print 000 (or a status from an incomplete response) before exiting nonzero.
    # A failed transfer is never evidence of a healthy endpoint.
    if ! code="$(curl -q -sS -o /dev/null -w '%{http_code}' -m 10 -- "$url" 2>/dev/null)"; then
      code=000
    fi
    if [[ "$code" =~ ^[1-5][0-9]{2}$ ]] &&
      { [[ -n "$exact" && "$code" == "$exact" ]] || [[ -z "$exact" && "$code" -lt "$below" ]]; }; then
      echo "  ✓ ${label}: ${code} (${url})"
      return 0
    fi
    sleep "$DELAY"
  done
  echo "  ✗ ${label}: ${code} after ${ATTEMPTS} attempts (${url})" >&2
  return 1
}

status=0
check 'api readiness' "${API%/}/actuator/health/readiness" 0 200 || status=1
check 'web server up' "${WEB%/}/favicon.ico" 500 || status=1
check 'web renders' "${WEB%/}/" 400 || status=1

if [[ $status -ne 0 ]]; then
  echo "smoke: failed" >&2
  exit 1
fi
echo "smoke: passed"
