#!/usr/bin/env bash
# Fixed Maven setup tasks only. Never retries scanners, API startup or browser tests.
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../backend"
build=(mvn -B --no-transfer-progress -pl api -am package -DskipTests)
artifact=org.apache.maven.plugins:maven-jar-plugin
version=3.4.2
label='JAR'
sbom=
unknown_task() {
  printf 'Unknown Maven setup task.\n' >&2
  exit 2
}
if (( $# != 0 )); then
  (( $# == 1 )) || unknown_task
  case "$1" in
    --cyclonedx-sbom)
      artifact=org.cyclonedx:cyclonedx-maven-plugin
      version=2.9.3
      label='CycloneDX'
      sbom=target/bom.json
      build=(mvn -B --no-transfer-progress "$artifact:$version:makeAggregateBom"
             -DskipTests -DoutputFormat=json -DoutputName=bom)
      ;;
    --k6-package|--browser-realtime-package)
      build=(mvn -B --no-transfer-progress -pl realtime -am package -DskipTests)
      ;;
    *) unknown_task ;;
  esac
fi

log=$(mktemp)
cleanup() {
  local status=$?
  rm -f -- "$log"
  if (( status != 0 )) && [[ -n "$sbom" ]]; then rm -f -- "$sbom"; fi
}
trap cleanup EXIT

# Maven's successful pinned aggregate goal supplies coverage. This checks the
# expected fresh root graph exists, not that any vulnerability is absent.
verify_aggregate_sbom() {
  python3 -I - "$sbom" <<'PYTHON'
import json
import pathlib
import sys

try:
    source = pathlib.Path(sys.argv[1])
    if source.is_symlink() or not source.is_file():
        raise ValueError
    with source.open(encoding="utf-8") as stream:
        document = json.load(stream)

    metadata = document["metadata"]
    components = document["components"]
    dependencies = document["dependencies"]
    properties = metadata["properties"]
    if not (
        document["bomFormat"] == "CycloneDX"
        and isinstance(metadata["component"], dict)
        and metadata["component"].get("group") == "com.nexora"
        and metadata["component"].get("name") == "nexora-backend"
        and isinstance(components, list) and components
        and all(isinstance(item, dict) and item.get("purl") for item in components)
        and isinstance(dependencies, list) and dependencies
        and all(isinstance(item, dict) and item.get("ref") for item in dependencies)
        and any(
            isinstance(prop, dict) and prop.get("name") == "maven.goal"
            and prop.get("value") == "makeAggregateBom"
            for prop in properties
        )
    ):
        raise ValueError
except (OSError, ValueError, KeyError, TypeError):
    print("::error::Maven did not produce a fresh aggregate CycloneDX dependency graph.", file=sys.stderr)
    raise SystemExit(1)
PYTHON
}

# Only the exact canonical-Central plugin transfer failure is retryable.
# Each invocation reads only the diagnostics for its own failed attempt.
is_central_plugin_throttle() {
  LC_ALL=C awk -v artifact="$artifact" -v version="$version" '
    BEGIN {
      pom = artifact ":pom:" version
      heading = "Plugin " artifact ":" version " or one of its dependencies could not be resolved:"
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
  # Reject stale or partial earlier attempts rather than sending them to OSV.
  if [[ -n "$sbom" ]]; then rm -f -- "$sbom"; fi
  if "${build[@]}" 2>&1 | tee "$log"; then
    if [[ -n "$sbom" ]]; then verify_aggregate_sbom; fi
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
  printf 'Maven Central rate-limited the %s plugin. Retrying this setup build in %s seconds.\n' "$label" "$delay" >&2
  sleep "$delay"
done
