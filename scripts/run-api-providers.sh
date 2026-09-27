#!/usr/bin/env bash
# Runs the API with every outbound provider pointed at a local stand-in, so the email and push pipelines can be
# exercised end to end without credentials:
#
#   mail  -> SMTP to Mailpit (docker compose service `mailpit`, UI on http://localhost:8025)
#   push  -> scripts/dev/mock-push-provider.py on :18090, with throwaway keys generated here
#   sms   -> Twilio's Messages API on the same mock
#   scan  -> clamd on :3310 when the `scanning` compose profile is running
#
# Usage:
#   python3 scripts/dev/mock-push-provider.py 18090 &
#   scripts/run-api-providers.sh [--no-install]
#
# The keys are generated fresh into a temp dir on every run and are worthless outside this process. This script
# is for local development only; production reads real credentials from the secret manager.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEYS="$(mktemp -d)"

openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$KEYS/fcm.pem" 2>/dev/null
# Named-curve PKCS#8, which is what Apple issues. (`genpkey` on LibreSSL emits explicit curve parameters.)
openssl ecparam -name prime256v1 -genkey -noout -param_enc named_curve 2>/dev/null \
  | openssl pkcs8 -topk8 -nocrypt > "$KEYS/apns.p8"
FCM_JSON="$(python3 -c "
import json,base64,sys
print(base64.b64encode(json.dumps({'type':'service_account','client_email':'local@mock.iam.gserviceaccount.com',
  'private_key':open('$KEYS/fcm.pem').read(),'token_uri':'http://127.0.0.1:18090/token'}).encode()).decode())")"

export NEXORA_MAIL_PROVIDER=smtp SMTP_HOST=localhost SMTP_PORT=1025 SMTP_STARTTLS=false
export NEXORA_FCM_PROJECT_ID=nexora-local NEXORA_FCM_SERVICE_ACCOUNT_JSON="$FCM_JSON"
export NEXORA_FCM_ENDPOINT=http://127.0.0.1:18090 NEXORA_FCM_TOKEN_ENDPOINT=http://127.0.0.1:18090/token
export NEXORA_APNS_TEAM_ID=TEAMLOCAL1 NEXORA_APNS_KEY_ID=KEYLOCAL01 NEXORA_APNS_BUNDLE_ID=com.nexora.app
export NEXORA_APNS_PRIVATE_KEY="$(base64 < "$KEYS/apns.p8" | tr -d '\n')"
export NEXORA_APNS_ENDPOINT=http://127.0.0.1:18090
# Twilio's Messages API, answered by the same mock. The sid only has to be well-formed.
export NEXORA_SMS_PROVIDER=twilio TWILIO_ACCOUNT_SID="AC$(printf '0%.0s' {1..32})" TWILIO_AUTH_TOKEN=local-mock-token
export TWILIO_FROM_NUMBER=+15005550006 NEXORA_TWILIO_ENDPOINT=http://127.0.0.1:18090

# Google and Apple sign-in, answered by scripts/dev/mock-oauth-provider.py on :18091.
OAUTH=http://127.0.0.1:18091
openssl ecparam -name prime256v1 -genkey -noout -param_enc named_curve 2>/dev/null \
  | openssl pkcs8 -topk8 -nocrypt > "$KEYS/apple-signin.p8"
export NEXORA_GOOGLE_CLIENT_ID=nexora-web.local.apps NEXORA_GOOGLE_CLIENT_SECRET=local-mock-secret
export NEXORA_GOOGLE_NATIVE_CLIENT_IDS=nexora-android.local.apps
export NEXORA_GOOGLE_AUTHORIZATION_ENDPOINT="$OAUTH/google/authorize" NEXORA_GOOGLE_TOKEN_ENDPOINT="$OAUTH/google/token"
export NEXORA_GOOGLE_JWKS_URI="$OAUTH/google/jwks" NEXORA_GOOGLE_ISSUER="$OAUTH/google"
export NEXORA_APPLE_SERVICES_ID=com.nexora.web.local NEXORA_APPLE_BUNDLE_IDS=com.nexora.app
export NEXORA_APPLE_TEAM_ID=TEAMLOCAL1 NEXORA_APPLE_KEY_ID=SIWALOCAL1
export NEXORA_APPLE_PRIVATE_KEY="$(base64 < "$KEYS/apple-signin.p8" | tr -d '\n')"
export NEXORA_APPLE_AUTHORIZATION_ENDPOINT="$OAUTH/apple/authorize" NEXORA_APPLE_TOKEN_ENDPOINT="$OAUTH/apple/token"
export NEXORA_APPLE_JWKS_URI="$OAUTH/apple/jwks" NEXORA_APPLE_ISSUER="$OAUTH/apple"

# ClamAV, when the opt-in container is up (docker compose --profile scanning up -d clamav).
if printf 'zVERSION\0' | nc -w 2 localhost 3310 >/dev/null 2>&1; then
  export NEXORA_MALWARE_SCANNER=clamav NEXORA_CLAMAV_HOST=localhost NEXORA_CLAMAV_PORT=3310
fi

# The values are in the environment now; the files are not needed and are not left behind.
rm -rf "$KEYS"
exec bash "$REPO_ROOT/scripts/run-api.sh" "$@"
