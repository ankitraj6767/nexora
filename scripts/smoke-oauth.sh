#!/usr/bin/env bash
# Google and Apple sign-in, end to end, against scripts/dev/mock-oauth-provider.py.
#
# Needs the API started by scripts/run-api-providers.sh (which points Google and Apple at the mock on :18091)
# and the mock itself running. Refuses to run otherwise rather than passing vacuously.
#
# Covers both shapes: the browser authorization-code flow (authorize -> consent -> /code, with PKCE) and the
# native-app flow (/nonce -> the SDK's ID token -> /token).
#
# Usage: scripts/smoke-oauth.sh [BASE_URL] [APP_LOG]
set -uo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/nexora-lib.sh"

BASE="${1:-http://localhost:8080}"
APP_LOG="${2:-/tmp/boot12.log}"
MOCK="${NEXORA_MOCK_OAUTH_URL:-http://127.0.0.1:18091}"
REDIRECT_ORIGIN="${NEXORA_OAUTH_TEST_ORIGIN:-http://localhost:3100}"
GOOGLE_WEB=nexora-web.local.apps
GOOGLE_ANDROID=nexora-android.local.apps
APPLE_APP=com.nexora.app
SUFFIX="$(date +%s)$RANDOM"
PASSWORD="oauth-smoke-${SUFFIX}"
BODY_FILE="/tmp/nexora-oauth-body-$$.json"
pass=0
fail=0
trap 'rm -f "$BODY_FILE" "$BODY_FILE.web"' EXIT

ok() { printf '  ok    %s\n' "$1"; pass=$((pass + 1)); }
bad() { printf '  FAIL  %s\n' "$1"; fail=$((fail + 1)); }
body() { cat "$BODY_FILE" 2>/dev/null; }
check() {
  if [[ "$2" == "$3" ]]; then ok "$(printf '%-58s %s' "$1" "$3")"; else bad "$1 (expected $2, got $3) $(body | head -c 300)"; fi
}
json() { python3 -c "
import json,sys
d=json.load(sys.stdin)
for k in sys.argv[1].split('.'):
    d = d[int(k)] if isinstance(d, list) else (d or {}).get(k)
print('' if d is None else d)" "$1" 2>/dev/null; }
obj() { python3 -c "import json,sys; it=iter(sys.argv[1:]); print(json.dumps(dict(zip(it, it))))" "$@"; }
request() {
  local method="$1" path="$2" data="${3:-}" token="${4:-}"
  local args=(-s -m 20 -o "$BODY_FILE" -w '%{http_code}' -X "$method" "$BASE$path"
              -H 'Content-Type: application/json' -H 'X-Nexora-Platform: android'
              -H 'X-Nexora-App-Version: 1.0.0' -H "X-Nexora-Device-Id: smoke-oauth-$SUFFIX")
  [[ -n "$token" ]] && args+=(-H "Authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(--data "$data")
  curl "${args[@]}"
}
# An ID token from the mock, as a platform SDK would produce it.
mint() { # provider aud nonce email [email_verified]
  # The body is built by a heredoc'd script: bash 3.2 brace-expands a {...} literal inside "$(...)".
  local payload
  payload="$(python3 - "$1" "$2" "$3" "$4" "${5:-true}" <<'PY2'
import json, sys
provider, aud, nonce, email, verified = sys.argv[1:6]
print(json.dumps(dict(provider=provider, aud=aud, nonce=nonce, email=email,
                      email_verified=verified == "true", name="Smoke Person")))
PY2
)"
  curl -s -X POST "$MOCK/mint" -H 'Content-Type: application/json' --data "$payload" \
    | python3 -c "import json,sys; print(json.load(sys.stdin)['id_token'])"
}
# The native flow: fresh nonce, SDK token, /token. Leaves the response in $BODY_FILE and echoes the status.
native_sign_in() { # provider aud email [email_verified]
  request POST "/api/v1/auth/oauth/$1/nonce" >/dev/null
  local nonce token_nonce token
  nonce="$(json nonce <<<"$(body)")"
  token_nonce="$nonce"
  # Apple's native SDK is given sha256(nonce) and puts that digest in the token.
  [[ "$1" == apple ]] && token_nonce="$(printf '%s' "$nonce" | shasum -a 256 | cut -d' ' -f1)"
  token="$(mint "$1" "$2" "$token_nonce" "$3" "${4:-true}")"
  request POST "/api/v1/auth/oauth/$1/token" "$(obj idToken "$token" nonce "$nonce")"
}
# The browser flow through the mock's consent page. Echoes the /code status.
web_sign_in() { # provider email
  local verifier challenge state redirect url params location code
  verifier="$(python3 -c "import secrets;print(secrets.token_urlsafe(48))")"
  challenge="$(python3 -c "import base64,hashlib,sys;print(base64.urlsafe_b64encode(hashlib.sha256(sys.argv[1].encode()).digest()).rstrip(b'=').decode())" "$verifier")"
  state="$(python3 -c "import secrets;print(secrets.token_urlsafe(24))")"
  redirect="$REDIRECT_ORIGIN/oauth/$1/callback"
  request POST "/api/v1/auth/oauth/$1/authorize" "$(obj redirectUri "$redirect" state "$state" codeChallenge "$challenge")" >/dev/null
  url="$(json authorizationUrl <<<"$(body)")"
  WEB_NONCE="$(json nonce <<<"$(body)")"
  params="${url#*\?}&email=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))" "$2")"
  location="$(curl -s -o /dev/null -w '%{redirect_url}' -X POST "$MOCK/$1/consent" --data "$params")"
  code="$(python3 -c "import urllib.parse,sys;print(urllib.parse.parse_qs(urllib.parse.urlparse(sys.argv[1]).query)['code'][0])" "$location")"
  # Called inside "$(...)", so the values the caller needs afterwards go through a file, not variables.
  printf 'WEB_CODE=%q\nWEB_VERIFIER=%q\nWEB_REDIRECT=%q\nWEB_NONCE=%q\n' \
    "$code" "$verifier" "$redirect" "$WEB_NONCE" > "$BODY_FILE.web"
  request POST "/api/v1/auth/oauth/$1/code" \
    "$(obj code "$code" codeVerifier "$verifier" redirectUri "$redirect" nonce "$WEB_NONCE")"
}
totp() { python3 - "$1" <<'PY'
import base64, hmac, hashlib, struct, sys, time
secret = sys.argv[1]
key = base64.b32decode(secret + "=" * ((8 - len(secret) % 8) % 8))
digest = hmac.new(key, struct.pack(">Q", int(time.time()) // 30), hashlib.sha1).digest()
offset = digest[-1] & 0x0F
print(f"{(struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1000000:06d}")
PY
}
register() { # handle email -> access token
  local data code otp
  data="$(obj handle "$1" displayName "OAuth Smoke" email "$2" password "$PASSWORD" birthDate 1990-02-02 countryCode IN locale en-IN)"
  code="$(request POST /api/v1/auth/register "$data")"
  [[ "$code" == "202" ]] || { echo "register failed $code $(body)" >&2; return 1; }
  otp="$(nexora_verification_code "$APP_LOG" "$2")"
  code="$(request POST /api/v1/auth/verify-email "$(obj email "$2" code "$otp")")"
  [[ "$code" == "200" ]] || { echo "verify failed $code $(body)" >&2; return 1; }
  json accessToken <<<"$(body)"
}
handle_of() { request GET /api/v1/users/me '' "$1" >/dev/null; json handle <<<"$(body)"; }

curl -s -m 3 -o /dev/null "$MOCK/google/jwks" || { echo "mock OAuth provider is not running on $MOCK"; exit 1; }

echo "Nexora OAuth smoke"
nexora_clear_rate_limits
request GET /api/v1/meta/config >/dev/null
check "meta/config reports Google sign-in" True "$(json capabilities.googleSignIn <<<"$(body)")"
check "meta/config reports Apple sign-in" True "$(json capabilities.appleSignIn <<<"$(body)")"
code="$(request POST /api/v1/auth/oauth/facebook/nonce)"; check "an unknown provider is a 404" 404 "$code"

echo
echo "signing up with Google in the browser"
G_EMAIL="oauth_g_${SUFFIX}@gmail.test"
code="$(request POST /api/v1/auth/oauth/google/authorize "$(obj redirectUri "https://evil.example/oauth/google/callback" state "$(printf 's%.0s' {1..20})" codeChallenge "$(printf 'c%.0s' {1..43})")")"
check "a redirect to another origin is refused" 400 "$code"
code="$(web_sign_in google "$G_EMAIL")"
check "the code exchange succeeds" 200 "$code"
check "  a new Google account needs a handle first" SIGNUP_REQUIRED "$(json status <<<"$(body)")"
check "  the verified email is offered" "$G_EMAIL" "$(json signup.email <<<"$(body)")"
TICKET="$(json signup.ticket <<<"$(body)")"
source "$BODY_FILE.web"
code="$(request POST /api/v1/auth/oauth/google/code "$(obj code "$WEB_CODE" codeVerifier "$WEB_VERIFIER" redirectUri "$WEB_REDIRECT" nonce "$WEB_NONCE")")"
check "the same code cannot be used twice" 401 "$code"
code="$(request POST /api/v1/auth/oauth/signup "$(obj ticket "$TICKET" handle "og${SUFFIX:0:14}" displayName "Google Person" birthDate 2019-01-01 countryCode IN)")"
check "the age gate still applies" 422 "$code"
# A refused form (age, a taken handle) does not burn the ticket, so the person can correct it.
code="$(request POST /api/v1/auth/oauth/signup "$(obj ticket "$TICKET" handle "og${SUFFIX:0:14}" displayName "Google Person" birthDate 1992-03-04 countryCode IN)")"
check "completing the signup signs in" 200 "$code"
check "  straight through" AUTHENTICATED "$(json status <<<"$(body)")"
G_TOKEN="$(json tokens.accessToken <<<"$(body)")"
code="$(request POST /api/v1/auth/oauth/signup "$(obj ticket "$TICKET" handle "og2${SUFFIX:0:13}" displayName "Google Person" birthDate 1992-03-04 countryCode IN)")"
check "  and the ticket is single-use" 401 "$code"
check "  as the new account" "og${SUFFIX:0:14}" "$(handle_of "$G_TOKEN")"
state="$(nexora_psql_raw -tAq -c "SELECT u.state || ':' || (e.verified_at IS NOT NULL) FROM identity_user u JOIN identity_email e ON e.user_id=u.id WHERE u.handle='og${SUFFIX:0:14}'" | tr -d '[:space:]')"
check "  active, with the provider's email verified" "ACTIVE:true" "$state"

nexora_clear_rate_limits
code="$(web_sign_in google "$G_EMAIL")"
check "signing in again goes straight in" AUTHENTICATED "$(json status <<<"$(body)")"
amr="$(nexora_psql_raw -tAq -c "SELECT array_to_string(auth_methods, ',') FROM auth_session WHERE user_id=(SELECT id FROM identity_user WHERE handle='og${SUFFIX:0:14}') ORDER BY created_at DESC LIMIT 1" | tr -d '[:space:]')"
check "  the session records oauth" oauth "$amr"
method="$(nexora_psql_raw -tAq -c "SELECT method FROM security_login_event WHERE user_id=(SELECT id FROM identity_user WHERE handle='og${SUFFIX:0:14}') AND outcome='SUCCESS' ORDER BY created_at DESC LIMIT 1" | tr -d '[:space:]')"
check "  and so does the sign-in history" oauth "$method"

echo
echo "the native-app flow"
code="$(native_sign_in google "$GOOGLE_ANDROID" "$G_EMAIL")"
check "an Android ID token signs the same account in" AUTHENTICATED "$(json status <<<"$(body)")"
check "  as the same account" "og${SUFFIX:0:14}" "$(handle_of "$(json tokens.accessToken <<<"$(body)")")"
request POST /api/v1/auth/oauth/google/nonce >/dev/null; NONCE="$(json nonce <<<"$(body)")"
TOKEN="$(mint google "some-other-app" "$NONCE" "$G_EMAIL")"
code="$(request POST /api/v1/auth/oauth/google/token "$(obj idToken "$TOKEN" nonce "$NONCE")")"
check "a token minted for another app is refused" 401 "$code"
TOKEN="$(mint google "$GOOGLE_ANDROID" "$NONCE" "$G_EMAIL")"
code="$(request POST /api/v1/auth/oauth/google/token "$(obj idToken "$TOKEN" nonce "$NONCE")")"
check "a rejected token does not spend the nonce" 200 "$code"
code="$(request POST /api/v1/auth/oauth/google/token "$(obj idToken "$TOKEN" nonce "$NONCE")")"
check "a replayed ID token is refused" 401 "$code"
TOKEN="$(mint google "$GOOGLE_ANDROID" "a-nonce-we-never-issued" "$G_EMAIL")"
code="$(request POST /api/v1/auth/oauth/google/token "$(obj idToken "$TOKEN" nonce "a-nonce-we-never-issued")")"
check "a nonce we never issued is refused" 401 "$code"
code="$(native_sign_in google "$GOOGLE_ANDROID" "unverified_${SUFFIX}@gmail.test" false)"
check "a new identity without a verified email cannot sign up" 422 "$code"

echo
echo "an email that already has an account"
A_EMAIL="oauth_a_${SUFFIX}@nexora.test"
TA="$(register "oa${SUFFIX:0:14}" "$A_EMAIL")" || exit 1
nexora_clear_rate_limits
code="$(native_sign_in google "$GOOGLE_ANDROID" "$A_EMAIL")"
check "is never linked automatically" 409 "$code"
check "  the person is told to connect it from settings" OAUTH_LINK_REQUIRED "$(json error.code <<<"$(body)")"

echo
echo "connecting and disconnecting"
request GET /api/v1/auth/oauth '' "$TA" >/dev/null
check "status lists the providers on offer" "2" "$(python3 -c "import json,sys;print(len(json.load(sys.stdin)['providers']))" <<<"$(body)")"
check "  confirming asks for the password" password "$(json confirmWith <<<"$(body)")"
code="$(request POST /api/v1/auth/oauth/google/link/nonce "$(obj currentPassword wrong)" "$TA")"
check "a wrong password is refused" 400 "$code"
code="$(request POST /api/v1/auth/oauth/google/link/nonce "$(obj currentPassword "$PASSWORD")" "$TA")"
check "a link nonce is issued" 200 "$code"
LINK_NONCE="$(json nonce <<<"$(body)")"
code="$(request POST /api/v1/auth/oauth/google/token "$(obj idToken "$(mint google "$GOOGLE_ANDROID" "$LINK_NONCE" "$A_EMAIL")" nonce "$LINK_NONCE")")"
check "a link nonce cannot sign anybody in" 401 "$code"
code="$(request POST /api/v1/auth/oauth/google/link/nonce "$(obj currentPassword "$PASSWORD")" "$TA")"
LINK_NONCE="$(json nonce <<<"$(body)")"
code="$(request POST /api/v1/auth/oauth/google/link "$(obj idToken "$(mint google "$GOOGLE_ANDROID" "$LINK_NONCE" "$A_EMAIL")" nonce "$LINK_NONCE")" "$G_TOKEN")"
check "another account cannot redeem it" 401 "$code"
code="$(request POST /api/v1/auth/oauth/google/link/nonce "$(obj currentPassword "$PASSWORD")" "$TA")"
LINK_NONCE="$(json nonce <<<"$(body)")"
code="$(request POST /api/v1/auth/oauth/google/link "$(obj idToken "$(mint google "$GOOGLE_ANDROID" "$LINK_NONCE" "$G_EMAIL")" nonce "$LINK_NONCE")" "$TA")"
check "a Google account already connected elsewhere is refused" 422 "$code"
code="$(request POST /api/v1/auth/oauth/google/link/nonce "$(obj currentPassword "$PASSWORD")" "$TA")"
LINK_NONCE="$(json nonce <<<"$(body)")"
code="$(request POST /api/v1/auth/oauth/google/link "$(obj idToken "$(mint google "$GOOGLE_ANDROID" "$LINK_NONCE" "$A_EMAIL")" nonce "$LINK_NONCE")" "$TA")"
check "the owner's own Google account connects" 200 "$code"
request GET /api/v1/auth/oauth '' "$TA" >/dev/null
check "  and is listed" GOOGLE "$(json connected.0.provider <<<"$(body)")"
nexora_clear_rate_limits
code="$(native_sign_in google "$GOOGLE_ANDROID" "$A_EMAIL")"
check "now Google signs that account in" AUTHENTICATED "$(json status <<<"$(body)")"
check "  the right one" "oa${SUFFIX:0:14}" "$(handle_of "$(json tokens.accessToken <<<"$(body)")")"
ALERT="$(nexora_mail_variable "$APP_LOG" "$A_EMAIL" auth.account-connected providerName 2>/dev/null \
  || nexora_mailpit_text "$A_EMAIL" | grep -oE 'Your Google account was just connected' | head -1)"
[[ -n "$ALERT" ]] && ok "the account's email was told" || bad "no account-connected mail for $A_EMAIL"

code="$(request POST /api/v1/auth/oauth/google/unlink '{}' "$G_TOKEN")"
check "the only way into an account cannot be disconnected" 409 "$code"
code="$(request POST /api/v1/auth/oauth/google/unlink "$(obj currentPassword "$PASSWORD")" "$TA")"
check "a connected provider can be disconnected" 204 "$code"
code="$(native_sign_in google "$GOOGLE_ANDROID" "$A_EMAIL")"
check "  after which it no longer signs in" 409 "$code"

echo
echo "Apple, and a second factor"
P_EMAIL="apple_${SUFFIX}@privaterelay.test"
nexora_clear_rate_limits
code="$(native_sign_in apple "$APPLE_APP" "$P_EMAIL")"
check "an Apple token with a hashed nonce is accepted" SIGNUP_REQUIRED "$(json status <<<"$(body)")"
TICKET="$(json signup.ticket <<<"$(body)")"
code="$(request POST /api/v1/auth/oauth/signup "$(obj ticket "$TICKET" handle "oap${SUFFIX:0:13}" displayName "Apple Person" birthDate 1991-05-06 countryCode IN)")"
check "the Apple account is created" 200 "$code"
AP_TOKEN="$(json tokens.accessToken <<<"$(body)")"
code="$(request POST /api/v1/auth/mfa/totp '' "$AP_TOKEN")"; SECRET="$(json secret <<<"$(body)")"
code="$(request POST /api/v1/auth/mfa/totp/confirm "$(obj code "$(totp "$SECRET")")" "$AP_TOKEN")"
check "it enrols an authenticator" 200 "$code"
code="$(native_sign_in apple "$APPLE_APP" "$P_EMAIL")"
check "Apple sign-in now stops at the second factor" MFA_REQUIRED "$(json status <<<"$(body)")"
TICKET="$(json mfa.mfaTicket <<<"$(body)")"
sleep 31
code="$(request POST /api/v1/auth/mfa "$(obj mfaTicket "$TICKET" code "$(totp "$SECRET")")")"
check "TOTP completes it" 200 "$code"
amr="$(nexora_psql_raw -tAq -c "SELECT array_to_string(auth_methods, ',') FROM auth_session WHERE user_id=(SELECT id FROM identity_user WHERE handle='oap${SUFFIX:0:13}') ORDER BY created_at DESC LIMIT 1" | tr -d '[:space:]')"
check "  the session says oauth + otp" "oauth,otp" "$amr"
nexora_clear_rate_limits

echo
echo "----------------------------------------------"
printf 'passed: %d   failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]] || exit 1
