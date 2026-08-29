#!/usr/bin/env bash
# End-to-end verification of the WebAuthn (passkey) surface against a running nexora-api.
#
# What this suite can and cannot prove
# ------------------------------------
# A shell script cannot produce a valid WebAuthn assertion. The signature comes from a
# private key inside an authenticator, and there is deliberately no way to ask the server
# for one — that is the entire point of the mechanism. So the positive round trip
# (enrol a key → sign in with it → the session's amr contains `webauthn`) is verified by
# `apps/admin/e2e/passkey.spec.ts`, which drives a Chrome **virtual authenticator** over
# CDP and is therefore a real ceremony with real cryptography.
#
# What this suite proves is everything around that: the authorization declarations, the
# ceremony bookkeeping, the refusals, and — most importantly — the property that made this
# work necessary at all, which is that a role requiring a hardware factor is genuinely
# refused without one. That refusal is asserted here against a real ADMIN grant, so the
# gate cannot quietly stop being enforced.
#
# Usage:
#   scripts/smoke-webauthn.sh [BASE_URL] [APP_LOG_PATH]
set -uo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot12.log}"
SUFFIX="$(date +%s)$RANDOM"
HANDLE="wa_${SUFFIX}"
EMAIL="wa_${SUFFIX}@nexora.test"
PASSWORD="correct-horse-battery-${SUFFIX}"

pass=0
fail=0

check() {
  local label="$1" expected="$2" actual="$3" body="${4:-}"
  if [[ "$actual" == "$expected" ]]; then
    printf '  ok    %-58s %s\n' "$label" "$actual"
    pass=$((pass + 1))
  else
    printf '  FAIL  %-58s expected %s, got %s\n' "$label" "$expected" "$actual"
    [[ -n "$body" ]] && printf '        body: %s\n' "$body"
    fail=$((fail + 1))
  fi
}

json() {
  python3 -c "import json,sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for part in sys.argv[1].split('.'):
    if d is None: break
    d = d.get(part) if isinstance(d, dict) else None
print('' if d is None else d)" "$1"
}

# Length of a JSON array at a key, or -1. Used to assert list shapes without jq.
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

# Whether a JSON array at a key contains a value.
#
# Compares as a number when the needle parses as one. Without that, asserting the COSE
# algorithm -7 is present compares the string "-7" against the number -7 and reports a
# false negative — which reads as "ES256 is not offered", i.e. as a product bug.
json_has() {
  python3 -c "import json,sys
try:
    d = json.load(sys.stdin)
except Exception:
    print('no'); sys.exit(0)
for part in sys.argv[1].split('.'):
    if d is None: break
    d = d.get(part) if isinstance(d, dict) else None
needle = sys.argv[2]
candidates = [needle]
try:
    candidates.append(int(needle))
except ValueError:
    pass
print('yes' if isinstance(d, list) and any(c in d for c in candidates) else 'no')" "$1" "$2"
}

request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o /tmp/nexora-wa-body.json -w '%{http_code}'
              -X "$method" "$BASE$path"
              -H 'Content-Type: application/json'
              -H 'X-Nexora-Platform: web'
              -H 'X-Nexora-App-Version: 0.1.0'
              -H "X-Nexora-Device-Id: wa-device-$SUFFIX")
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}

body() {
  cat /tmp/nexora-wa-body.json 2>/dev/null
}

sql() {
  nexora_psql_raw -tAq -c "$1" 2>/dev/null | tr -d '[:space:]'
}

echo "Nexora WebAuthn verification"
echo "  base    : $BASE"
echo "  app log : $APP_LOG"
echo "  handle  : $HANDLE"
echo "  postgres: $(nexora_pg_describe)"
nexora_clear_rate_limits
echo "  note    : cleared rate-limit buckets via $(nexora_redis_describe)"
echo

# ---------------------------------------------------------------------------
# 0. schema
#
# V1018 is what made the pre-existing auth_webauthn_credential table usable. Asserted
# directly because a missing challenge table would otherwise surface as a confusing
# 500 halfway through a ceremony.
# ---------------------------------------------------------------------------
echo "schema"
check "auth_webauthn_challenge exists" 1 \
    "$(sql "SELECT count(*) FROM information_schema.tables WHERE table_name='auth_webauthn_challenge'")"
check "credential gained aaguid/uv_capable/discoverable" 3 \
    "$(sql "SELECT count(*) FROM information_schema.columns
              WHERE table_name='auth_webauthn_credential'
                AND column_name IN ('aaguid','uv_capable','discoverable')")"

# The CHECK that stops a registration challenge existing without an account. Tested by
# trying to violate it: a constraint nobody has attempted to break is a constraint
# nobody knows is there.
violation="$(nexora_psql_raw -tAq -c \
    "INSERT INTO auth_webauthn_challenge (id, user_id, challenge, ceremony, expires_at)
     VALUES (gen_random_uuid(), NULL, '\\x00', 'REGISTRATION', now() + interval '5 min')" 2>&1)"
if [[ "$violation" == *auth_webauthn_challenge_registration_has_user* ]]; then
  check "REGISTRATION challenge with no user is refused" ok ok
else
  check "REGISTRATION challenge with no user is refused" ok "unexpected: $violation"
fi

# An ASSERTION challenge with no user IS legal — that is discoverable-credential login.
# Asserted so the constraint above is not later "tidied up" into forbidding both.
inserted="$(nexora_psql_raw -tAq -c \
    "INSERT INTO auth_webauthn_challenge (id, user_id, challenge, ceremony, expires_at)
     VALUES (gen_random_uuid(), NULL, '\\x0001', 'ASSERTION', now() + interval '5 min')
     RETURNING 1" 2>&1 | tr -d '[:space:]')"
check "ASSERTION challenge with no user is allowed" 1 "$inserted"
sql "DELETE FROM auth_webauthn_challenge WHERE challenge = '\\x0001'" >/dev/null

# ---------------------------------------------------------------------------
# 1. an account
# ---------------------------------------------------------------------------
echo
echo "account"
code="$(request POST /api/v1/auth/register "$(printf '{"handle":"%s","displayName":"WebAuthn Smoke","email":"%s","password":"%s","birthDate":"1990-05-05","region":"IN","locale":"en-IN","timezone":"Asia/Kolkata"}' "$HANDLE" "$EMAIL" "$PASSWORD")")"
check "POST /auth/register" 202 "$code" "$(body)"

verification="$(nexora_verification_code "$APP_LOG" "$EMAIL")"
if [[ -z "$verification" ]]; then
  echo "  FAIL  could not read the verification code for $EMAIL from $APP_LOG"
  echo "passed: $pass  failed: $((fail + 1))"
  exit 1
fi

code="$(request POST /api/v1/auth/verify-email "$(printf '{"email":"%s","code":"%s"}' "$EMAIL" "$verification")")"
check "POST /auth/verify-email" 200 "$code" "$(body)"
TOKEN="$(json accessToken <<<"$(body)")"
USER_ID="$(sql "SELECT id FROM identity_user WHERE handle = '$HANDLE'")"
check "account row exists" 36 "${#USER_ID}"

# ---------------------------------------------------------------------------
# 2. capability reporting
#
# `webauthnAvailable` is derived from NexoraProperties.Webauthn#configured() rather than
# a standalone yaml boolean, which is the change that stops config claiming passkeys work
# while the relying-party id is unset.
# ---------------------------------------------------------------------------
echo
echo "capability"
code="$(request GET /api/v1/auth/mfa "" "$TOKEN")"
check "GET /auth/mfa" 200 "$code" "$(body)"
check "webauthnAvailable is true (rp-id configured)" True "$(json webauthnAvailable <<<"$(body)")"
check "webauthnCredentials starts at 0" 0 "$(json webauthnCredentials <<<"$(body)")"
check "methods does not yet offer webauthn" no "$(json_has methods webauthn <<<"$(body)")"

# ---------------------------------------------------------------------------
# 3. authorization declarations
# ---------------------------------------------------------------------------
echo
echo "authorization"
code="$(request GET /api/v1/auth/webauthn/credentials)"
check "GET /credentials anonymous" 401 "$code" "$(body)"
code="$(request POST /api/v1/auth/webauthn/registration/options)"
check "POST /registration/options anonymous" 401 "$code" "$(body)"
code="$(request POST /api/v1/auth/webauthn/step-up/options)"
check "POST /step-up/options anonymous" 401 "$code" "$(body)"

code="$(request GET /api/v1/auth/webauthn/credentials "" "$TOKEN")"
check "GET /credentials authenticated" 200 "$code" "$(body)"
check "no credentials yet" 0 "$(python3 -c "import json,sys
try: print(len(json.load(sys.stdin)))
except Exception: print(-1)" <<<"$(body)")"

# Removal is step-up protected. This session is *already* stepped up, and not by accident:
# POST /auth/verify-email opens the session with amr={otp} — the emailed code genuinely is a
# factor — and SessionEntity sets lastStepUpAt when the amr contains a strong one. So the
# handler runs and answers 404 for an id that is not the caller's.
#
# That 404 is itself worth asserting: another account's credential id must be
# indistinguishable from a nonexistent one, or the id space becomes probeable.
code="$(request DELETE "/api/v1/auth/webauthn/credentials/00000000-0000-7000-8000-000000000000" "" "$TOKEN")"
check "DELETE /credentials with an unknown id" 404 "$code" "$(body)"
check "  …NOT_FOUND, not FORBIDDEN" NOT_FOUND "$(json error.code <<<"$(body)")"

# Now prove the step-up gate is real rather than assumed, by expiring the step-up on this
# session and repeating the call. Done in the database because there is deliberately no
# endpoint that un-steps-up a session — and asserting the gate by reasoning about which
# routes set lastStepUpAt is how a gate quietly stops being enforced.
SESSION_ID="$(sql "SELECT id FROM auth_session WHERE user_id='$USER_ID' AND revoked_at IS NULL
                    ORDER BY created_at DESC LIMIT 1")"
sql "UPDATE auth_session SET last_step_up_at = now() - interval '2 hours' WHERE id='$SESSION_ID'" >/dev/null
code="$(request DELETE "/api/v1/auth/webauthn/credentials/00000000-0000-7000-8000-000000000000" "" "$TOKEN")"
check "DELETE /credentials with a stale step-up" 403 "$code" "$(body)"
check "  …STEP_UP_REQUIRED, before the handler runs" STEP_UP_REQUIRED "$(json error.code <<<"$(body)")"
sql "UPDATE auth_session SET last_step_up_at = now() WHERE id='$SESSION_ID'" >/dev/null

# ---------------------------------------------------------------------------
# 4. the registration ceremony's server half
# ---------------------------------------------------------------------------
echo
echo "registration ceremony"
code="$(request POST /api/v1/auth/webauthn/registration/options "" "$TOKEN")"
check "POST /registration/options" 200 "$code" "$(body)"
OPTIONS="$(body)"
CHALLENGE_1="$(json challenge <<<"$OPTIONS")"
check "rpId is the configured one" localhost "$(json rpId <<<"$OPTIONS")"
check "rpName is branded, not hardcoded" Nexora "$(json rpName <<<"$OPTIONS")"
check "userName is the handle" "$HANDLE" "$(json userName <<<"$OPTIONS")"
check "userVerification is required" required "$(json userVerification <<<"$OPTIONS")"
check "three algorithms offered" 3 "$(json_len algorithms <<<"$OPTIONS")"
check "ES256 (-7) is offered" yes "$(json_has algorithms -7 <<<"$OPTIONS")"
check "excludeCredentials is empty" 0 "$(json_len excludeCredentials <<<"$OPTIONS")"

# A 32-byte challenge is 43 base64url characters without padding. Asserted on length
# because a short challenge is guessable across enough ceremonies and would be invisible
# in any functional test.
check "challenge is 32 bytes (43 base64url chars)" 43 "${#CHALLENGE_1}"

# The user handle must be the account's UUID, not its email or handle: it is stored on
# the authenticator and shown in the platform's passkey list.
check "userHandle is 16 bytes (22 base64url chars)" 22 "$(printf '%s' "$(json userHandle <<<"$OPTIONS")" | wc -c | tr -d ' ')"

check "one open REGISTRATION ceremony" 1 \
    "$(sql "SELECT count(*) FROM auth_webauthn_challenge
              WHERE user_id='$USER_ID' AND ceremony='REGISTRATION' AND consumed_at IS NULL")"
check "  …expiring within 5 minutes" t \
    "$(sql "SELECT (expires_at - created_at) <= interval '5 minutes' FROM auth_webauthn_challenge
              WHERE user_id='$USER_ID' AND ceremony='REGISTRATION' AND consumed_at IS NULL")"
check "  …device-unbound (the session is the binding)" t \
    "$(sql "SELECT device_id_hash IS NULL FROM auth_webauthn_challenge
              WHERE user_id='$USER_ID' AND ceremony='REGISTRATION' AND consumed_at IS NULL")"

# Restarting enrolment must close the previous ceremony. Without this a user who
# abandoned one and started again leaves a live challenge behind, and live challenges
# accumulate into a pool an attacker can work against.
code="$(request POST /api/v1/auth/webauthn/registration/options "" "$TOKEN")"
check "POST /registration/options again" 200 "$code" "$(body)"
CHALLENGE_2="$(json challenge <<<"$(body)")"
if [[ "$CHALLENGE_1" != "$CHALLENGE_2" ]]; then
  check "a second ceremony issues a different challenge" ok ok
else
  check "a second ceremony issues a different challenge" ok "identical"
fi
check "still exactly one open ceremony" 1 \
    "$(sql "SELECT count(*) FROM auth_webauthn_challenge
              WHERE user_id='$USER_ID' AND ceremony='REGISTRATION' AND consumed_at IS NULL")"
check "the superseded one is consumed" 1 \
    "$(sql "SELECT count(*) FROM auth_webauthn_challenge
              WHERE user_id='$USER_ID' AND ceremony='REGISTRATION' AND consumed_at IS NOT NULL")"

# Malformed input is a 400, not a 401: nothing has been trusted at that point, and
# reporting it as an authentication failure would send a client looking at its
# credentials instead of at its serialisation.
code="$(request POST /api/v1/auth/webauthn/registration '{"response":"not-a-credential"}' "$TOKEN")"
check "POST /registration with garbage" 400 "$code" "$(body)"
check "  …VALIDATION_FAILED" VALIDATION_FAILED "$(json error.code <<<"$(body)")"

code="$(request POST /api/v1/auth/webauthn/registration '{"label":"x"}' "$TOKEN")"
check "POST /registration with no response body" 400 "$code" "$(body)"

# ---------------------------------------------------------------------------
# 5. the assertion ceremony's server half
# ---------------------------------------------------------------------------
echo
echo "assertion ceremony"
# No credentials enrolled, so there is nothing to assert against.
code="$(request POST /api/v1/auth/webauthn/step-up/options "" "$TOKEN")"
check "POST /step-up/options with no key" 404 "$code" "$(body)"

code="$(request POST /api/v1/auth/webauthn/assertion/options '{"mfaTicket":"not-a-real-ticket"}')"
check "POST /assertion/options with a bogus ticket" 401 "$code" "$(body)"
check "  …SESSION_REVOKED, not a 404" SESSION_REVOKED "$(json error.code <<<"$(body)")"

code="$(request POST /api/v1/auth/webauthn/assertion/options '{}')"
check "POST /assertion/options with no ticket" 400 "$code" "$(body)"

code="$(request POST /api/v1/auth/webauthn/assertion '{"mfaTicket":"nope","response":"{}"}')"
check "POST /assertion with a bogus ticket" 401 "$code" "$(body)"

# ---------------------------------------------------------------------------
# 6. webauthn becomes an offered factor
#
# A credential row is inserted directly, because the *offer* logic is what is under test
# here and it reads only "does this account hold a key". The blob is not a usable key and
# the row is removed at the end of this section, so nothing later tries to verify against
# it — the real key material is exercised by the Playwright suite.
# ---------------------------------------------------------------------------
echo
echo "factor offering"
sql "INSERT INTO auth_webauthn_credential (id, user_id, credential_id, public_key, sign_count, label, uv_capable)
     VALUES (gen_random_uuid(), '$USER_ID', '\\xdeadbeef', '\\xcafebabe', 0, 'smoke placeholder', true)" >/dev/null
check "credential row inserted" 1 \
    "$(sql "SELECT count(*) FROM auth_webauthn_credential WHERE user_id='$USER_ID'")"

code="$(request GET /api/v1/auth/mfa "" "$TOKEN")"
check "GET /auth/mfa sees the key" 200 "$code" "$(body)"
check "webauthnCredentials is 1" 1 "$(json webauthnCredentials <<<"$(body)")"
check "methods now offers webauthn" yes "$(json_has methods webauthn <<<"$(body)")"

code="$(request GET /api/v1/auth/webauthn/credentials "" "$TOKEN")"
check "GET /credentials lists it" 200 "$code" "$(body)"
check "  …with the label" "smoke placeholder" \
    "$(python3 -c "import json,sys
try: print(json.load(sys.stdin)[0]['label'])
except Exception: print('')" <<<"$(body)")"
# The projection must not carry key material or the credential id. A management screen
# needs neither, and shipping them widens what an XSS on that page can read.
check "  …and no credential id or key in the projection" no \
    "$(python3 -c "import json,sys
try:
    row = json.load(sys.stdin)[0]
    leaked = any(k in row for k in ('credentialId','publicKey','credential_id','public_key'))
    print('yes' if leaked else 'no')
except Exception: print('error')" <<<"$(body)")"

# The password step must now offer webauthn as a second factor. This is the wiring in
# LoginService.availableSecondFactors, and it is the difference between a key that exists
# and a key that can be used to sign in.
nexora_clear_rate_limits
code="$(request POST /api/v1/auth/login "$(printf '{"identifier":"%s","password":"%s"}' "$EMAIL" "$PASSWORD")")"
check "POST /auth/login" 200 "$code" "$(body)"
check "  …status is MFA_REQUIRED" MFA_REQUIRED "$(json status <<<"$(body)")"
check "  …and webauthn is an offered method" yes "$(json_has mfa.methods webauthn <<<"$(body)")"
TICKET="$(json mfa.mfaTicket <<<"$(body)")"

# With a real ticket the options endpoint answers, listing the enrolled key. This is the
# furthest a shell script can get: the next step needs an authenticator.
code="$(request POST /api/v1/auth/webauthn/assertion/options "$(printf '{"mfaTicket":"%s"}' "$TICKET")")"
check "POST /assertion/options with a real ticket" 200 "$code" "$(body)"
check "  …allowCredentials has the enrolled key" 1 "$(json_len allowCredentials <<<"$(body)")"
assertion_challenge="$(json challenge <<<"$(body)")"
check "  …challenge is 32 bytes" 43 "${#assertion_challenge}"
check "  …bound to the login that started it" 1 \
    "$(sql "SELECT count(*) FROM auth_webauthn_challenge
              WHERE user_id='$USER_ID' AND ceremony='ASSERTION'
                AND mfa_challenge_id IS NOT NULL AND consumed_at IS NULL")"

# A ticket from one device cannot be used from another. Asserted by changing the device
# header, which is what an exfiltrated ticket looks like.
code="$(curl -s -m 20 -o /tmp/nexora-wa-body.json -w '%{http_code}' \
    -X POST "$BASE/api/v1/auth/webauthn/assertion/options" \
    -H 'Content-Type: application/json' \
    -H 'X-Nexora-Platform: web' -H 'X-Nexora-App-Version: 0.1.0' \
    -H "X-Nexora-Device-Id: a-different-device-$SUFFIX" \
    --data "$(printf '{"mfaTicket":"%s"}' "$TICKET")")"
check "ticket presented from another device" 401 "$code" "$(body)"
check "  …and the ticket is burned" 0 \
    "$(sql "SELECT count(*) FROM auth_mfa_challenge
              WHERE user_id='$USER_ID' AND consumed_at IS NULL")"

sql "DELETE FROM auth_webauthn_credential WHERE user_id='$USER_ID'" >/dev/null
check "placeholder credential removed" 0 \
    "$(sql "SELECT count(*) FROM auth_webauthn_credential WHERE user_id='$USER_ID'")"

# ---------------------------------------------------------------------------
# 7. the gate this whole module exists to satisfy
#
# Role.requiresWebauthn() is true for TRUST_SAFETY_ADMIN, ADMIN and SUPER_ADMIN. Before
# this module existed, nothing could put `webauthn` into a token's amr, so those three
# roles could authenticate and then be refused on every route — a policy that reads as
# working and is actually unsatisfiable.
#
# Asserted here in both directions: the refusal is real (so it cannot silently stop being
# enforced), and it is specifically a hardware-factor refusal rather than a permission
# one. The satisfying half needs a real assertion and lives in the Playwright suite.
# ---------------------------------------------------------------------------
echo
echo "hardware-factor gate"
sql "INSERT INTO identity_user_role (id, user_id, role, granted_at)
     VALUES (gen_random_uuid(), '$USER_ID', 'ADMIN', now())" >/dev/null
check "ADMIN granted in the database" 1 \
    "$(sql "SELECT count(*) FROM identity_user_role WHERE user_id='$USER_ID' AND role='ADMIN'")"

# The principal cache holds roles for 30s, so it is cleared rather than waited out.
if command -v redis-cli >/dev/null 2>&1; then
  redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" --scan --pattern 'nexora:v1:principal:*' \
    2>/dev/null | xargs -r redis-cli -h "$NEXORA_REDIS_HOST" -p "$NEXORA_REDIS_PORT" del >/dev/null 2>&1
else
  docker exec "$NEXORA_REDIS_CONTAINER" sh -c \
      "redis-cli --scan --pattern 'nexora:v1:principal:*' | xargs -r redis-cli del" >/dev/null 2>&1
fi

# Sign in fresh. This account has no TOTP, so the password step completes outright and
# the session's amr is {pwd} — no second factor of any kind.
nexora_clear_rate_limits
code="$(request POST /api/v1/auth/login "$(printf '{"identifier":"%s","password":"%s"}' "$EMAIL" "$PASSWORD")")"
check "staff sign-in, password step" 200 "$code" "$(body)"
STAFF_TOKEN="$(json tokens.accessToken <<<"$(body)")"

if [[ -n "$STAFF_TOKEN" ]]; then
  # Any authenticated route will do: the staff-MFA check runs before permissions, so it
  # refuses on a route the role is otherwise entitled to.
  code="$(request GET /api/v1/auth/sessions "" "$STAFF_TOKEN")"
  check "ADMIN with amr={pwd} is refused" 403 "$code" "$(body)"
  check "  …with MFA_REQUIRED, not FORBIDDEN" MFA_REQUIRED "$(json error.code <<<"$(body)")"

  # And the message distinguishes "you need a second factor" from "you need a hardware
  # one", because those have different fixes and a staff member has to know which.
  msg="$(json error.message <<<"$(body)")"
  if [[ "$msg" == *"Two-factor"* || "$msg" == *"security key"* || "$msg" == *"passkey"* ]]; then
    check "  …and says which factor is missing" ok ok
  else
    check "  …and says which factor is missing" ok "message was: $msg"
  fi

  # ---- the deadlock, and the carve-out that breaks it ---------------------
  #
  # This is the part that made the whole module insufficient on its own. checkStaffMfa runs
  # before permissions and applied to *every* route, so an ADMIN short of a factor was
  # refused on the routes that grant one too. There was no sequence of requests by which
  # the three WebAuthn-gated roles ever became usable — an unsatisfiable policy, which
  # looks exactly like a working one.
  #
  # @PermitStaffFactorEnrolment waives that one gate on exactly the routes that report,
  # add or assert a factor. Asserted route by route, because the value of the carve-out is
  # entirely in which routes carry it.
  code="$(request POST /api/v1/auth/webauthn/registration/options "" "$STAFF_TOKEN")"
  check "staff can begin passkey enrolment" 200 "$code" "$(body)"
  staff_challenge="$(json challenge <<<"$(body)")"
  check "  …and gets a real 32-byte challenge" 43 "${#staff_challenge}"

  code="$(request GET /api/v1/auth/mfa "" "$STAFF_TOKEN")"
  check "staff can read their own factor status" 200 "$code" "$(body)"

  code="$(request POST /api/v1/auth/mfa/totp "" "$STAFF_TOKEN")"
  check "staff can begin TOTP enrolment" 200 "$code" "$(body)"

  code="$(request GET /api/v1/auth/webauthn/credentials "" "$STAFF_TOKEN")"
  check "staff can list their own keys" 200 "$code" "$(body)"

  # 404 rather than 403: no key is enrolled yet. The distinction matters — 403 would mean
  # the carve-out had not applied and the account was still deadlocked.
  code="$(request POST /api/v1/auth/webauthn/step-up/options "" "$STAFF_TOKEN")"
  check "staff reach step-up options (404: no key yet, not 403)" 404 "$code" "$(body)"

  # And the carve-out is narrow. Any route that is not about obtaining a factor must still
  # be refused, or this would be a privilege escalation rather than a bootstrap path.
  code="$(request GET /api/v1/auth/sessions "" "$STAFF_TOKEN")"
  check "a route outside the carve-out is still refused" 403 "$code" "$(body)"
  check "  …still MFA_REQUIRED" MFA_REQUIRED "$(json error.code <<<"$(body)")"

  code="$(request GET /api/v1/moderation/queues "" "$STAFF_TOKEN")"
  check "the moderation queue is still refused" 403 "$code" "$(body)"

  code="$(request GET /api/v1/users/me "" "$STAFF_TOKEN")"
  check "even reading own profile is still refused" 403 "$code" "$(body)"

  # Signing out must never be refused, or a staff account is left holding a session it
  # cannot close.
  code="$(request POST /api/v1/auth/logout "" "$STAFF_TOKEN")"
  check "staff can always sign out" 204 "$code" "$(body)"
else
  check "staff sign-in returned a token" ok "no token in body"
fi

sql "DELETE FROM identity_user_role WHERE user_id='$USER_ID' AND role='ADMIN'" >/dev/null
check "ADMIN grant cleaned up" 0 \
    "$(sql "SELECT count(*) FROM identity_user_role WHERE user_id='$USER_ID' AND role='ADMIN'")"

# ---------------------------------------------------------------------------
echo
echo "----------------------------------------------"
printf 'passed: %d  failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
