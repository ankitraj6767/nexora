#!/usr/bin/env bash
# Staff-console fixture setup only. This never retries API startup or tests.
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../backend"
log=$(mktemp)
trap 'rm -f -- "$log"' EXIT

build=(mvn -B --no-transfer-progress -Dstyle.color=never -pl api -am install -DskipTests)

# Only the exact canonical-Central plugin transfer failure is retryable.
# Each invocation reads only the diagnostics for its own failed attempt.
is_central_plugin_throttle() {
  LC_ALL=C awk '
    BEGIN {
      artifact = "org.apache.maven.plugins:maven-install-plugin"
      pom = artifact ":pom:3.1.4"
      heading = "Plugin " artifact ":3.1.4 or one of its dependencies could not be resolved:"
      detail = "The following artifacts could not be resolved: " pom " (absent): "
      detail = detail "Could not transfer artifact " pom " from/to central "
      detail = detail "(https://repo.maven.apache.org/maven2): "
      detail = detail "status code: 429, reason phrase: Too Many Requests (429)"
    }
    { gsub(/\033\[[0-9;]*m/, "") }
    /^\[ERROR\]/ {
      sub(/^\[ERROR\][[:space:]]*/, "")
      sub(/[[:space:]]+$/, "")
      if ($0 == heading) { plugin++; next }
      if ($0 == detail) { transfer++; next }
      if ($0 == "" || $0 == "-> [Help 1]") next
      if ($0 == "To see the full stack trace of the errors, re-run Maven with the -e switch.") next
      if ($0 == "Re-run Maven using the -X switch to enable full debug logging.") next
      if ($0 == "For more information about the errors and possible solutions, please read the following articles:") next
      if ($0 ~ /^\[Help 1\] https?:\/\/cwiki\.apache\.org\/confluence\/display\/MAVEN\/PluginResolutionException$/) next
      other++
    }
    /^\[FATAL\]/ { other++ }
    END { exit !(plugin == 1 && transfer == 1 && other == 0) }
  ' "$log"
}

for attempt in 1 2 3; do
  if "${build[@]}" 2>&1 | tee "$log"; then
    exit 0
  else
    status=("${PIPESTATUS[@]}")
  fi

  # A log write error or a terminated Maven is not a registry failure.
  if (( status[1] != 0 )); then
    if (( status[0] != 0 )); then exit "${status[0]}"; fi
    exit "${status[1]}"
  fi
  if (( status[0] != 1 || attempt == 3 )) || ! is_central_plugin_throttle; then
    exit "${status[0]}"
  fi

  # Space out competing hosted jobs rather than repeating the same 15s cadence.
  if (( attempt == 1 )); then
    delay=$((20 + RANDOM % 11))
  else
    delay=$((60 + RANDOM % 21))
  fi
  printf 'Maven Central rate-limited the install plugin. Retrying this setup build in %s seconds.\n' "$delay" >&2
  sleep "$delay"
done
