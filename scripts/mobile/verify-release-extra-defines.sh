#!/usr/bin/env bash
# Optional provider defines may not replace settings owned by the release workflow.
set -euo pipefail
set -f
IFS=$' \t\n'
for pair in ${MOBILE_EXTRA_DART_DEFINES-}; do
  key=${pair%%=*}
  if [[ "$pair" != *=* || ! "$key" =~ ^[A-Z][A-Z0-9_]*$ ]]; then
    printf '%s\n' '::error::MOBILE_EXTRA_DART_DEFINES must contain whitespace-separated KEY=VALUE pairs' >&2
    exit 1
  fi
  case "$key" in
    NEXORA_API_URL|NEXORA_REALTIME_URL|NEXORA_WEB_URL|NEXORA_APP_VERSION)
      printf '%s\n' '::error::MOBILE_EXTRA_DART_DEFINES contains a release-owned setting; use its dedicated release configuration' >&2
      exit 1
      ;;
  esac
done
