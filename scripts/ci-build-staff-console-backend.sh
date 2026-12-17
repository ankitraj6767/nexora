#!/usr/bin/env bash
# Static backend compile and Staff-console fixture setup. Never retries API startup or tests.
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../backend"
log=$(mktemp)
trap 'rm -f -- "$log"' EXIT

build=(mvn -B --no-transfer-progress -Dstyle.color=never -pl api -am install -DskipTests)

# Classify only the two exact canonical-Central install-plugin diagnostics.
# Each invocation reads only its own failed attempt, and other errors fail closed.
classify_install_plugin_resolution() {
  LC_ALL=C awk '
    BEGIN {
      artifact = "org.apache.maven.plugins:maven-install-plugin"
      pom = artifact ":pom:3.1.4"
      jar = artifact ":jar:3.1.4"
      missing_pom = "[WARNING] The POM for " jar " is missing, no dependency information available"
      missing_jar = "Could not find artifact " jar " in central (https://repo.maven.apache.org/maven2)"
      heading = "Plugin " artifact ":3.1.4 or one of its dependencies could not be resolved:"
      detail = "The following artifacts could not be resolved: " pom " (absent): "
      detail = detail "Could not transfer artifact " pom " from/to central "
      detail = detail "(https://repo.maven.apache.org/maven2): "
      detail = detail "status code: 429, reason phrase: Too Many Requests (429)"
    }
    { gsub(/\033\[[0-9;]*m/, "") }
    $0 == missing_pom { pom_missing++ }
    /^\[ERROR\]/ {
      sub(/^\[ERROR\][[:space:]]*/, "")
      sub(/[[:space:]]+$/, "")
      if ($0 == heading) { plugin++; next }
      if ($0 == detail) { transfer++; next }
      if ($0 == missing_jar) { jar_missing++; next }
      if ($0 == "" || $0 == "-> [Help 1]") next
      if ($0 == "To see the full stack trace of the errors, re-run Maven with the -e switch.") next
      if ($0 == "Re-run Maven using the -X switch to enable full debug logging.") next
      if ($0 == "For more information about the errors and possible solutions, please read the following articles:") next
      if ($0 ~ /^\[Help 1\] https?:\/\/cwiki\.apache\.org\/confluence\/display\/MAVEN\/PluginResolutionException$/) next
      other++
    }
    /^\[FATAL\]/ { other++ }
    END {
      if (plugin != 1 || other != 0) exit
      if (transfer == 1 && jar_missing == 0) print "throttle"
      if (transfer == 0 && jar_missing == 1 && pom_missing == 1) print "missing-release"
    }
  ' "$log"
}

refresh_cached_release=()
for attempt in 1 2 3; do
  if "${build[@]}" "${refresh_cached_release[@]}" 2>&1 | tee "$log"; then
    exit 0
  else
    status=("${PIPESTATUS[@]}")
  fi

  # A log write error or a terminated Maven is not a registry failure.
  if (( status[1] != 0 )); then
    if (( status[0] != 0 )); then exit "${status[0]}"; fi
    exit "${status[1]}"
  fi
  if (( status[0] != 1 || attempt == 3 || ${#refresh_cached_release[@]} != 0 )); then
    exit "${status[0]}"
  fi

  if ! resolution=$(classify_install_plugin_resolution); then
    exit "${status[0]}"
  fi
  if [[ $resolution == missing-release && ${CI_MAVEN_RESTORED_CACHE_HIT:-} == true ]]; then
    # Only static CI opts in after an exact Maven cache hit. Ask Maven to recheck
    # missing releases without deleting cache entries, changing mirrors or versions.
    printf 'Maven could not resolve the install plugin after cache restore. Rechecking missing releases once.\n' >&2
    refresh_cached_release=(-U)
    continue
  fi
  if [[ $resolution != throttle ]]; then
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
