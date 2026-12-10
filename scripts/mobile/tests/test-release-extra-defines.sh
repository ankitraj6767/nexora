#!/usr/bin/env bash
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
helper="$here/../verify-release-extra-defines.sh"
out="$(mktemp)"
trap 'rm -f "$out"' EXIT
count=0
accept() {
  if ! MOBILE_EXTRA_DART_DEFINES="$1" bash "$helper" >"$out" 2>&1 || [[ -s "$out" ]]; then
    printf '%s\n' 'Expected valid optional defines to pass without logging' >&2
    exit 1
  fi
  count=$((count + 1))
}
reject() {
  if MOBILE_EXTRA_DART_DEFINES="$1" bash "$helper" >"$out" 2>&1 ||
      ! grep -Fq "$2" "$out" || grep -Fq 'synthetic-private-value' "$out"; then
    printf '%s\n' 'Expected invalid optional defines to fail without logging values' >&2
    exit 1
  fi
  count=$((count + 1))
}
accept ''
accept 'NEXORA_FIREBASE_ANDROID_APP_ID=synthetic-private-value NEXORA_GOOGLE_SERVER_CLIENT_ID=synthetic-private-value'
accept $'NEXORA_PASSKEY_RP_ID=example.test\nNEXORA_FIREBASE_API_KEY=star*=synthetic-private-value=='
accept 'TEST_EMPTY_VALUE= TEST_FUTURE_VALUE=abc=def'
for key in NEXORA_API_URL NEXORA_REALTIME_URL NEXORA_WEB_URL NEXORA_APP_VERSION; do
  reject "OTHER=value $key=synthetic-private-value" 'contains a release-owned setting'
  reject "OTHER=value"$'\n'"${key}=" 'contains a release-owned setting'
done
reject 'not-a-pair' 'must contain whitespace-separated KEY=VALUE pairs'
reject '=synthetic-private-value' 'must contain whitespace-separated KEY=VALUE pairs'
reject 'WRONG-KEY=synthetic-private-value' 'must contain whitespace-separated KEY=VALUE pairs'
reject '--dart-define=NEXORA_API_URL=synthetic-private-value' 'must contain whitespace-separated KEY=VALUE pairs'
accept 'TEST_KEY=one TEST_KEY_LONG=two TEST_KEY_2=three'
accept 'TEST_KEY_LONG=one TEST_KEY=two'
reject 'TEST_DUP=synthetic-private-value TEST_DUP=second' 'contains a duplicate setting'
reject $'TEST_DUP=first\nOTHER=value\tTEST_DUP=synthetic-private-value' 'contains a duplicate setting'
reject 'TEST_DUP= TEST_DUP=' 'contains a duplicate setting'
reject 'TEST_DUP=same TEST_DUP=same' 'contains a duplicate setting'
printf '%d release define validation checks passed\n' "$count"
