#!/usr/bin/env bash
# Synthetic CI only. A separate API process exercises real SMTP and the loopback
# push stand-in without changing the regular log-mail/SMS or OAuth verification lane.
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || "${CI:-}" != true ||
      "${SPRING_DATASOURCE_URL:-}" != jdbc:postgresql://localhost:5432/nexora ||
      "${SPRING_DATASOURCE_USERNAME:-}" != nexora || "${SPRING_DATASOURCE_PASSWORD:-}" != nexora_ci_only ||
      "${REDIS_HOST:-}" != localhost || "${REDIS_PORT:-}" != 6379 ||
      $# -ne 3 || "$1" != java || "$2" != -jar || ! -s "$3" ]]; then
  echo 'Delivery fixture requires isolated CI services and an explicit API JAR' >&2; exit 1
fi
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
umask 077
scratch="$(mktemp -d "${RUNNER_TEMP:?}/nexora-delivery.XXXXXXXX")"
mock_pid=''; api_pid=''
cleanup() {
  for pid in "$api_pid" "$mock_pid"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  done
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export NO_PROXY=127.0.0.1,localhost,::1 no_proxy=127.0.0.1,localhost,::1
# Require a fresh, reachable Mailpit service and refuse an occupied push fixture port.
curl --noproxy '*' -fsS --max-time 5 http://127.0.0.1:8025/api/v1/messages -o "$scratch/mail.json"
python3 - "$scratch/mail.json" <<'PY'
import json, socket, sys
with open(sys.argv[1]) as f:
    mail = json.load(f)
assert mail.get("total") == 0 and mail.get("messages") in ([], None), "Expected a fresh disposable inbox"
with socket.create_connection(("127.0.0.1", 1025), timeout=5) as smtp:
    assert smtp.recv(512).startswith(b"220 "), "Expected local SMTP greeting"
with socket.socket() as probe:
    probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    probe.bind(("127.0.0.1", 18090))
PY
TMPDIR="$scratch" python3 "$ROOT/scripts/dev/mock-push-provider.py" 18090 >"$scratch/mock.log" 2>&1 &
mock_pid=$!
PUSH=http://127.0.0.1:18090
ready=0
for _ in $(seq 1 30); do
  if ! kill -0 "$mock_pid" 2>/dev/null; then
    echo 'Push fixture exited before readiness' >&2; exit 1
  fi
  if curl --noproxy '*' -fsS --max-time 2 "$PUSH/requests" -o "$scratch/push.json" 2>/dev/null &&
     python3 - "$scratch/push.json" <<'PY'
import json, sys
with open(sys.argv[1]) as f:
    assert json.load(f) == []
PY
  then ready=1; break; fi
  sleep 1
done
if [[ "$ready" != 1 ]]; then echo 'Push fixture did not become ready' >&2; exit 1; fi

# These newly generated keys are only for the disposable stand-in; don't print them.
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$scratch/fcm.pem" 2>/dev/null
openssl ecparam -name prime256v1 -genkey -noout -param_enc named_curve 2>/dev/null \
  | openssl pkcs8 -topk8 -nocrypt > "$scratch/apns.p8"
FCM_JSON="$(python3 - "$scratch/fcm.pem" <<'PY'
import json, base64, sys
with open(sys.argv[1]) as f:
    print(base64.b64encode(json.dumps({
        "type": "service_account",
        "client_email": "local@mock.iam.gserviceaccount.com",
        "private_key": f.read(),
        "token_uri": "http://127.0.0.1:18090/token",
    }).encode()).decode())
PY
)"
# Migrations are outside the artifact. Bind both the schema owner and the API
# to the fresh CI database regardless of the shell's launch directory or inherited overrides.
[[ -f "$ROOT/database/migrations/V1001__platform_foundation.sql" ]] ||
  { echo 'Exact checked-out migration directory missing' >&2; exit 1; }
unset SPRING_CONFIG_LOCATION SPRING_CONFIG_ADDITIONAL_LOCATION SPRING_APPLICATION_JSON
export SPRING_PROFILES_ACTIVE=''
export NEXORA_FLYWAY_ENABLED=true SPRING_FLYWAY_ENABLED=true
export NEXORA_FLYWAY_LOCATIONS="filesystem:$ROOT/database/migrations" SPRING_FLYWAY_LOCATIONS="filesystem:$ROOT/database/migrations"
export NEXORA_DB_MIGRATION_URL="$SPRING_DATASOURCE_URL" SPRING_FLYWAY_URL="$SPRING_DATASOURCE_URL"
export NEXORA_DB_MIGRATION_USER="$SPRING_DATASOURCE_USERNAME" SPRING_FLYWAY_USER="$SPRING_DATASOURCE_USERNAME"
export NEXORA_DB_MIGRATION_PASSWORD="$SPRING_DATASOURCE_PASSWORD" SPRING_FLYWAY_PASSWORD="$SPRING_DATASOURCE_PASSWORD"
export NEXORA_DB_REPLICA_URL='' NEXORA_EVENTS_TRANSPORT=inprocess NEXORA_SEARCH_ENGINE=postgres
export SERVER_ADDRESS=127.0.0.1 SERVER_PORT=8080 NEXORA_BOOTSTRAP_ADMIN_ENABLED=false
export NEXORA_STORAGE_PROVIDER=local NEXORA_STORAGE_LOCAL_PATH="$scratch/media"
export NEXORA_MAIL_PROVIDER=smtp SMTP_HOST=127.0.0.1 SMTP_PORT=1025 SMTP_STARTTLS=false SMTP_USERNAME='' SMTP_PASSWORD=''
# An explicit Twilio mode enables only the existing loopback stand-in for the
# synthetic SMS recovery leg. The ordinary independent CI log-SMS lane is unchanged.
case "${NEXORA_SMS_PROVIDER:-log}" in
  log) export NEXORA_SMS_PROVIDER=log ;;
  twilio)
    export NEXORA_SMS_PROVIDER=twilio NEXORA_SMS_ALLOWED_PREFIXES=+1
    export TWILIO_ACCOUNT_SID="AC$(printf '0%.0s' {1..32})" TWILIO_AUTH_TOKEN=local-mock-token
    export TWILIO_FROM_NUMBER=+15005550006 TWILIO_MESSAGING_SERVICE_SID=''
    export NEXORA_TWILIO_ENDPOINT="$PUSH"
    ;;
  *) echo 'Unsupported SMS fixture mode' >&2; exit 1 ;;
esac
export NEXORA_PUSH_PROVIDER=auto
export NEXORA_FCM_PROJECT_ID=nexora-local NEXORA_FCM_SERVICE_ACCOUNT_JSON="$FCM_JSON"
export NEXORA_FCM_ENDPOINT="$PUSH" NEXORA_FCM_TOKEN_ENDPOINT="$PUSH/token"
export NEXORA_APNS_TEAM_ID=TEAMLOCAL1 NEXORA_APNS_KEY_ID=KEYLOCAL01 NEXORA_APNS_BUNDLE_ID=com.nexora.app
export NEXORA_APNS_PRIVATE_KEY="$(base64 < "$scratch/apns.p8" | tr -d '\n')"
export NEXORA_APNS_ENDPOINT="$PUSH"
# Do not inherit any real OAuth settings or test-only feature activations.
export NEXORA_GOOGLE_CLIENT_ID='' NEXORA_GOOGLE_CLIENT_SECRET='' NEXORA_GOOGLE_NATIVE_CLIENT_IDS=''
export NEXORA_APPLE_SERVICES_ID='' NEXORA_APPLE_BUNDLE_IDS='' NEXORA_APPLE_PRIVATE_KEY=''
export NEXORA_GIF_COMMENTS_ENABLED=false NEXORA_GIF_PROVIDER=none NEXORA_COMMUNITY_QUARANTINE_ENABLED=false
rm -- "$scratch/fcm.pem" "$scratch/apns.p8"

"$@" &
api_pid=$!
wait "$api_pid"
