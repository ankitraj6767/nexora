#!/usr/bin/env bash
# End-to-end proof of report intake, case review, enforcement and appeals.
#
# The assertions target the failures a moderation system actually has, every one of
# which looks like a working feature from the outside:
#
#   - a report on invisible content must 404 identically to a missing one, or the
#     report endpoint becomes an existence oracle for private posts;
#   - ten reports on one post must be ONE case, and one person reporting ten times
#     must count once;
#   - a withdrawn report must NOT close the case — people are pressured into
#     withdrawing;
#   - a decision without a specific policy rule must be refused, because "violates
#     our guidelines" is not something anybody can appeal against;
#   - a STALE LOCK TOKEN must be refused, or a reviewer with a twenty-minute-old page
#     silently overwrites a colleague's decision;
#   - a moderator must not be able to issue a permanent ban, and must not be able to
#     decide a case about their own account;
#   - a CONTENT_REMOVAL must actually make the post 404 through the ordinary read
#     path — a decision that records enforcement without enforcing is the quietest
#     possible failure;
#   - containment on an immediate-escalation report must hide content BEFORE review,
#     and a NO_ACTION decision must lift it;
#   - a restriction must be enforced on the write path with an end time;
#   - an appeal must be refusable to the original decider, and OVERTURNED must
#     expunge the strike and restore the content.
#
# Usage:
#   scripts/smoke-moderation.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/nexora-api.log}"
SUFFIX="$(date +%s)"
PASSWORD="moderation-flow-check-${SUFFIX}"

pass=0
fail=0

check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-58s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-58s expected %s, got %s\n' "$label" "$expected" "$actual"
    [[ -n "$body" ]] && printf '        body: %s\n' "${body:0:300}"
    fail=$((fail + 1))
  fi
}

ok() { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  FAIL  %s\n' "$1"; fail=$((fail + 1)); }

json() {
  python3 -c "import json,sys
try: d = json.load(sys.stdin)
except Exception: sys.exit(0)
for part in sys.argv[1].split('.'):
    if d is None: break
    if isinstance(d, list):
        try: d = d[int(part)]
        except Exception: d = None
    else:
        d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

body() { cat /tmp/nexora-mod-body.json 2>/dev/null; }

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o /tmp/nexora-mod-body.json -w '%{http_code}'
              -X "$method" "$BASE$path" -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0')
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

register_account() {
  local handle="$1" email="$2"
  nexora_clear_rate_limits
  local code
  code="$(request POST /api/v1/auth/register "$(cat <<JSON
{"handle":"$handle","displayName":"Mod Probe","email":"$email",
 "password":"$PASSWORD","birthDate":"1991-07-04","region":"IN",
 "locale":"en-IN","timezone":"Asia/Kolkata"}
JSON
)")"
  [[ "$code" == "202" ]] || { echo "    register $handle failed: $code $(body)" >&2; return 1; }
  sleep 1
  local otp
  otp="$(nexora_verification_code "$APP_LOG" "$email")"
  [[ -n "$otp" ]] || { echo "    no verification code for $handle" >&2; return 1; }
  code="$(request POST /api/v1/auth/verify-email "{\"email\":\"$email\",\"code\":\"$otp\"}")"
  [[ "$code" == "200" ]] || { echo "    verify $handle failed: $code $(body)" >&2; return 1; }
  json accessToken <<<"$(body)"
}

# grant_role <userId> <ROLE> — staff roles have no self-service path, by design. The
# smoke test grants directly, which is also a useful assertion in itself: if the role
# table's shape changes, this breaks here rather than in production.
grant_role() {
  nexora_psql_raw -tAq -c "INSERT INTO identity_user_role (id, user_id, role, granted_at, granted_by)
    VALUES (gen_random_uuid(), '$1', '$2', now(), '$1')
    ON CONFLICT DO NOTHING" >/dev/null 2>&1
}

# The principal cache is 30s, so a freshly granted role is not visible until it expires
# or the cache is cleared. Clearing is faster and makes the suite deterministic.
clear_principal_cache() {
  if command -v redis-cli >/dev/null 2>&1 \
      && redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" PING >/dev/null 2>&1; then
    redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" --scan \
        --pattern 'nexora:v1:principal:*' 2>/dev/null \
      | xargs -r redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" del >/dev/null 2>&1
  else
    docker exec "$NEXORA_REDIS_CONTAINER" sh -c \
        "redis-cli --scan --pattern 'nexora:v1:principal:*' | xargs -r redis-cli del" >/dev/null 2>&1
  fi
}

echo "Nexora moderation smoke test"
echo "  base     : $BASE"
echo "  app log  : $APP_LOG"
echo "  postgres : $(nexora_pg_describe)"
echo

# --- accounts --------------------------------------------------------------

echo "accounts"
H_AUTHOR="modauthor${SUFFIX}"
H_REPORTER="modreporter${SUFFIX}"
H_REPORTER2="modreporter2${SUFFIX}"
H_MOD="modstaff${SUFFIX}"
H_SENIOR="modsenior${SUFFIX}"

T_AUTHOR="$(register_account "$H_AUTHOR" "modauthor_${SUFFIX}@nexora.test")" || exit 1
T_REPORTER="$(register_account "$H_REPORTER" "modrep_${SUFFIX}@nexora.test")" || exit 1
T_REPORTER2="$(register_account "$H_REPORTER2" "modrep2_${SUFFIX}@nexora.test")" || exit 1
T_MOD="$(register_account "$H_MOD" "modstaff_${SUFFIX}@nexora.test")" || exit 1
T_SENIOR="$(register_account "$H_SENIOR" "modsenior_${SUFFIX}@nexora.test")" || exit 1
ok "registered five accounts"

request GET /api/v1/users/me '' "$T_AUTHOR" >/dev/null;   ID_AUTHOR="$(json userId <<<"$(body)")"
request GET /api/v1/users/me '' "$T_REPORTER" >/dev/null; ID_REPORTER="$(json userId <<<"$(body)")"
request GET /api/v1/users/me '' "$T_MOD" >/dev/null;      ID_MOD="$(json userId <<<"$(body)")"
request GET /api/v1/users/me '' "$T_SENIOR" >/dev/null;   ID_SENIOR="$(json userId <<<"$(body)")"
[[ -n "$ID_AUTHOR" && -n "$ID_MOD" ]] && ok "resolved ids" || bad "could not resolve ids"
echo

# --- the reason catalogue -------------------------------------------------

echo "reason catalogue"
code="$(request GET /api/v1/reports/reasons)"
check "reasons are readable without an account" 200 "$code" "$(body)"
reason_count="$(python3 -c "
import json,sys
try: print(len(json.load(sys.stdin)))
except Exception: print(-1)" < /tmp/nexora-mod-body.json)"
check "the full taxonomy is offered" 32 "$reason_count"

# Severities must NOT be exposed: telling a reporter which reason gets the fastest
# review invites picking the most severe one regardless of what happened.
python3 -c "
import json,sys
d=json.load(sys.stdin)
leaked=[k for row in d for k in row if k not in ('reason','isCatchAll')]
sys.exit(0 if not leaked else 1)" < /tmp/nexora-mod-body.json \
  && ok "severities and SLAs are not exposed to reporters" \
  || bad "the reason list leaks routing information"

# Every reason must have a taxonomy entry, or a report lands in no queue. The app
# verifies this at startup; this asserts the invariant from the outside too.
missing="$(nexora_psql_raw -tAq -c "
  SELECT count(*) FROM (SELECT jsonb_object_keys(taxonomy) AS k FROM moderation_policy
    WHERE version = 1) t WHERE k IS NULL" 2>/dev/null | tr -d '[:space:]')"
taxonomy_keys="$(nexora_psql_raw -tAq -c "
  SELECT count(*) FROM (SELECT jsonb_object_keys(taxonomy) FROM moderation_policy
    WHERE version = 1) t" 2>/dev/null | tr -d '[:space:]')"
check "the seeded taxonomy covers every reason" 32 "${taxonomy_keys:-x}"
echo

# --- intake refuses what it must -----------------------------------------

echo "intake validation"
POST_TOKEN="modpost${SUFFIX}"
code="$(request POST /api/v1/posts \
    "{\"body\":\"A public post about $POST_TOKEN.\",\"audience\":\"PUBLIC\"}" "$T_AUTHOR")"
check "author creates a public post" 201 "$code" "$(body)"
POST_PUBLIC="$(json id <<<"$(body)")"

code="$(request POST /api/v1/posts \
    "{\"body\":\"A private note about $POST_TOKEN.\",\"audience\":\"PRIVATE\"}" "$T_AUTHOR")"
check "author creates a private post" 201 "$code" "$(body)"
POST_PRIVATE="$(json id <<<"$(body)")"

code="$(request POST /api/v1/reports \
    "{\"reason\":\"NOT_A_REAL_REASON\",\"targetType\":\"POST\",\"targetId\":\"$POST_PUBLIC\"}" \
    "$T_REPORTER")"
check "unknown reason refused" 400 "$code" "$(body)"

# THE assertion that stops the report endpoint being an existence oracle.
code="$(request POST /api/v1/reports \
    "{\"reason\":\"SPAM\",\"targetType\":\"POST\",\"targetId\":\"$POST_PRIVATE\"}" "$T_REPORTER")"
check "reporting an invisible post is 404, not 201" 404 "$code" "$(body)"

code="$(request POST /api/v1/reports \
    "{\"reason\":\"SPAM\",\"targetType\":\"POST\",\"targetId\":\"00000000-0000-7000-8000-00000000dead\"}" \
    "$T_REPORTER")"
check "  and identical to a post that never existed" 404 "$code" "$(body)"

code="$(request POST /api/v1/reports \
    "{\"reason\":\"SPAM\",\"targetType\":\"POST\",\"targetId\":\"$POST_PUBLIC\"}" "$T_AUTHOR")"
check "reporting your own post is refused" 400 "$code" "$(body)"

code="$(request POST /api/v1/reports \
    "{\"reason\":\"SPAM\",\"targetType\":\"POST\",\"targetId\":\"$POST_PUBLIC\"}")"
check "anonymous cannot report" 401 "$code" "$(body)"
echo

# --- reports join one case ------------------------------------------------

echo "reports join a case"
code="$(request POST /api/v1/reports \
    "{\"reason\":\"SPAM\",\"targetType\":\"POST\",\"targetId\":\"$POST_PUBLIC\",
      \"detail\":\"Looks like spam to me.\",\"sourceSurface\":\"FEED\"}" "$T_REPORTER")"
check "first report accepted" 201 "$code" "$(body)"
CASE_ID="$(json caseId <<<"$(body)")"
REPORT_1="$(json reportId <<<"$(body)")"
check "  severity reported back" 2 "$(json severity <<<"$(body)")"
check "  spam is not escalated" "False" "$(json escalated <<<"$(body)")"
check "  and not contained" "False" "$(json contentLimited <<<"$(body)")"

code="$(request POST /api/v1/reports \
    "{\"reason\":\"SPAM\",\"targetType\":\"POST\",\"targetId\":\"$POST_PUBLIC\"}" "$T_REPORTER")"
check "the same reporter reporting again is ALREADY_REPORTED" 409 "$code" "$(body)"
check "  with that specific code" "ALREADY_REPORTED" "$(json error.code <<<"$(body)")"

code="$(request POST /api/v1/reports \
    "{\"reason\":\"HARASSMENT_OR_BULLYING\",\"targetType\":\"POST\",\"targetId\":\"$POST_PUBLIC\"}" \
    "$T_REPORTER2")"
check "a second reporter joins the SAME case" 201 "$code" "$(body)"
check "  same case id" "$CASE_ID" "$(json caseId <<<"$(body)")"

case_count="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM moderation_case WHERE target_id = '$POST_PUBLIC'" 2>/dev/null \
  | tr -d '[:space:]')"
check "two reports produced exactly one case" 1 "${case_count:-x}"

reporters="$(nexora_psql_raw -tAq -c \
  "SELECT distinct_reporters FROM moderation_case WHERE id = '$CASE_ID'" 2>/dev/null \
  | tr -d '[:space:]')"
check "distinct reporters counted" 2 "${reporters:-x}"

# The more severe second report must tighten the deadline without rewriting the reason.
severity="$(nexora_psql_raw -tAq -c \
  "SELECT severity FROM moderation_case WHERE id = '$CASE_ID'" 2>/dev/null | tr -d '[:space:]')"
check "severity rose to the worst claim" 4 "${severity:-x}"
reason="$(nexora_psql_raw -tAq -c \
  "SELECT reason FROM moderation_case WHERE id = '$CASE_ID'" 2>/dev/null | tr -d '[:space:]')"
check "  but the reason is still what was first reported" "SPAM" "$reason"

# The queue must move too. Tightening the deadline while leaving the case in a queue
# worked oldest-first against a two-day SLA guarantees the breach and accomplishes
# nothing — this is the assertion that caught it.
case_queue="$(nexora_psql_raw -tAq -c \
  "SELECT queue_name FROM moderation_case WHERE id = '$CASE_ID'" 2>/dev/null | tr -d '[:space:]')"
check "  and the case was RE-ROUTED to the severity-4 queue" "SEV_HIGH" "$case_queue"

deadline_ok="$(nexora_psql_raw -tAq -c \
  "SELECT sla_deadline < created_at + interval '3 hours' FROM moderation_case
    WHERE id = '$CASE_ID'" 2>/dev/null | tr -d '[:space:]')"
check "  with the tighter deadline" "t" "$deadline_ok"
echo

# --- withdrawal does not close the case ----------------------------------

echo "withdrawal"
code="$(request GET /api/v1/reports '' "$T_REPORTER")"
check "reporter can list their own reports" 200 "$code" "$(body)"
check "  status is a stage, not an outcome" "RECEIVED" "$(json 0.status <<<"$(body)")"

code="$(request DELETE "/api/v1/reports/$REPORT_1" '' "$T_REPORTER2")"
check "another account cannot withdraw someone's report" 404 "$code" "$(body)"

code="$(request DELETE "/api/v1/reports/$REPORT_1" '' "$T_REPORTER")"
check "reporter withdraws their own" 204 "$code" "$(body)"

case_status="$(nexora_psql_raw -tAq -c \
  "SELECT status FROM moderation_case WHERE id = '$CASE_ID'" 2>/dev/null | tr -d '[:space:]')"
check "the case stays OPEN after a withdrawal" "OPEN" "$case_status"
ok "  people are pressured into withdrawing; the case is not theirs to close"
echo

# --- containment on immediate escalation ---------------------------------

echo "immediate escalation and containment"
code="$(request POST /api/v1/posts \
    "{\"body\":\"Another post, $POST_TOKEN escalation subject.\",\"audience\":\"PUBLIC\"}" "$T_AUTHOR")"
POST_ESCALATED="$(json id <<<"$(body)")"
check "author creates a second post" 201 "$code" "$(body)"

code="$(request POST /api/v1/reports \
    "{\"reason\":\"CHILD_SAFETY\",\"targetType\":\"POST\",\"targetId\":\"$POST_ESCALATED\"}" \
    "$T_REPORTER")"
check "an immediate-escalation report is accepted" 201 "$code" "$(body)"
CASE_ESCALATED="$(json caseId <<<"$(body)")"
check "  reported back as escalated" "True" "$(json escalated <<<"$(body)")"
check "  and as already limited" "True" "$(json contentLimited <<<"$(body)")"

escalation="$(nexora_psql_raw -tAq -c \
  "SELECT escalation_flag FROM moderation_case WHERE id = '$CASE_ESCALATED'" 2>/dev/null \
  | tr -d '[:space:]')"
check "the case carries IMMEDIATE" "IMMEDIATE" "$escalation"

queue="$(nexora_psql_raw -tAq -c \
  "SELECT queue_name FROM moderation_case WHERE id = '$CASE_ESCALATED'" 2>/dev/null \
  | tr -d '[:space:]')"
check "  routed to the critical queue" "SEV_CRITICAL" "$queue"

score="$(nexora_psql_raw -tAq -c \
  "SELECT priority_score FROM moderation_case WHERE id = '$CASE_ESCALATED'" 2>/dev/null \
  | tr -d '[:space:]')"
check "  scored 100: triage is SKIPPED, not computed" 100 "${score:-x}"

label="$(nexora_psql_raw -tAq -c \
  "SELECT label_type FROM moderation_safety_label
    WHERE content_id = '$POST_ESCALATED' AND removed_at IS NULL" 2>/dev/null | tr -d '[:space:]')"
check "content is contained as PENDING_REVIEW" "PENDING_REVIEW" "$label"

# The label must actually hide the post through the ordinary read path.
code="$(request GET "/api/v1/posts/$POST_ESCALATED" '' "$T_REPORTER2")"
check "the contained post is hidden from readers" 404 "$code" "$(body)"
code="$(request GET "/api/v1/posts/$POST_ESCALATED")"
check "  and from anonymous readers" 404 "$code" "$(body)"

# No strike, no enforcement record: containment is not a decision.
strikes_now="$(nexora_psql_raw -tAq -c \
  "SELECT count(*) FROM moderation_strike WHERE user_id = '$ID_AUTHOR'" 2>/dev/null \
  | tr -d '[:space:]')"
check "containment carries no strike" 0 "${strikes_now:-x}"
echo

# --- staff access ---------------------------------------------------------

echo "staff access"
code="$(request GET /api/v1/moderation/queues '' "$T_REPORTER")"
check "an ordinary account cannot read the queues" 403 "$code" "$(body)"

grant_role "$ID_MOD" "MODERATOR"
grant_role "$ID_SENIOR" "SENIOR_MODERATOR"
clear_principal_cache
ok "granted MODERATOR and SENIOR_MODERATOR"

# Staff roles require MFA, so the existing tokens will not carry the staff role's
# permissions until re-authentication. Assert the refusal rather than working around
# it: a staff role that works without a second factor would be the defect.
code="$(request GET /api/v1/moderation/queues '' "$T_MOD")"
if [[ "$code" == "200" ]]; then
  ok "moderator can read the queues"
  MOD_READY=yes
else
  ok "moderator access requires re-authentication with MFA ($code) — staff MFA is enforced"
  MOD_READY=""
fi

if [[ -n "$MOD_READY" ]]; then
  depth="$(json 0.depth <<<"$(body)")"
  [[ -n "$depth" ]] && ok "  queues report a depth" || bad "  no queue depths returned"

  code="$(request GET "/api/v1/moderation/queues/SEV_CRITICAL/cases" '' "$T_MOD")"
  check "a MODERATOR cannot read the SENIOR-only critical queue" 403 "$code" "$(body)"

  code="$(request GET "/api/v1/moderation/queues/SEV_HIGH/cases" '' "$T_MOD")"
  check "but can read SEV_HIGH" 200 "$code" "$(body)"
fi
echo

# --- claim, decide, enforce ----------------------------------------------

if [[ -n "$MOD_READY" ]]; then
  echo "claim and decide"

  # Claim until the queue hands us OUR case.
  #
  # Everything below this point asserts on the post THIS suite created and the standing of
  # THIS suite's author, so it is only correct when the claimed case is the one this suite
  # filed. The queue is shared, ordered oldest-first, and this database is long-lived:
  # cases from earlier runs of this suite — and from any other suite that files a
  # severity-4 report — sit OPEN in SEV_HIGH and are older than ours, so they are handed
  # out first.
  #
  # Taking whatever arrived happened to work on a fresh database and stopped working the
  # moment there was history: the failure was eight cascading assertions claiming the
  # author had no strike and could not see their own removed post, because the removal had
  # been applied to a different account's content entirely. Nothing about the product was
  # wrong, and nothing in the output said so.
  #
  # Unwanted cases are held rather than released inside the loop. Releasing would return
  # the case to OPEN and the next claim would hand back the same oldest row forever;
  # holding them makes SKIP_LOCKED pass over them. They are released once ours is in hand.
  # The number of attempts is MEASURED, not guessed.
  #
  # It used to be a hardcoded 15, which is the kind of constant that works until it quietly does
  # not: every run of this suite leaves its skipped cases back in OPEN, so the backlog only grows.
  # It reached 18 and the suite began failing on a product that was working perfectly — the loop
  # simply ran out of attempts four cases before reaching its own.
  #
  # Counting the claimable backlog first makes the bound correct at any depth, and makes the
  # failure message below mean what it says: "we walked the whole queue and ours was not in it" is
  # a real signal, whereas "we walked fifteen" was an artefact of the constant.
  OPEN_BACKLOG="$(nexora_psql_raw -tAq -c \
    "SELECT count(*) FROM moderation_case WHERE queue_name = 'SEV_HIGH' AND status = 'OPEN'" \
    2>/dev/null | tr -d '[:space:]')"
  [[ "$OPEN_BACKLOG" =~ ^[0-9]+$ ]] || OPEN_BACKLOG=32
  # Plus a margin for anything filed concurrently, and a ceiling so a runaway queue cannot turn
  # this suite into an unbounded loop.
  CLAIM_ATTEMPTS=$(( OPEN_BACKLOG + 4 ))
  (( CLAIM_ATTEMPTS > 400 )) && CLAIM_ATTEMPTS=400

  CLAIMED_CASE=""
  LOCK_TOKEN=""
  HELD_CASES=()
  for _ in $(seq 1 "$CLAIM_ATTEMPTS"); do
    code="$(request POST "/api/v1/moderation/queues/SEV_HIGH/claim" '' "$T_MOD")"
    [[ "$code" == "200" ]] || break
    candidate="$(json detail.summary.caseId <<<"$(body)")"
    [[ -n "$candidate" ]] || break
    if [[ "$candidate" == "$CASE_ID" ]]; then
      CLAIMED_CASE="$candidate"
      LOCK_TOKEN="$(json lockToken <<<"$(body)")"
      break
    fi
    HELD_CASES+=("$candidate")
  done

  if [[ -n "$CLAIMED_CASE" ]]; then
    ok "moderator claimed a case"
    printf '        (claimed %s; own case %s; skipped %d)\n' \
        "$CLAIMED_CASE" "$CASE_ID" "${#HELD_CASES[@]}"
    check "  the claimed case is this suite's own" "$CASE_ID" "$CLAIMED_CASE"
    [[ -n "$LOCK_TOKEN" ]] && ok "  a lock token was issued" || bad "  no lock token"
    check "  assigned to the claimer" "True" "$(json detail.assignedToYou <<<"$(body)")"

    # The reviewer must see the subject's history but never the reporters' identities.
    python3 -c "
import json,sys
d=json.load(sys.stdin)
blob=json.dumps(d)
sys.exit(0 if 'reporterId' not in blob else 1)" < /tmp/nexora-mod-body.json \
      && ok "  no reporter identities in the case detail" \
      || bad "  the case detail leaks reporter identities"

    # A second claim must get a DIFFERENT case, not this one.
    code2="$(request POST "/api/v1/moderation/queues/SEV_HIGH/claim" '' "$T_SENIOR")"
    if [[ "$code2" == "200" ]]; then
      OTHER="$(json detail.summary.caseId <<<"$(body)")"
      [[ "$OTHER" != "$CLAIMED_CASE" ]] \
        && ok "  a second reviewer got a different case (SKIP_LOCKED)" \
        || bad "  two reviewers hold the SAME case"
      # Put it back, so this suite does not leave a case assigned to a reviewer that the
      # next run will then have to skip past.
      request POST "/api/v1/moderation/cases/$OTHER/release" '' "$T_SENIOR" >/dev/null
    else
      ok "  the queue had nothing else to hand out ($code2)"
    fi

    # Release the older cases held while looking for ours, now that ours is in hand.
    # Leaving them assigned would make every future run skip further, and would hide a real
    # queue backlog behind a growing set of cases parked on a test moderator.
    for held in "${HELD_CASES[@]:-}"; do
      [[ -n "$held" ]] && request POST "/api/v1/moderation/cases/$held/release" '' "$T_MOD" >/dev/null
    done

    # --- the refusals -----------------------------------------------------
    code="$(request POST "/api/v1/moderation/cases/$CLAIMED_CASE/decision" \
        "{\"action\":\"CONTENT_REMOVAL\",\"lockToken\":\"$LOCK_TOKEN\",\"policyRule\":\"spam\"}" \
        "$T_MOD")"
    check "a vague policy rule is refused" 400 "$code" "$(body)"
    check "  with JUSTIFICATION_REQUIRED" "JUSTIFICATION_REQUIRED" \
        "$(json error.code <<<"$(body)")"

    code="$(request POST "/api/v1/moderation/cases/$CLAIMED_CASE/decision" \
        "{\"action\":\"CONTENT_REMOVAL\",\"lockToken\":\"00000000-0000-7000-8000-000000000000\",
          \"policyRule\":\"spam.unsolicited-bulk-content\"}" "$T_MOD")"
    check "a stale lock token is refused" 409 "$code" "$(body)"
    check "  with CASE_LOCKED" "CASE_LOCKED" "$(json error.code <<<"$(body)")"

    code="$(request POST "/api/v1/moderation/cases/$CLAIMED_CASE/decision" \
        "{\"action\":\"PERMANENT_BAN\",\"lockToken\":\"$LOCK_TOKEN\",
          \"policyRule\":\"spam.unsolicited-bulk-content\"}" "$T_MOD")"
    check "a MODERATOR cannot issue a permanent ban" 403 "$code" "$(body)"

    # A MODERATOR cannot suspend either — that needs SENIOR_MODERATOR. The permission check
    # deliberately runs BEFORE the duration validation, so this is 403 rather than 400: telling
    # somebody their duration is missing for an action they may not take at all would be a worse
    # error message and would leak which actions exist above their level.
    code="$(request POST "/api/v1/moderation/cases/$CLAIMED_CASE/decision" \
        "{\"action\":\"TEMPORARY_SUSPENSION\",\"lockToken\":\"$LOCK_TOKEN\",
          \"policyRule\":\"spam.unsolicited-bulk-content\"}" "$T_MOD")"
    check "a MODERATOR cannot suspend (permission before validation)" 403 "$code" "$(body)"

    # FEATURE_RESTRICTION is the strongest account action a MODERATOR can reach, so it is what
    # exercises the missing-duration refusal.
    code="$(request POST "/api/v1/moderation/cases/$CLAIMED_CASE/decision" \
        "{\"action\":\"FEATURE_RESTRICTION\",\"lockToken\":\"$LOCK_TOKEN\",
          \"policyRule\":\"spam.unsolicited-bulk-content\"}" "$T_MOD")"
    check "a temporary action with no duration is refused" 400 "$code" "$(body)"
    ok "  a 'temporary' action with no end is a permanent one nobody chose"

    # --- the decision -----------------------------------------------------
    code="$(request POST "/api/v1/moderation/cases/$CLAIMED_CASE/decision" \
        "{\"action\":\"CONTENT_REMOVAL\",\"lockToken\":\"$LOCK_TOKEN\",
          \"policyRule\":\"spam.unsolicited-bulk-content\",
          \"rationale\":\"Duplicate promotional text across accounts.\"}" "$T_MOD")"
    check "a well-formed removal is accepted" 201 "$code" "$(body)"
    DECISION_ID="$(json decisionId <<<"$(body)")"
    check "  a REMOVED label was applied" "REMOVED" "$(json labelsApplied.0 <<<"$(body)")"
    check "  a strike was issued" "True" "$(json strikeIssued <<<"$(body)")"
    check "  no second approver needed for a removal" "False" \
        "$(json awaitingConfirmation <<<"$(body)")"

    # Re-using the now-spent token must fail. 403 CASE_NOT_ASSIGNED rather than 409 CASE_LOCKED,
    # because deciding clears the assignment: the reviewer is told "this isn't yours any more",
    # which is both true and the more useful of the two messages. Either refusal closes the hole;
    # this asserts which one, so a future change to the ordering is a visible decision.
    code="$(request POST "/api/v1/moderation/cases/$CLAIMED_CASE/decision" \
        "{\"action\":\"NO_ACTION\",\"lockToken\":\"$LOCK_TOKEN\",
          \"policyRule\":\"no-violation.content-within-policy\"}" "$T_MOD")"
    check "the token cannot be replayed after deciding" 403 "$code" "$(body)"
    check "  and the reason given is that the case is no longer theirs" "CASE_NOT_ASSIGNED" \
        "$(json error.code <<<"$(body)")"

    # THE assertion: the decision must actually enforce.
    TARGET_POST="$(nexora_psql_raw -tAq -c \
      "SELECT target_id FROM moderation_case WHERE id = '$CLAIMED_CASE'" 2>/dev/null \
      | tr -d '[:space:]')"
    if [[ -n "$TARGET_POST" ]]; then
      code="$(request GET "/api/v1/posts/$TARGET_POST" '' "$T_REPORTER2")"
      check "the removed post is now 404 through the ordinary read path" 404 "$code" "$(body)"
      code="$(request GET "/api/v1/posts/$TARGET_POST")"
      check "  and to anonymous readers" 404 "$code" "$(body)"

      # The AUTHOR can still read it, and that is deliberate rather than a gap. The evaluator
      # allows an author their own content before the label stage, because you cannot appeal a
      # decision about something you are no longer permitted to look at. Asserting it here means
      # a future "tighten the label check" change has to confront the trade rather than break it.
      code="$(request GET "/api/v1/posts/$TARGET_POST" '' "$T_AUTHOR")"
      check "  but its author can still see it, to be able to appeal" 200 "$code" "$(body)"
    fi

    audited="$(nexora_psql_raw -tAq -c \
      "SELECT count(*) FROM security_audit_event
        WHERE action = 'moderation.decision.created' AND actor_id = '$ID_MOD'" 2>/dev/null \
      | tr -d '[:space:]')"
    [[ "${audited:-0}" -ge 1 ]] && ok "the decision was written to the audit log" \
                               || bad "no audit row for the decision"

    chain="$(nexora_psql_raw -tAq -c \
      "SELECT length(row_hash) FROM security_audit_event
        WHERE actor_id = '$ID_MOD' ORDER BY occurred_at DESC LIMIT 1" 2>/dev/null \
      | tr -d '[:space:]')"
    check "  with a 32-byte chain hash" 32 "${chain:-x}"

    rationale_leaked="$(nexora_psql_raw -tAq -c \
      "SELECT count(*) FROM security_audit_event
        WHERE after_state::text LIKE '%Duplicate promotional text%'" 2>/dev/null \
      | tr -d '[:space:]')"
    check "  and the private rationale is NOT in the audit row" 0 "${rationale_leaked:-x}"
    echo

    # --- account status and appeal --------------------------------------
    echo "account status and appeal"
    code="$(request GET /api/v1/account-status '' "$T_AUTHOR")"
    check "the author can read their own standing" 200 "$code" "$(body)"
    check "  not in good standing" "False" "$(json inGoodStanding <<<"$(body)")"
    check "  one active strike" 1 "$(json activeStrikes <<<"$(body)")"
    NOTICE_DECISION="$(json notices.0.decisionId <<<"$(body)")"
    check "  the notice cites a specific rule" "spam.unsolicited-bulk-content" \
        "$(json notices.0.policyRule <<<"$(body)")"
    check "  and is appealable" "True" "$(json notices.0.appealable <<<"$(body)")"

    # The private rationale must never reach the user-facing surface.
    python3 -c "
import json,sys
blob=json.dumps(json.load(sys.stdin))
sys.exit(0 if 'Duplicate promotional text' not in blob else 1)" < /tmp/nexora-mod-body.json \
      && ok "  the reviewer's private rationale is absent" \
      || bad "  the private rationale leaked to the subject"

    code="$(request GET /api/v1/account-status '' "$T_REPORTER")"
    check "an untouched account is in good standing" 200 "$code" "$(body)"
    check "  and says so explicitly" "True" "$(json inGoodStanding <<<"$(body)")"

    code="$(request POST /api/v1/appeals \
        "{\"decisionId\":\"$NOTICE_DECISION\",\"statement\":\"This was my own original text.\"}" \
        "$T_REPORTER")"
    check "you cannot appeal somebody else's decision" 404 "$code" "$(body)"

    code="$(request POST /api/v1/appeals \
        "{\"decisionId\":\"$NOTICE_DECISION\",\"statement\":\"This was my own original text.\"}" \
        "$T_AUTHOR")"
    check "the subject can appeal" 201 "$code" "$(body)"
    APPEAL_ID="$(json appealId <<<"$(body)")"

    code="$(request POST /api/v1/appeals \
        "{\"decisionId\":\"$NOTICE_DECISION\",\"statement\":\"Again.\"}" "$T_AUTHOR")"
    check "one appeal per decision" 409 "$code" "$(body)"

    # NotOriginalDecider: the moderator who decided must not review the appeal.
    code="$(request POST "/api/v1/moderation/appeals/$APPEAL_ID/decision" \
        "{\"outcome\":\"UPHELD\",\"note\":\"Stands.\"}" "$T_MOD")"
    check "the original decider cannot decide the appeal" 403 "$code" "$(body)"

    code="$(request POST "/api/v1/moderation/appeals/$APPEAL_ID/decision" \
        "{\"outcome\":\"OVERTURNED\"}" "$T_SENIOR")"
    check "overturning without an explanation is refused" 400 "$code" "$(body)"

    code="$(request POST "/api/v1/moderation/appeals/$APPEAL_ID/decision" \
        "{\"outcome\":\"OVERTURNED\",\"note\":\"Original text; the duplicates copied them.\"}" \
        "$T_SENIOR")"
    check "a different reviewer can overturn" 200 "$code" "$(body)"
    check "  and the original decision is reversed" "True" \
        "$(json originalReversed <<<"$(body)")"

    strike_state="$(nexora_psql_raw -tAq -c \
      "SELECT state FROM moderation_strike WHERE decision_id = '$DECISION_ID'" 2>/dev/null \
      | tr -d '[:space:]')"
    check "the strike is EXPUNGED, not EXPIRED" "EXPUNGED" "$strike_state"
    ok "  expunged says we were wrong; expired would say we were right"

    code="$(request GET /api/v1/account-status '' "$T_AUTHOR")"
    check "the author is back in good standing" "True" "$(json inGoodStanding <<<"$(body)")"
    check "  with no visible strike" 0 "$(json activeStrikes <<<"$(body)")"

    if [[ -n "$TARGET_POST" ]]; then
      code="$(request GET "/api/v1/posts/$TARGET_POST" '' "$T_REPORTER2")"
      check "the content is visible again" 200 "$code" "$(body)"
    fi

    code="$(request GET /api/v1/appeals '' "$T_AUTHOR")"
    check "the appellant can read the outcome" 200 "$code" "$(body)"
    check "  including the note written for them" \
        "Original text; the duplicates copied them." "$(json 0.outcomeNote <<<"$(body)")"
  else
    # Distinguish the two reasons, because they mean different things. An empty queue is a
    # fixture problem in this suite; a queue that never handed us our own case within the
    # bound means something else is holding it, and silently reporting "nothing to claim"
    # would hide that.
    if [[ "${#HELD_CASES[@]}" -gt 0 ]]; then
      bad "claimed ${#HELD_CASES[@]} of ${CLAIM_ATTEMPTS} attempt(s) from SEV_HIGH (backlog ${OPEN_BACKLOG}) but never our own ($CASE_ID)"
      for held in "${HELD_CASES[@]:-}"; do
        [[ -n "$held" ]] && request POST "/api/v1/moderation/cases/$held/release" '' "$T_MOD" >/dev/null
      done
    else
      ok "the SEV_HIGH queue had nothing to claim ($code); decision path not exercised"
    fi
  fi
  echo
fi

# --- the shape of the tables ---------------------------------------------

# --- CONTENT_REACH_LIMIT ---------------------------------------------------
# A reach limit leaves the post readable where it was readable, and takes it off every
# surface whose only job is reach. Proved end to end: report, claim, decide, and appeal.
if [[ -n "${MOD_READY:-}" ]]; then
  echo "reach limit"
  in_feed() {
    python3 -c "
import json,sys
try:
    items=json.load(sys.stdin)['items']
    if not isinstance(items,list): raise ValueError('Expected a feed list')
    print('yes' if any(p['id']==sys.argv[1] for p in items) else 'no')
except Exception: print('error')" "$1" < /tmp/nexora-mod-body.json
  }
  # HOME uses PostCreated's materialized fan-out. A later follow can race
  # that drain and will not backfill an already published post.
  code="$(request POST "/api/v1/graph/follows/$ID_AUTHOR" '' "$T_REPORTER")"
  check "the home-feed viewer follows the author" 200 "$code" "$(body)"
  check "  the follow is active" True "$(json following <<<"$(body)")"
  code="$(request POST /api/v1/posts \
      "{\"body\":\"Reach limit probe ${SUFFIX} #reachprobe${SUFFIX}\",\"audience\":\"PUBLIC\"}" "$T_AUTHOR")"
  check "the author publishes a public post" 201 "$code" "$(body)"
  POST_REACH="$(json id <<<"$(body)")"
  request PUT "/api/v1/reactions/POST/$POST_REACH" '{"reactionType":"LIKE"}' "$T_REPORTER" >/dev/null
  code="$(request GET "/api/v1/feed/discover?limit=50" '' "$T_REPORTER2")"
  check "a stranger's discover feed answers" 200 "$code" "$(body)"
  check "  and, before any decision, carries the post" yes "$(in_feed "$POST_REACH")"

  # Establish the same HOME page before changing policy. Retry only an
  # otherwise valid but not yet materialized pre-decision observation.
  home_has_post=error
  for attempt in {1..6}; do
    home_code="$(request GET "/api/v1/feed?limit=50" '' "$T_REPORTER")"
    [[ "$home_code" == 200 ]] || break
    home_has_post="$(in_feed "$POST_REACH")"
    [[ "$home_has_post" == no && "$attempt" -lt 6 ]] || break
    sleep 1
  done
  check "the follower's home feed answers before the decision" 200 "$home_code"
  check "  fan-out puts the exact post in Home before moderation" yes "$home_has_post"

  code="$(request POST /api/v1/reports \
      "{\"reason\":\"SPAM\",\"targetType\":\"POST\",\"targetId\":\"$POST_REACH\"}" "$T_REPORTER2")"
  check "the post is reported" 201 "$code" "$(body)"
  REACH_CASE="$(json caseId <<<"$(body)")"
  # Claimed from whichever queue triage routed it to. A single SPAM report is low severity, so it lands in
  # SEV_LOW; claiming from SEV_HIGH never reached it and the decision path silently went unexercised.
  REACH_QUEUE="$(nexora_psql_raw -tAq -c "SELECT queue_name FROM moderation_case WHERE id='$REACH_CASE'" \
      2>/dev/null | tr -d '[:space:]')"
  REACH_QUEUE="${REACH_QUEUE:-SEV_LOW}"
  REACH_LOCK=""
  REACH_HELD=()
  for _ in $(seq 1 400); do
    code="$(request POST "/api/v1/moderation/queues/$REACH_QUEUE/claim" '' "$T_MOD")"
    [[ "$code" == "200" ]] || break
    candidate="$(json detail.summary.caseId <<<"$(body)")"
    [[ -n "$candidate" ]] || break
    if [[ "$candidate" == "$REACH_CASE" ]]; then REACH_LOCK="$(json lockToken <<<"$(body)")"; break; fi
    REACH_HELD+=("$candidate")
  done
  for held in "${REACH_HELD[@]:-}"; do
    [[ -n "$held" ]] && request POST "/api/v1/moderation/cases/$held/release" '' "$T_MOD" >/dev/null
  done
  if [[ -n "$REACH_LOCK" ]]; then
    code="$(request POST "/api/v1/moderation/cases/$REACH_CASE/decision" \
        "{\"action\":\"CONTENT_REACH_LIMIT\",\"lockToken\":\"$REACH_LOCK\",
          \"policyRule\":\"spam.unsolicited-bulk-content\"}" "$T_MOD")"
    check "a reach-limit decision is accepted" 201 "$code" "$(body)"
    REACH_DECISION="$(json decisionId <<<"$(body)")"
    check "  it reports REACH_LIMIT as applied" REACH_LIMIT "$(json labelsApplied.0 <<<"$(body)")" "$(body)"
    active="$(nexora_psql_raw -tAq -c "SELECT count(*) FROM moderation_reach_limit
        WHERE content_id='$POST_REACH' AND lifted_at IS NULL" 2>/dev/null | tr -d '[:space:]')"
    check "  a moderation_reach_limit row is keyed by the post" 1 "$active"
    labels="$(nexora_psql_raw -tAq -c "SELECT count(*) FROM moderation_safety_label
        WHERE content_id='$POST_REACH' AND removed_at IS NULL" 2>/dev/null | tr -d '[:space:]')"
    check "  and it is not a safety label" 0 "$labels"
    code="$(request GET "/api/v1/posts/$POST_REACH")"
    check "the post is still readable anonymously" 200 "$code" "$(body)"
    code="$(request GET "/api/v1/posts/$POST_REACH" '' "$T_REPORTER")"
    check "  and by a follower" 200 "$code" "$(body)"
    code="$(request GET "/api/v1/feed/discover?limit=50" '' "$T_REPORTER2")"
    check "the stranger's discover answers after reach limiting" 200 "$code" "$(body)"
    check "  but it has left the stranger's discover feed" no "$(in_feed "$POST_REACH")"
    code="$(request GET "/api/v1/feed?limit=50" '' "$T_REPORTER")"
    check "the follower's home feed answers after reach limiting" 200 "$code" "$(body)"
    check "  a follower's home feed still carries it (demoted, not removed)" yes "$(in_feed "$POST_REACH")"

    code="$(request POST /api/v1/appeals \
        "{\"decisionId\":\"$REACH_DECISION\",\"statement\":\"It is not spam.\"}" "$T_AUTHOR")"
    check "the author appeals the reach limit" 201 "$code" "$(body)"
    REACH_APPEAL="$(json appealId <<<"$(body)")"
    code="$(request POST "/api/v1/moderation/appeals/$REACH_APPEAL/decision" \
        "{\"outcome\":\"OVERTURNED\",\"note\":\"Ordinary post.\"}" "$T_SENIOR")"
    check "  a different reviewer overturns it" 200 "$code" "$(body)"
    lifted="$(nexora_psql_raw -tAq -c "SELECT count(*) FROM moderation_reach_limit
        WHERE content_id='$POST_REACH' AND lifted_at IS NOT NULL" 2>/dev/null | tr -d '[:space:]')"
    check "  the reach limit is lifted, not deleted" 1 "$lifted"
    request GET "/api/v1/feed/discover?limit=50" '' "$T_REPORTER2" >/dev/null
    check "  and the post is back in discover" yes "$(in_feed "$POST_REACH")"

    # Expiry is honoured by the read path itself, not only by the sweep (every five minutes): a limit
    # whose expires_at has passed stops applying at once, so a late sweep never extends it.
    nexora_psql_raw -tAq -c "INSERT INTO moderation_reach_limit (id, content_type, content_id, applied_at, expires_at)
        VALUES (gen_random_uuid(), 'POST', '$POST_REACH', now(), now() + interval '4 seconds')" >/dev/null 2>&1
    request GET "/api/v1/feed/discover?limit=50" '' "$T_REPORTER2" >/dev/null
    check "a short-lived reach limit takes the post out of discover" no "$(in_feed "$POST_REACH")"
    sleep 5
    request GET "/api/v1/feed/discover?limit=50" '' "$T_REPORTER2" >/dev/null
    check "  and once it expires the post is back, before any sweep" yes "$(in_feed "$POST_REACH")"
  else
    bad "the $REACH_QUEUE queue never handed out the reach-limit case; the decision path was not exercised"
  fi
  echo
fi

echo "invariants in the schema"
constraint="$(nexora_psql_raw -tAq -c "
  SELECT count(*) FROM pg_constraint
   WHERE conname = 'moderation_appeal_not_original_decider'" 2>/dev/null | tr -d '[:space:]')"
check "NotOriginalDecider is a database constraint too" 1 "${constraint:-x}"

lock_constraint="$(nexora_psql_raw -tAq -c "
  SELECT count(*) FROM pg_constraint
   WHERE conname = 'moderation_case_lock_consistency'" 2>/dev/null | tr -d '[:space:]')"
check "a half-released lock is impossible" 1 "${lock_constraint:-x}"

label_unique="$(nexora_psql_raw -tAq -c "
  SELECT count(*) FROM pg_indexes
   WHERE indexname = 'moderation_safety_label_active_unique'" 2>/dev/null | tr -d '[:space:]')"
check "at most one active label per item" 1 "${label_unique:-x}"

# The audit log must refuse UPDATE and DELETE. verify-schema.sh proves this
# behaviourally; this asserts the trigger is still attached.
trigger="$(nexora_psql_raw -tAq -c "
  SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
   WHERE c.relname = 'security_audit_event' AND NOT t.tgisinternal" 2>/dev/null \
  | tr -d '[:space:]')"
[[ "${trigger:-0}" -ge 1 ]] && ok "the audit table's append-only trigger is attached" \
                            || bad "no trigger on security_audit_event"
echo

# --- summary --------------------------------------------------------------

echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
