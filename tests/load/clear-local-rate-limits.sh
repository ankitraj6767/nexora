#!/usr/bin/env bash
# Clears the rate-limit buckets in a LOCAL Redis so a load-test run can be repeated on a laptop.
#
# Same operation as nexora_clear_rate_limits in scripts/lib/nexora-lib.sh (which the smoke and e2e
# suites use): deletes keys matching `nexora:v1:rl:*` and nothing else, so sessions and cached
# principals are untouched.
#
# It refuses to run against anything but a local Redis. In a shared environment the limiters are part
# of what is being tested; a run that trips them has found something, and the answer is more accounts
# or lower pacing, never a cleared bucket. There is deliberately no HTTP endpoint for this.
#
# Usage: tests/load/clear-local-rate-limits.sh
# Honours NEXORA_REDIS_HOST / NEXORA_REDIS_PORT / NEXORA_REDIS_CONTAINER like scripts/lib/nexora-lib.sh.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$REPO_ROOT/scripts/lib/nexora-lib.sh"

case "$NEXORA_REDIS_HOST" in
  localhost|127.0.0.1|::1) ;;
  *)
    echo "refusing: NEXORA_REDIS_HOST=$NEXORA_REDIS_HOST is not local" >&2
    exit 2
    ;;
esac

nexora_clear_rate_limits
echo "cleared nexora:v1:rl:* via $(nexora_redis_describe)"
