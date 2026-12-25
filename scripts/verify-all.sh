#!/usr/bin/env bash
# Runs every verification suite against a running API and prints one summary.
#
# This suite exercises the real HTTP system end to end. It complements, rather than
# replaces, the JUnit suites and the other exact-revision release gates in TESTING.md.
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

RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RESET=$'\033[0m'

# ---------------------------------------------------------------------------
# Compile first.
#
# Every suite below talks HTTP to an already-running API, so none of them can fail on a
# compile error — the process under test was built from an older tree and answers
# perfectly well while `main` does not build. That is not hypothetical: a commit landed
# with three compile errors in `users` and all twelve suites still reported green,
# because a broken build and a stale-but-working process are indistinguishable from the
# outside. CI caught it only because CI builds.
#
# Set NEXORA_SKIP_COMPILE=1 to skip when iterating on the scripts themselves.
# ---------------------------------------------------------------------------
if [[ "${NEXORA_SKIP_COMPILE:-0}" != "1" ]]; then
  printf '%-24s ' "compile"
  if NEXORA_MVN_LOG=/tmp/nexora-verify-compile.log \
      bash "$REPO_ROOT/scripts/mvnq.sh" -pl platform,api,realtime,workers -am compile >/dev/null 2>&1; then
    printf '%sPASS%s  backend compiles\n\n' "$GREEN" "$RESET"
  else
    printf '%sFAIL%s  backend does not compile\n' "$RED" "$RESET"
    if [[ "${NEXORA_VERIFY_STATUS_ONLY:-0}" != 1 ]]; then
      grep -E '^\[ERROR\] /' /tmp/nexora-verify-compile.log \
        | sed "s|$REPO_ROOT/backend/||" | head -20 | sed 's/^/    /'
    fi
    printf '  full log: /tmp/nexora-verify-compile.log\n'
    printf '%sVerification stopped: the suites below would have passed against a stale process.%s\n' \
        "$RED" "$RESET"
    exit 1
  fi
fi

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
unreported_counts=0

run() {
  local name="$1"; shift
  local out="/tmp/nexora-verify-${name}.log"
  local summary
  printf '%-24s ' "$name"
  if "$@" >"$out" 2>&1; then
    # Schema/route inventory checks report an exit verdict, not assertion counts.
    # Every smoke suite reports exactly one canonical counter line; a clean exit
    # without evidence, a zero-test pass, or nonzero failures is not a pass.
    if [[ "$name" == schema || "$name" == routes ]]; then
      summary=ok
    else
      summary="$(grep -aE '^passed:' "$out" || true)"
      if [[ ! "$summary" =~ ^passed:\ [1-9][0-9]*\ +failed:\ 0$ ]]; then
        printf '%sFAIL%s  missing or invalid passing assertion summary; see %s\n' "$RED" "$RESET" "$out"
        names+=("$name"); results+=(FAIL); counts+=("see $out")
        overall=1
        unreported_counts=$((unreported_counts + 1))
        return
      fi
    fi
    printf '%sPASS%s  %s\n' "$GREEN" "$RESET" "$summary"
    names+=("$name"); results+=(PASS); counts+=("$summary")
  else
    printf '%sFAIL%s  see %s\n' "$RED" "$RESET" "$out"
    if [[ "${NEXORA_VERIFY_STATUS_ONLY:-0}" != 1 ]]; then
      grep -E '^  FAIL' "$out" | head -8 | sed 's/^/    /'
    elif [[ "$name" == discovery ]]; then
      # Only fixed-format numeric source-line identifiers may leave the private log.
      grep -aE '^NEXORA_ASSERTION_FAILURE: discovery:[1-9][0-9]{0,4}$' "$out" \
        | head -20 | sed 's/^/    /' || true
    fi
    names+=("$name"); results+=(FAIL)
    if [[ "$name" == schema || "$name" == routes ]]; then
      counts+=("see $out")
    else
      summary="$(grep -aE '^passed:' "$out" || true)"
      # Never manufacture failed counts from a nonzero exit. Count only a single
      # canonical numeric result with actual reported failures; otherwise mark
      # the aggregate incomplete. The exit verdict stays FAIL in either case.
      if [[ "$summary" =~ ^passed:\ (0|[1-9][0-9]{0,8})\ +failed:\ [1-9][0-9]{0,8}$ ]]; then
        counts+=("$summary")
      else
        counts+=("see $out")
        unreported_counts=$((unreported_counts + 1))
      fi
    fi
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
# Directly after auth, and before anything that grants a staff role. The suite grants ADMIN to its
# own account to prove the hardware-factor gate is real, and clears the principal cache to make the
# grant visible — so it must not be interleaved with another suite that is relying on a cached
# principal of its own.
run webauthn bash "$REPO_ROOT/scripts/smoke-webauthn.sh" "$BASE" "$APP_LOG"
# Phone numbers and phone sign-in. Reads codes from the `log` SMS provider or from the Twilio stand-in,
# so it runs in both configurations. Its accounts, numbers and rate-limit buckets are its own.
run phone   bash "$REPO_ROOT/scripts/smoke-phone.sh"   "$BASE" "$APP_LOG"
# Google and Apple need the API booted by scripts/run-api-providers.sh, which points both at
# scripts/dev/mock-oauth-provider.py on :18091. Without it neither provider is configured and
# there is nothing to verify, so the suite is skipped and says so (not a failure: an
# unconfigured provider is a supported state, reported as such by /meta/config).
if curl -s -o /dev/null -m 3 "${NEXORA_MOCK_OAUTH_URL:-http://127.0.0.1:18091}/google/jwks" \
    && grep -aq "Google sign-in is configured" "$APP_LOG" 2>/dev/null; then
  run oauth bash "$REPO_ROOT/scripts/smoke-oauth.sh" "$BASE" "$APP_LOG"
else
  printf '%s! oauth%s     skipped: API not in provider mode (scripts/run-api-providers.sh).\n' \
      "$YELLOW" "$RESET"
  # Hosted verification requires the synthetic OAuth provider, not a silently skipped suite.
  if [[ "${NEXORA_REQUIRE_OAUTH:-0}" == 1 ]]; then overall=1; fi
fi
run privacy bash "$REPO_ROOT/scripts/smoke-privacy.sh" "$BASE" "$APP_LOG"
run posts   bash "$REPO_ROOT/scripts/smoke-posts.sh"   "$BASE" "$APP_LOG"
# Directly after posts, because it proves its point by creating posts and counting them: a working
# dedupe and an ignored header both answer 201, so the only assertion that separates them is that the
# author's post count went up by one rather than two.
#
# Self-contained apart from Redis, where it leaves entries under `nexora:v1:idem:*`. Those are keyed
# by actor and this suite's accounts are its own, so no other suite can collide with them — but it is
# also why the keys embed $SUFFIX, so a repeat run within the 24-hour completed-entry TTL does not
# replay the previous run's responses.
run idempotency bash "$REPO_ROOT/scripts/smoke-idempotency.sh" "$BASE" "$APP_LOG"
run social  bash "$REPO_ROOT/scripts/smoke-social.sh"  "$BASE" "$APP_LOG"
run friends bash "$REPO_ROOT/scripts/smoke-friends.sh" "$BASE" "$APP_LOG"
# Directly after friends, because its last leg forms a friendship to prove that the profile gate
# rather than the endpoint decides what batch hydration returns — the same territory friends covers,
# and it reads better next to it.
#
# Self-contained: four accounts of its own, a block and a friendship confined to them, and a
# per-PID body file so it does not collide with a concurrent run the way the fixed-path suites do.
# The one piece of shared state it touches is the principal cache, which it clears rather than
# waits out.
run summaries bash "$REPO_ROOT/scripts/smoke-profile-summaries.sh" "$BASE" "$APP_LOG"
run feed    bash "$REPO_ROOT/scripts/smoke-feed.sh"    "$BASE" "$APP_LOG"
run notify  bash "$REPO_ROOT/scripts/smoke-notifications.sh" "$BASE" "$APP_LOG"
# Push and email delivery need the API booted by scripts/run-api-providers.sh (SMTP into Mailpit,
# FCM and APNs pointed at scripts/dev/mock-push-provider.py). In the default `log` configuration
# there is no provider to deliver to, so the suite is skipped and says so; it is not counted as a
# failure, because log mode is a supported configuration and not a missing dependency.
if curl -s -o /dev/null -m 3 "${NEXORA_MOCK_PUSH_URL:-http://127.0.0.1:18090}/requests" \
    && grep -aq "Push providers configured: \[FCM, APNS\]" "$APP_LOG" 2>/dev/null; then
  run delivery bash "$REPO_ROOT/scripts/smoke-delivery.sh" "$BASE" "$APP_LOG"
else
  printf '%s! delivery%s  skipped: API not in provider mode (scripts/run-api-providers.sh).\n' \
      "$YELLOW" "$RESET"
fi
# Communities here rather than later: it is fast (its only wait is the 1s outbox drain, for
# two notification assertions) and it touches nothing outside its own four fixture accounts.
#
# It does create two friendships, because a community invitation is gated by the recipient's
# WHO_CAN_MESSAGE and a stranger is correctly refused — so the suite establishes the graph
# edge it needs rather than relaxing a privacy default. Those edges are between its own
# accounts, so no other suite can see them.
#
# Before moderation deliberately, for the reason given below: moderation grants staff roles
# and clears the principal cache, which is the one suite that mutates shared state.
run communities bash "$REPO_ROOT/scripts/smoke-communities.sh" "$BASE" "$APP_LOG"

# Stories, pages and events after communities: each is self-contained in its own fixture accounts,
# and events forms one friendship of its own (an invitation is gated by the invitee's
# `privacy.events.who_can_invite`, so a stranger is correctly skipped and the suite establishes the
# edge rather than relaxing a default).
#
# Pages grants CREATOR to three of its own accounts and TRUST_SAFETY_ADMIN to a fourth, and clears
# the principal cache to make the grants visible. That is shared state, so it runs before moderation
# for the same reason communities does — but after communities, because a cache clear in the middle
# of a suite that is relying on a cached principal is exactly the interleaving that produced the
# unexplained 403s documented against moderation below.
run stories bash "$REPO_ROOT/scripts/smoke-stories.sh" "$BASE" "$APP_LOG"
run pages   bash "$REPO_ROOT/scripts/smoke-pages.sh"   "$BASE" "$APP_LOG"
# Directly after pages, because it builds on the same role model and its most important assertions are
# about what a page post does NOT contain. Kept separate from smoke-pages.sh rather than appended to it:
# that script is about a page's own lifecycle and roster, this one is about `posts` — and the two would
# otherwise share a fixture, so a failure in either would make the other unreadable.
run page-posts bash "$REPO_ROOT/scripts/smoke-page-posts.sh" "$BASE" "$APP_LOG"
run events  bash "$REPO_ROOT/scripts/smoke-events.sh"  "$BASE" "$APP_LOG"

# Media and search last: both wait for real background workers rather than asserting
# against a stub, so each takes tens of seconds. A slow suite should not delay the
# feedback from the eight that take two.
run media   bash "$REPO_ROOT/scripts/smoke-media.sh"   "$BASE" "$APP_LOG"
run search  bash "$REPO_ROOT/scripts/smoke-search.sh"  "$BASE" "$APP_LOG"

# Discovery after media and search, and that ordering is load-bearing twice over.
#
# It waits for the media processing worker to take an asset to READY, so it belongs with the two
# slow suites rather than ahead of the fast ones. And it reads `/search/trending`, whose contents are
# produced by a worker on a fifteen-minute schedule with no HTTP trigger — so the suite asserts the
# envelope and the freshness semantics rather than the content, and running it near search keeps that
# reasoning next to the suite that owns the search budget.
run discovery bash "$REPO_ROOT/scripts/smoke-discovery.sh" "$BASE" "$APP_LOG"
# Export is the slowest suite in the file and is deliberately not first.
#
# It creates two accounts, waits for DataExportWorker to produce a real ZIP for each,
# downloads both through signed URLs and unpacks them. Two worker round trips at a one-minute
# fixed delay, so it is minutes rather than seconds — and there is no way to shorten it that
# does not amount to asserting against something other than the archive.
#
# It runs after media and search because it exports the tables those two write. That is not a
# dependency it relies on (its assertions are all about its own fixtures) but a leftover-heavy
# database makes its datasets non-trivial, which is the state worth exercising.
run export  bash "$REPO_ROOT/scripts/smoke-export.sh"  "$BASE" "$APP_LOG"
# Deletion request, session revocation and grace-period cancel. Full erasure is a
# 30-day saga and is covered by the erasure unit tests rather than waited out here.
run deletion bash "$REPO_ROOT/scripts/smoke-deletion.sh" "$BASE" "$APP_LOG"
# Moderation before messaging, and the order is load-bearing in both directions.
#
# It grants staff roles directly in the database and clears the principal cache to make
# them visible, which is the one suite that mutates something outside its own fixtures —
# so it must not run before the suites whose accounts it could disturb.
#
# It also claims a case from the shared SEV_HIGH queue and then asserts on the post *it*
# created and the standing of *its own* author. Any suite that files a report of comparable
# severity before it puts a competing case in that queue. `smoke-moderation.sh` now claims
# in a bounded loop until it finds its own case, which is necessary and — measured — not
# sufficient: with `smoke-messaging.sh` running first, the suite claimed the correct case
# and still failed eight assertions about the author's strike and standing. Standalone, and
# twice consecutively, it passes; only the full run reproduces it. That residual is not
# root-caused and is tracked in TODO.md, so messaging runs after it rather than before
# while the interaction is understood.
run moderation bash "$REPO_ROOT/scripts/smoke-moderation.sh" "$BASE" "$APP_LOG"
run messaging bash "$REPO_ROOT/scripts/smoke-messaging.sh" "$BASE" "$APP_LOG"
# Realtime after messaging, because it asserts on messaging's write path and there is no
# reason to debug a gateway failure that is really a messaging failure.
#
# It needs a SECOND PROCESS: the gateway on :8081, started by scripts/run-realtime.sh. That
# is not optional and it is not mocked — the property being verified is that a REST send on
# the api pod reaches a socket on the gateway pod, which is meaningless in one process. The
# suite refuses to run and says so if the gateway is absent, rather than skipping quietly.
if curl -s -o /dev/null -m 3 "${NEXORA_WS_HTTP:-http://localhost:8081}/actuator/health"; then
  run realtime bash "$REPO_ROOT/scripts/smoke-realtime.sh" "$BASE" "$APP_LOG"
else
  printf '%s! realtime%s  skipped: no gateway on %s. Start scripts/run-realtime.sh.\n' \
      "$YELLOW" "$RESET" "${NEXORA_WS_HTTP:-http://localhost:8081}"
  # Counted as a failure of the run rather than silently passed. A suite that is skipped
  # because its dependency is missing has verified nothing, and a green summary that
  # excluded it would be the exact dishonesty this script exists to avoid.
  overall=1
fi
# Last, and the position is load-bearing. This suite tampers with `security_audit_event` — with the
# append-only trigger briefly disabled, which is the only way to test that the hash chain detects
# what it exists to detect — and it verifies the chain over a two-minute window. Another suite
# writing an audit row inside that window would land in the middle of the walk. It restores every
# row it alters and re-enables the trigger, and asserts both.
run admin   bash "$REPO_ROOT/scripts/smoke-admin.sh"   "$BASE" "$APP_LOG"
# Growth surfaces: polls, hashtags, graph paging, invites, staff moderation browse, transparency
# reports and export notifications. Last, because it grants staff roles to its own accounts.
run growth  bash "$REPO_ROOT/scripts/smoke-growth.sh"  "$BASE" "$APP_LOG"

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

if [[ "$unreported_counts" -gt 0 ]]; then
  printf 'suites with unreported assertion counts: %d\n' "$unreported_counts"
fi

if [[ "$overall" -eq 0 ]]; then
  printf '%sAll suites passed.%s\n' "$GREEN" "$RESET"
else
  printf '%sOne or more suites failed.%s\n' "$RED" "$RESET"
fi
exit "$overall"
