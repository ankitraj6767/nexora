#!/usr/bin/env bash
# Runs every verification suite against a running API and prints one summary.
#
# This is what "is the backend working" means today. It is not a substitute for the
# JUnit suite described in TESTING.md, which does not exist yet — it is what exists,
# and it exercises the real system end to end rather than mocks of it.
#
# Usage:
#   scripts/verify-all.sh [BASE_URL] [APP_LOG_PATH]
#
# The app log path matters: the auth, privacy and posts suites read verification codes
# out of it, because the `log` mail provider writes them there.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot12.log}"

RED=$'\033[31m'; GREEN=$'\033[32m'; RESET=$'\033[0m'

if [[ ! -r "$APP_LOG" ]]; then
  printf '%s✗%s app log %s is not readable. The suites need it to read verification codes.\n' \
      "$RED" "$RESET" "$APP_LOG"
  printf '  Start the API with: ... spring-boot:run 2>&1 | tee %s\n' "$APP_LOG"
  exit 1
fi

if ! curl -s -m 5 -o /dev/null "$BASE/api/v1/meta/status"; then
  printf '%s✗%s %s is not answering. Start the stack with scripts/dev-up.sh and boot the API.\n' \
      "$RED" "$RESET" "$BASE"
  exit 1
fi

declare -a names=() results=() counts=()
overall=0

run() {
  local name="$1"; shift
  local out="/tmp/nexora-verify-${name}.log"
  printf '%-24s ' "$name"
  if "$@" >"$out" 2>&1; then
    local summary
    summary="$(grep -E '^passed:' "$out" | tail -1)"
    printf '%sPASS%s  %s\n' "$GREEN" "$RESET" "${summary:-ok}"
    names+=("$name"); results+=(PASS); counts+=("${summary:-ok}")
  else
    printf '%sFAIL%s  see %s\n' "$RED" "$RESET" "$out"
    grep -E '^  FAIL' "$out" | head -8 | sed 's/^/    /'
    names+=("$name"); results+=(FAIL); counts+=("see $out")
    overall=1
  fi
}

echo "Nexora verification"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"
echo

run schema  bash "$REPO_ROOT/scripts/verify-schema.sh"
run routes  bash "$REPO_ROOT/scripts/verify-routes.sh"
run auth    bash "$REPO_ROOT/scripts/smoke-auth.sh"    "$BASE" "$APP_LOG"
run privacy bash "$REPO_ROOT/scripts/smoke-privacy.sh" "$BASE" "$APP_LOG"
run posts   bash "$REPO_ROOT/scripts/smoke-posts.sh"   "$BASE" "$APP_LOG"
run social  bash "$REPO_ROOT/scripts/smoke-social.sh"  "$BASE" "$APP_LOG"
run friends bash "$REPO_ROOT/scripts/smoke-friends.sh" "$BASE" "$APP_LOG"
run feed    bash "$REPO_ROOT/scripts/smoke-feed.sh"    "$BASE" "$APP_LOG"
run notify  bash "$REPO_ROOT/scripts/smoke-notifications.sh" "$BASE" "$APP_LOG"
# Media and search last: both wait for real background workers rather than asserting
# against a stub, so each takes tens of seconds. A slow suite should not delay the
# feedback from the eight that take two.
run media   bash "$REPO_ROOT/scripts/smoke-media.sh"   "$BASE" "$APP_LOG"
run search  bash "$REPO_ROOT/scripts/smoke-search.sh"  "$BASE" "$APP_LOG"
# Moderation last. It grants staff roles directly in the database and clears the
# principal cache to make them visible, which is the one suite that mutates something
# outside its own fixtures — so it runs where it cannot affect the others.
run moderation bash "$REPO_ROOT/scripts/smoke-moderation.sh" "$BASE" "$APP_LOG"

echo
total_pass=0
total_fail=0
for count in "${counts[@]}"; do
  if [[ "$count" =~ passed:\ ([0-9]+)\ +failed:\ ([0-9]+) ]]; then
    total_pass=$((total_pass + BASH_REMATCH[1]))
    total_fail=$((total_fail + BASH_REMATCH[2]))
  fi
done

echo "----------------------------------------------"
printf 'suites: %d   assertions passed: %d   failed: %d\n' \
    "${#names[@]}" "$total_pass" "$total_fail"

if [[ "$overall" -eq 0 ]]; then
  printf '%sAll suites passed.%s\n' "$GREEN" "$RESET"
else
  printf '%sOne or more suites failed.%s\n' "$RED" "$RESET"
fi
exit "$overall"
