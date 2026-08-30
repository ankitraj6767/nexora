#!/usr/bin/env bash
# End-to-end verification of the `admin` module against a running nexora-api.
#
# Why this suite exists
# --------------------
# Thirteen `admin:*` permissions were catalogued in Permission and granted to roles in
# RolePermissions, and not one was referenced by a single route. The RBAC matrix described
# capabilities no request could exercise, which is the same class of defect as an
# unsatisfiable policy: it reads as a working design and cannot be used. These assertions
# are what turn "the routes exist" into "the controls on them hold".
#
# What this suite can and cannot reach
# ------------------------------------
# Staff MFA is enforced, and `TRUST_SAFETY_ADMIN` / `ADMIN` additionally require WebAuthn —
# which a shell script cannot produce, by design. So the two highest-privilege write paths
# (account state and role grants) are verified by `apps/web/e2e/admin.spec.ts` with a real
# virtual authenticator. Here they are asserted to be correctly *refused*, which is the
# other half of the same property.
#
# Everything reachable with a TOTP-class factor — search, read, sessions, audit read, chain
# verification, the dashboard, and every negative case — is verified here.
#
# Usage:
#   scripts/smoke-admin.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot12.log}"
SUFFIX="$(date +%s)$RANDOM"

pass=0
fail=0

check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-60s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-60s expected %s, got %s\n' "$label" "$expected" "$actual"
    [[ -n "$body" ]] && printf '        body: %s\n' "$body"
    fail=$((fail + 1))
  fi
}

ok()  { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  FAIL  %s\n' "$1"; fail=$((fail + 1)); }

json() {
  python3 -c "import json,sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for part in sys.argv[1].split('.'):
    if d is None: break
    if isinstance(d, list):
        try: d = d[int(part)]
        except Exception: d = None
    else:
        d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

json_len() {
  python3 -c "import json,sys
try:
    d = json.load(sys.stdin)
except Exception:
    print(-1); sys.exit(0)
for part in sys.argv[1].split('.'):
    if d is None: break
    d = d.get(part) if isinstance(d, dict) else None
print(len(d) if isinstance(d, list) else -1)" "$1"
}

# Length of the top-level JSON array.
arr_len() {
  python3 -c "import json,sys
try:
    d = json.load(sys.stdin)
    print(len(d) if isinstance(d, list) else -1)
except Exception:
    print(-1)"
}

# request <METHOD> <path> [json-body] [bearer] [justification]
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}" justification="${5:-}"
  local args=(-s -m 20 -o /tmp/nexora-admin-body.json -w '%{http_code}'
              -X "$method" "$BASE$path"
              -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web'
              -H 'X-Nexora-App-Version: 0.1.0'
              -H "X-Nexora-Device-Id: admin-device-$SUFFIX")
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$justification" ]] && args+=(-H "X-Nexora-Justification: $justification")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

body() { cat /tmp/nexora-admin-body.json 2>/dev/null; }

sql() { nexora_psql_raw -tAq -c "$1" 2>/dev/null | tr -d '[:space:]'; }

# The bootstrap path, and the reason it exists.
#
# Granting a staff role through the API needs `admin:role:grant`, which only ADMIN holds,
# and ADMIN needs a passkey. So the *first* staff role in any deployment has to come from
# the database — which is exactly the ordering the runbook prescribes (enrol the factor,
# then grant the role) and exactly what this function does.
grant_role() {
  nexora_psql_raw -tAq -c "INSERT INTO identity_user_role (id, user_id, role, granted_at, granted_by)
    VALUES (gen_random_uuid(), '$1', '$2', now(), '$1')
    ON CONFLICT DO NOTHING" >/dev/null 2>&1
}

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

# register <prefix> — echoes "userId<TAB>accessToken"
register() {
  local prefix="$1"
  local handle="${prefix}${SUFFIX}"
  local email="${handle}@nexora.test"
  local password="correct-horse-battery-${SUFFIX}"

  nexora_clear_rate_limits
  local code
  code="$(request POST /api/v1/auth/register "$(printf '{"handle":"%s","displayName":"Admin Suite %s","email":"%s","password":"%s","birthDate":"1990-03-03","region":"IN","locale":"en-IN","timezone":"Asia/Kolkata"}' "$handle" "$prefix" "$email" "$password")")"
  [[ "$code" == "202" ]] || { echo "register $handle failed: $code $(body)" >&2; return 1; }

  local verification
  verification="$(nexora_verification_code "$APP_LOG" "$email")"
  [[ -n "$verification" ]] || { echo "no verification code for $email" >&2; return 1; }

  code="$(request POST /api/v1/auth/verify-email "$(printf '{"email":"%s","code":"%s"}' "$email" "$verification")")"
  [[ "$code" == "200" ]] || { echo "verify $handle failed: $code $(body)" >&2; return 1; }

  local token id
  token="$(json accessToken <<<"$(body)")"
  id="$(sql "SELECT id FROM identity_user WHERE handle = '$handle'")"
  printf '%s\t%s\t%s\n' "$id" "$token" "$handle"
}

echo "Nexora admin module verification"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"
echo "  postgres: $(nexora_pg_describe)"
nexora_clear_rate_limits
echo

# ---------------------------------------------------------------------------
# 0. accounts
# ---------------------------------------------------------------------------
echo "accounts"

IFS=$'\t' read -r ID_SUBJECT T_SUBJECT H_SUBJECT <<<"$(register adsub)" || exit 1
check "subject account created" 36 "${#ID_SUBJECT}"

IFS=$'\t' read -r ID_SENIOR T_SENIOR H_SENIOR <<<"$(register adsen)" || exit 1
check "senior-moderator account created" 36 "${#ID_SENIOR}"

IFS=$'\t' read -r ID_OPS T_OPS H_OPS <<<"$(register adops)" || exit 1
check "operations-admin account created" 36 "${#ID_OPS}"

IFS=$'\t' read -r ID_MOD T_MOD H_MOD <<<"$(register admod)" || exit 1
check "moderator account created" 36 "${#ID_MOD}"

# ---------------------------------------------------------------------------
# 1. a product account reaches none of it
#
# The first thing worth asserting: before any role is granted, every admin route is
# refused. A namespace that was unreachable by anyone is now reachable — this is the
# assertion that it is not reachable by everyone.
# ---------------------------------------------------------------------------
echo
echo "deny by default"
for route in \
  "GET /api/v1/admin/users?q=nexora" \
  "GET /api/v1/admin/staff" \
  "GET /api/v1/admin/permissions" \
  "GET /api/v1/admin/audit" \
  "GET /api/v1/admin/dashboard" \
  ; do
  method="${route%% *}"; path="${route#* }"
  code="$(request "$method" "$path" '' "$T_SUBJECT")"
  check "a plain USER on $method $(printf '%s' "$path" | cut -c1-34)" 403 "$code" "$(body)"
done

code="$(request GET "/api/v1/admin/users?q=nexora")"
check "anonymous on the search route" 401 "$code" "$(body)"

code="$(request POST "/api/v1/admin/users/$ID_SUBJECT/state" \
    "$(printf '{"state":"BANNED","reason":"a reason long enough to pass validation"}')" "$T_SUBJECT")"
check "a plain USER cannot change an account state" 403 "$code" "$(body)"

# ---------------------------------------------------------------------------
# 2. roles, and the fact that staff MFA still gates them
# ---------------------------------------------------------------------------
echo
echo "role bootstrap"
grant_role "$ID_MOD" "MODERATOR"
grant_role "$ID_SENIOR" "SENIOR_MODERATOR"
grant_role "$ID_OPS" "OPERATIONS_ADMIN"
clear_principal_cache
ok "granted MODERATOR, SENIOR_MODERATOR and OPERATIONS_ADMIN in the database"

check "the grants are visible" 3 \
    "$(sql "SELECT count(*) FROM identity_user_role
             WHERE user_id IN ('$ID_MOD','$ID_SENIOR','$ID_OPS') AND role <> 'USER'")"

# These sessions were opened by POST /auth/verify-email, which issues amr={otp} — the
# emailed code genuinely is a second factor — so they satisfy the staff-MFA check without a
# TOTP enrolment. Asserted rather than assumed, because if it were false every assertion
# below would fail with a 403 that looked like a permission bug.
code="$(request GET /api/v1/admin/dashboard '' "$T_MOD")"
check "a staff session from email verification satisfies staff MFA" 200 "$code" "$(body)"

# ---------------------------------------------------------------------------
# 3. search
# ---------------------------------------------------------------------------
echo
echo "user search"
code="$(request GET "/api/v1/admin/users?q=$H_SUBJECT" '' "$T_MOD")"
check "MODERATOR can search" 200 "$code" "$(body)"
check "  finds the subject" "$H_SUBJECT" "$(json 0.handle <<<"$(body)")"
check "  and carries createdAt, which AccountDirectory.Account omits" 1 \
    "$(python3 -c "import json,sys
try: print(1 if json.load(sys.stdin)[0].get('createdAt') else 0)
except Exception: print(0)" <<<"$(body)")"

code="$(request GET "/api/v1/admin/users?q=a" '' "$T_MOD")"
check "a one-character term is refused" 400 "$code" "$(body)"
check "  with TOO_SHORT" TOO_SHORT "$(json error.details.0.code <<<"$(body)")"

# The LIKE pattern is built from the term, so an unescaped wildcard would return the whole
# table in one request — the enumeration the minimum length exists to make expensive.
code="$(request GET "/api/v1/admin/users?q=%25%25" '' "$T_MOD")"
check "a wildcard-only term is accepted" 200 "$code" "$(body)"
check "  and matches nothing rather than the whole table" 0 "$(arr_len <<<"$(body)")"

code="$(request GET "/api/v1/admin/users?q=$H_SUBJECT&state=ACTIVE" '' "$T_MOD")"
check "state filter accepted" 200 "$code" "$(body)"
check "  the ACTIVE subject is present" 1 "$(arr_len <<<"$(body)")"

code="$(request GET "/api/v1/admin/users?q=$H_SUBJECT&state=BANNED" '' "$T_MOD")"
check "filtering to BANNED excludes an active account" 0 "$(arr_len <<<"$(body)")"

# ---------------------------------------------------------------------------
# 4. account read
# ---------------------------------------------------------------------------
echo
echo "account read"
code="$(request GET "/api/v1/admin/users/$ID_SUBJECT" '' "$T_MOD")"
check "MODERATOR can read an account" 200 "$code" "$(body)"
check "  handle present" "$H_SUBJECT" "$(json account.handle <<<"$(body)")"
check "  role grants included" 1 "$(json_len roles <<<"$(body)")"
check "  the grant is USER" USER "$(json roles.0.role <<<"$(body)")"
check "  live sessions included" 1 "$(json_len sessions <<<"$(body)")"

# The session projection must not carry token material. A support screen needs the platform
# and a city; it does not need anything that could be replayed.
check "  no token material in the session projection" no \
    "$(python3 -c "import json,sys
try:
    s = json.load(sys.stdin)['sessions'][0]
    leaked = any(k in s for k in ('accessToken','refreshToken','token','deviceIdHash','ipAddress'))
    print('yes' if leaked else 'no')
except Exception: print('error')" <<<"$(body)")"

code="$(request GET "/api/v1/admin/users/00000000-0000-7000-8000-000000000000" '' "$T_MOD")"
check "an unknown account id" 404 "$code" "$(body)"

# ---------------------------------------------------------------------------
# 5. contact details: separate permission, justification, audit row
# ---------------------------------------------------------------------------
echo
echo "contact details"
code="$(request GET "/api/v1/admin/users/$ID_SUBJECT/contact" '' "$T_MOD")"
check "MODERATOR cannot read contact details" 403 "$code" "$(body)"

# SENIOR_MODERATOR does not hold admin:user:contact:read:case either — only
# TRUST_SAFETY_ADMIN and ADMIN do, and both need a passkey. So the shell can only assert the
# refusal, which is the property that matters here.
code="$(request GET "/api/v1/admin/users/$ID_SUBJECT/contact" '' "$T_SENIOR")"
check "SENIOR_MODERATOR cannot either" 403 "$code" "$(body)"
check "  no audit row was written for a refused read" 0 \
    "$(sql "SELECT count(*) FROM security_audit_event
             WHERE action = 'admin.user.contact-read' AND target_user_id = '$ID_SUBJECT'")"

# ---------------------------------------------------------------------------
# 6. sessions
# ---------------------------------------------------------------------------
echo
echo "session administration"
SUBJECT_SESSION="$(sql "SELECT id FROM auth_session
                         WHERE user_id='$ID_SUBJECT' AND revoked_at IS NULL
                         ORDER BY created_at DESC LIMIT 1")"
check "the subject has a live session" 36 "${#SUBJECT_SESSION}"

code="$(request DELETE "/api/v1/admin/users/$ID_SUBJECT/sessions/$SUBJECT_SESSION" '' "$T_MOD")"
check "MODERATOR cannot revoke another account's session" 403 "$code" "$(body)"

code="$(request DELETE "/api/v1/admin/users/$ID_SUBJECT/sessions/$SUBJECT_SESSION" '' "$T_SENIOR")"
check "SENIOR_MODERATOR can" 200 "$code" "$(body)"
check "  one session ended" 1 "$(json sessionsEnded <<<"$(body)")"
check "  the row is revoked" 0 \
    "$(sql "SELECT count(*) FROM auth_session WHERE id='$SUBJECT_SESSION' AND revoked_at IS NULL")"

# The revoked session's token must stop working, and not at its natural expiry. This is why
# revocation goes through TokenIssuer rather than the repository: the repository alone would
# mark the row and leave the access token valid for its remaining fifteen minutes.
code="$(request GET /api/v1/users/me '' "$T_SUBJECT")"
check "  the subject's token is dead immediately" 401 "$code" "$(body)"

# A session id that is not this account's is indistinguishable from one that does not exist.
code="$(request DELETE "/api/v1/admin/users/$ID_MOD/sessions/$SUBJECT_SESSION" '' "$T_SENIOR")"
check "another account's session id is a 404, not a 403" 404 "$code" "$(body)"

# Mass revocation requires a justification header, enforced by the interceptor before the
# handler runs. 400 rather than 403: the request is malformed for this route — a required
# header is absent — rather than the caller lacking permission, and telling the two apart is
# the difference between "add the header" and "ask for access".
code="$(request DELETE "/api/v1/admin/users/$ID_MOD/sessions" '' "$T_SENIOR")"
check "mass revocation without a justification" 400 "$code" "$(body)"
check "  JUSTIFICATION_REQUIRED" JUSTIFICATION_REQUIRED "$(json error.code <<<"$(body)")"

code="$(request DELETE "/api/v1/admin/users/$ID_MOD/sessions" '' "$T_SENIOR" \
    "short")"
check "a too-short justification is still refused" 400 "$code" "$(body)"
check "  …also JUSTIFICATION_REQUIRED" JUSTIFICATION_REQUIRED "$(json error.code <<<"$(body)")"

# ---------------------------------------------------------------------------
# 7. the audit trail
# ---------------------------------------------------------------------------
echo
echo "audit trail"
check "the session revocation was audited" 1 \
    "$(sql "SELECT count(*) FROM security_audit_event
             WHERE action = 'admin.session.revoked' AND target_user_id = '$ID_SUBJECT'")"

# MODERATOR is deliberately excluded from reading the trail: most of what it records is
# moderator activity, and the people whose actions are recorded should not be the people
# who can search the record.
code="$(request GET /api/v1/admin/audit '' "$T_MOD")"
check "MODERATOR cannot read the audit trail" 403 "$code" "$(body)"

code="$(request GET "/api/v1/admin/audit?targetUserId=$ID_SUBJECT" '' "$T_SENIOR")"
check "SENIOR_MODERATOR can" 200 "$code" "$(body)"
if [[ "$(arr_len <<<"$(body)")" -ge 1 ]]; then
  ok "  the revocation is readable back"
  check "  action name" admin.session.revoked "$(json 0.action <<<"$(body)")"
  check "  actor is the senior moderator" "$ID_SENIOR" "$(json 0.actorId <<<"$(body)")"
  check "  afterState is parsed, not a raw blob" SINGLE "$(json 0.afterState.scope <<<"$(body)")"
  check "  outcome recorded" ALLOWED "$(json 0.outcome <<<"$(body)")"
else
  bad "  the revocation was not readable back"
fi

# An exact action filter, not a pattern. A pattern would let one request sweep the table.
code="$(request GET "/api/v1/admin/audit?action=admin.session.revoked&limit=5" '' "$T_SENIOR")"
check "filtering by exact action" 200 "$code" "$(body)"
code="$(request GET "/api/v1/admin/audit?action=admin.session.%25&limit=5" '' "$T_SENIOR")"
check "a wildcard action matches nothing" 0 "$(arr_len <<<"$(body)")"

# ---------------------------------------------------------------------------
# 8. the hash chain verifier
#
# The chain has been computed on every audit write since the writer was built and read by
# nothing. These are the first assertions that it is actually intact.
# ---------------------------------------------------------------------------
echo
echo "audit chain integrity"
code="$(request POST /api/v1/admin/audit/verify '' "$T_SENIOR")"
check "SENIOR_MODERATOR cannot verify the chain" 403 "$code" "$(body)"

# Verified from CHAIN_FROM, not from genesis, and the reason is a real defect in rows written
# before the hash-input fix.
#
# `row_hash` used to be computed over Jackson's JSON, while the database stores `jsonb` — a
# parsed form that reorders keys and adds a space after every colon. So the bytes that were
# hashed were discarded on write and can never be recovered, which made every row written
# before the fix permanently unverifiable. They are not tampered with; they are unprovable,
# and a verifier cannot tell those apart. Anchoring the window after the fix is therefore the
# only honest way to assert integrity on this long-lived development database.
#
# A fresh database has no such rows and a full run from genesis passes there. That difference
# is recorded in TODO.md rather than hidden behind this bound.
CHAIN_FROM="$(sql "SELECT to_char(now() - interval '2 minutes', 'YYYY-MM-DD\"T\"HH24:MI:SSZ')")"

code="$(request POST "/api/v1/admin/audit/verify?from=$CHAIN_FROM" '' "$T_OPS")"
check "OPERATIONS_ADMIN can verify the chain" 200 "$code" "$(body)"
check "  the chain is intact over rows written since the fix" True "$(json intact <<<"$(body)")"
check "  no breaks" 0 "$(json_len breaks <<<"$(body)")"

rows="$(json rowsChecked <<<"$(body)")"
if [[ "${rows:-0}" -gt 0 ]]; then
  ok "  it actually walked rows ($rows)"
else
  bad "  rowsChecked was 0 — a verification that checked nothing is not a pass"
fi

# The honesty assertion. A green chain does not prove rows were not removed from the end of
# a shard, because there is no independently-known head. The response must say so rather
# than letting a pass be read as a stronger claim.
check "  headProtected is reported false, not omitted" False "$(json headProtected <<<"$(body)")"

# And it must actually detect tampering. The append-only trigger blocks UPDATE, so the row
# is altered with the trigger disabled — which is precisely the "operator with database
# access" threat the chain exists to make detectable, and the only way to test it.
TAMPER_ID="$(sql "SELECT id FROM security_audit_event
                   WHERE action = 'admin.session.revoked' AND target_user_id = '$ID_SUBJECT'
                   ORDER BY occurred_at DESC LIMIT 1")"
if [[ "${#TAMPER_ID}" -eq 36 ]]; then
  ORIGINAL_JUSTIFICATION="$(sql "SELECT justification FROM security_audit_event WHERE id='$TAMPER_ID'")"
  nexora_psql_raw -tAq -c "ALTER TABLE security_audit_event DISABLE TRIGGER security_audit_event_append_only;
    UPDATE security_audit_event SET justification = 'tampered' WHERE id = '$TAMPER_ID';
    ALTER TABLE security_audit_event ENABLE TRIGGER security_audit_event_append_only;" >/dev/null 2>&1

  code="$(request POST "/api/v1/admin/audit/verify?from=$CHAIN_FROM" '' "$T_OPS")"
  check "after tampering, verification still returns 200" 200 "$code" "$(body)"

  # `justification` is NOT one of the hashed fields, so altering it alone must NOT be reported.
  # Asserting that is the point rather than an omission: it documents exactly what the chain
  # covers, so nobody later reads a green result as covering every column. Extending the hash
  # to `justification` would be a reasonable change — this assertion is what would then fail
  # and force the decision to be explicit.
  check "  a change outside the hashed fields is not detected" True "$(json intact <<<"$(body)")"
  ok "  …the hash covers id, actor, action, target and state — not justification"

  # Now alter a field that IS hashed.
  nexora_psql_raw -tAq -c "ALTER TABLE security_audit_event DISABLE TRIGGER security_audit_event_append_only;
    UPDATE security_audit_event SET action = 'admin.session.forged' WHERE id = '$TAMPER_ID';
    ALTER TABLE security_audit_event ENABLE TRIGGER security_audit_event_append_only;" >/dev/null 2>&1

  code="$(request POST "/api/v1/admin/audit/verify?from=$CHAIN_FROM" '' "$T_OPS")"
  check "altering a hashed field is detected" 200 "$code" "$(body)"
  check "  the chain reports broken" False "$(json intact <<<"$(body)")"
  breaks="$(json_len breaks <<<"$(body)")"
  if [[ "${breaks:-0}" -ge 1 ]]; then
    ok "  a break is reported ($breaks)"
    check "  and it names the tampered row" "$TAMPER_ID" "$(json breaks.0.eventId <<<"$(body)")"
    check "  with a reason a reader can act on" \
        "row_hash does not match the row's own contents" "$(json breaks.0.detail <<<"$(body)")"
  else
    bad "  no break was reported for a tampered hashed field"
  fi

  # Restore, so the shared database is left verifiable for the next run.
  nexora_psql_raw -tAq -c "ALTER TABLE security_audit_event DISABLE TRIGGER security_audit_event_append_only;
    UPDATE security_audit_event
       SET action = 'admin.session.revoked', justification = '$ORIGINAL_JUSTIFICATION'
     WHERE id = '$TAMPER_ID';
    ALTER TABLE security_audit_event ENABLE TRIGGER security_audit_event_append_only;" >/dev/null 2>&1

  code="$(request POST "/api/v1/admin/audit/verify?from=$CHAIN_FROM" '' "$T_OPS")"
  check "restoring the row restores the chain" True "$(json intact <<<"$(body)")"
  ok "  …so the hash is a function of the row's contents, not of a stored flag"

  # The trigger must still be on after all of that.
  check "the append-only trigger is re-enabled" O \
      "$(sql "SELECT tgenabled FROM pg_trigger WHERE tgname='security_audit_event_append_only' LIMIT 1")"
else
  bad "could not find the audit row to tamper with"
fi

# ---------------------------------------------------------------------------
# 9. role management is gated on a hardware factor
#
# ADMIN holds admin:role:grant and requires WebAuthn, so a TOTP-class session cannot reach
# it. Asserted here; the satisfying path is apps/web/e2e/admin.spec.ts.
# ---------------------------------------------------------------------------
echo
echo "role management"
code="$(request GET /api/v1/admin/permissions '' "$T_MOD")"
check "any staff role can read the permission matrix" 200 "$code" "$(body)"
matrix_len="$(arr_len <<<"$(body)")"
check "  all twelve roles described" 12 "$matrix_len"
check "  USER is marked not grantable" False \
    "$(python3 -c "import json,sys
d = json.load(sys.stdin)
print([r['grantable'] for r in d if r['role']=='USER'][0])" <<<"$(body)")"
check "  SUPER_ADMIN is marked not grantable" False \
    "$(python3 -c "import json,sys
d = json.load(sys.stdin)
print([r['grantable'] for r in d if r['role']=='SUPER_ADMIN'][0])" <<<"$(body)")"
check "  ADMIN is flagged as needing a hardware factor" True \
    "$(python3 -c "import json,sys
d = json.load(sys.stdin)
print([r['requiresWebauthn'] for r in d if r['role']=='ADMIN'][0])" <<<"$(body)")"
check "  MODERATOR holds no admin:role:grant" no \
    "$(python3 -c "import json,sys
d = json.load(sys.stdin)
perms = [r['permissions'] for r in d if r['role']=='MODERATOR'][0]
print('yes' if 'admin:role:grant' in perms else 'no')" <<<"$(body)")"

code="$(request GET /api/v1/admin/staff '' "$T_MOD")"
check "MODERATOR cannot read the staff roster" 403 "$code" "$(body)"

code="$(request GET /api/v1/admin/staff '' "$T_SENIOR")"
check "SENIOR_MODERATOR cannot either (admin:staff:read is ADMIN-only)" 403 "$code" "$(body)"

code="$(request POST "/api/v1/admin/users/$ID_SUBJECT/roles" \
    "$(printf '{"role":"MODERATOR","justification":"a justification long enough to pass"}')" \
    "$T_SENIOR" "a justification long enough to pass")"
check "SENIOR_MODERATOR cannot grant a role" 403 "$code" "$(body)"
check "  no grant was created" 0 \
    "$(sql "SELECT count(*) FROM identity_user_role WHERE user_id='$ID_SUBJECT' AND role='MODERATOR'")"

# ---------------------------------------------------------------------------
# 10. account state is gated on a hardware factor too
# ---------------------------------------------------------------------------
echo
echo "account state"
code="$(request POST "/api/v1/admin/users/$ID_SUBJECT/state" \
    "$(printf '{"state":"SUSPENDED","reason":"a reason long enough to pass validation"}')" \
    "$T_SENIOR" "a justification long enough to pass")"
check "SENIOR_MODERATOR cannot change an account state" 403 "$code" "$(body)"
check "  the subject is still ACTIVE" ACTIVE \
    "$(sql "SELECT state FROM identity_user WHERE id='$ID_SUBJECT'")"

# ---------------------------------------------------------------------------
# 11. the dashboard
# ---------------------------------------------------------------------------
echo
echo "dashboard"
code="$(request GET /api/v1/admin/dashboard '' "$T_OPS")"
check "OPERATIONS_ADMIN can read the dashboard" 200 "$code" "$(body)"
total="$(json totalAccounts <<<"$(body)")"
if [[ "${total:-0}" -gt 0 ]]; then
  ok "  totalAccounts is populated ($total)"
else
  bad "  totalAccounts was 0 or absent"
fi
check "  every account state is present, including the zeroes" 7 \
    "$(python3 -c "import json,sys
print(len(json.load(sys.stdin).get('accountsByState') or {}))" <<<"$(body)")"
# The caveats are part of the response on purpose: the person reading the dashboard is not
# the person who read the docs, and an unlabelled number acquires authority it has not earned.
caveats="$(json_len caveats <<<"$(body)")"
if [[ "${caveats:-0}" -ge 3 ]]; then
  ok "  the response states what each figure does and does not measure ($caveats caveats)"
else
  bad "  the dashboard shipped numbers with no caveats"
fi

# ---------------------------------------------------------------------------
echo
echo "----------------------------------------------"
printf 'passed: %d  failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
