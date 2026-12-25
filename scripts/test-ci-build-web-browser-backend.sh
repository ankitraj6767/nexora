#!/usr/bin/env bash
# Offline fixture for ci-build-web-browser-backend.sh. Does not invoke real Maven or contact Central.
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
sandbox="$(mktemp -d)"
trap 'rm -rf -- "$sandbox"' EXIT
mkdir -p "$sandbox/bin" "$sandbox/repo/scripts" "$sandbox/repo/backend"
cp -- "$root/scripts/ci-build-web-browser-backend.sh" "$sandbox/repo/scripts/"

cat >"$sandbox/bin/mvn" <<'MAVEN'
#!/usr/bin/env bash
set -euo pipefail
[ "$PWD" = "$EXPECTED_BACKEND" ]
[ "$1" = -B ] && [ "$2" = --no-transfer-progress ]
artifact=org.apache.maven.plugins:maven-jar-plugin
version=3.4.2
if [ "$MODE" = sbom ]; then
  artifact=org.cyclonedx:cyclonedx-maven-plugin
  version=2.9.3
  [ "$#" = 6 ]
  [[ "$3" == "$artifact:$version:makeAggregateBom" && "$4" == -DskipTests &&
     "$5" == -DoutputFormat=json && "$6" == -DoutputName=bom ]]
  [ ! -e target/bom.json ] || exit 92
else
  reactor=api
  if [[ "$MODE" == k6 || "$MODE" == browser-realtime ]]; then reactor=realtime; fi
  [ "$#" = 7 ]
  [[ "$3" == -pl && "$4" == "$reactor" && "$5" == -am && "$6" == package && "$7" == -DskipTests ]]
fi
write_sbom() {
  if [ "$MODE" = sbom ]; then
    mkdir -p target
    cat > target/bom.json <<'JSON'
{"bomFormat":"CycloneDX","metadata":{"component":{"group":"com.nexora","name":"nexora-backend"},"properties":[{"name":"maven.goal","value":"makeAggregateBom"}]},"components":[{"purl":"pkg:maven/example/component@1"}],"dependencies":[{"ref":"pkg:maven/example/component@1"}]}
JSON
  fi
}
printf '.\n' >> "$ATTEMPTS"
case "$CASE" in
  persistent-429) ;;
  *)
    if [ "$(wc -l < "$ATTEMPTS")" -gt 1 ]; then
      if [ "$SECOND_EXIT" = 0 ]; then write_sbom; fi
      exit "$SECOND_EXIT"
    fi ;;
esac
case "$CASE" in
  success) write_sbom; exit 0 ;;
  compile) printf '%s\n' '[ERROR] Compilation failure'; exit 1 ;;
  stale-missing) exit 0 ;;
  invalid-json) mkdir -p target; printf '%s' '{' > target/bom.json; exit 0 ;;
  partial) mkdir -p target; printf '%s' '{"bomFormat":"CycloneDX"}' > target/bom.json; exit 0 ;;
  partial-then-429) mkdir -p target; printf '%s' '{' > target/bom.json ;;
esac


pom="$artifact:pom:$version"
origin='https://repo.maven.apache.org/maven2'
reason='status code: 429, reason phrase: Too Many Requests (429)'
case "$CASE" in
  wrong-artifact)
    artifact=org.apache.maven.plugins:maven-install-plugin
    version=3.1.4
    pom="$artifact:pom:$version" ;;
  wrong-origin) origin='https://example.invalid/maven2' ;;
  auth) reason='status code: 401, reason phrase: Unauthorized (401)' ;;
  forbidden) reason='status code: 403, reason phrase: Forbidden (403)' ;;
  wrong-packaging) pom="$artifact:jar:$version" ;;
esac
printf '\033[1;31m[ERROR]\033[m Plugin %s:%s or one of its dependencies could not be resolved:\n' "$artifact" "$version"
if [ "$CASE" = no-transport-evidence ]; then
  printf '[ERROR] \tCould not find artifact %s:jar:%s in central (%s)\n' "$artifact" "$version" "$origin"
else
  printf '[ERROR] \tThe following artifacts could not be resolved: %s (absent): Could not transfer artifact %s from/to central (%s): %s\n' \
    "$pom" "$pom" "$origin" "$reason"
fi
printf '%s\n' '[ERROR] -> [Help 1]' \
  '[ERROR] To see the full stack trace of the errors, re-run Maven with the -e switch.' \
  '[ERROR] Re-run Maven using the -X switch to enable full debug logging.' \
  '[ERROR] [Help 1] http://cwiki.apache.org/confluence/display/MAVEN/PluginResolutionException'
case "$CASE" in
  mixed) printf '%s\n' '[ERROR] Compilation failure' ;;
  fatal) printf '%s\n' '[FATAL] Non-resolvable parent POM' ;;
  killed) exit 143 ;;
esac
exit 1
MAVEN

cat >"$sandbox/bin/sleep" <<'SLEEP'
#!/usr/bin/env bash
set -euo pipefail
[[ "$#" == 1 ]]
if [[ ! -s "$SLEEPS" ]]; then
  (( $1 >= 20 && $1 <= 30 ))
else
  (( $1 >= 60 && $1 <= 80 ))
fi
printf '.\n' >> "$SLEEPS"
SLEEP
cat >"$sandbox/bin/tee" <<'TEE'
#!/usr/bin/env bash
set -euo pipefail
if [ "$CASE" = log-error ]; then
  cat >/dev/null
  exit 7
fi
exec "$REAL_TEE" "$@"
TEE
chmod 0700 "$sandbox/bin/"*
real_tee="$(command -v tee)"

test_case() {
  local name="$1" expected_status="$2" expected_attempts="$3" expected_sleeps="$4" second="${5:-0}"
  local mode="${6:-web}" status=0
  local args=()
  case "$mode" in
    sbom) args=(--cyclonedx-sbom) ;;
    k6) args=(--k6-package) ;;
    browser-realtime) args=(--browser-realtime-package) ;;
  esac
  rm -rf -- "$sandbox/repo/backend/target"
  if [[ "$name" == stale-missing ]]; then
    mkdir -p "$sandbox/repo/backend/target"
    printf '%s\n' '{"stale":true}' > "$sandbox/repo/backend/target/bom.json"
  fi
  : > "$sandbox/attempts"
  : > "$sandbox/sleeps"
  PATH="$sandbox/bin:$PATH" CASE="$name" MODE="$mode" SECOND_EXIT="$second" REAL_TEE="$real_tee" \
    EXPECTED_BACKEND="$sandbox/repo/backend" ATTEMPTS="$sandbox/attempts" SLEEPS="$sandbox/sleeps" \
    bash "$sandbox/repo/scripts/ci-build-web-browser-backend.sh" "${args[@]}" >"$sandbox/out" 2>&1 || status=$?
  if [[ "$mode" == sbom ]]; then
    if (( expected_status == 0 )); then
      [[ -s "$sandbox/repo/backend/target/bom.json" ]]
    else
      [[ ! -e "$sandbox/repo/backend/target/bom.json" ]]
    fi
  fi
  if (( status != expected_status || $(wc -l < "$sandbox/attempts") != expected_attempts ||
      $(wc -l < "$sandbox/sleeps") != expected_sleeps )); then
    printf 'FAIL: %s (exit %s, attempts %s, delays %s)\n' "$name" "$status" \
      "$(wc -l < "$sandbox/attempts")" "$(wc -l < "$sandbox/sleeps")" >&2
    exit 1
  fi
  printf 'PASS: %s\n' "$name"
}
test_case success 0 1 0
test_case exact-429 0 2 1
test_case exact-429 23 2 1 23
test_case compile 1 1 0
test_case mixed 1 1 0
test_case fatal 1 1 0
test_case no-transport-evidence 1 1 0
test_case wrong-artifact 1 1 0
test_case wrong-origin 1 1 0
test_case wrong-packaging 1 1 0
test_case auth 1 1 0
test_case forbidden 1 1 0
test_case killed 143 1 0
test_case log-error 1 1 0
test_case success 0 1 0 0 sbom
test_case exact-429 0 2 1 0 sbom
test_case partial-then-429 0 2 1 0 sbom
test_case persistent-429 1 3 2 0 sbom
test_case wrong-artifact 1 1 0 0 sbom
test_case wrong-origin 1 1 0 0 sbom
test_case wrong-packaging 1 1 0 0 sbom
test_case auth 1 1 0 0 sbom
test_case compile 1 1 0 0 sbom
test_case mixed 1 1 0 0 sbom
test_case fatal 1 1 0 0 sbom
test_case killed 143 1 0 0 sbom
test_case log-error 1 1 0 0 sbom
test_case stale-missing 1 1 0 0 sbom
test_case invalid-json 1 1 0 0 sbom
test_case partial 1 1 0 0 sbom
test_case success 0 1 0 0 k6
test_case exact-429 0 2 1 0 k6
test_case persistent-429 1 3 2 0 k6
test_case wrong-artifact 1 1 0 0 k6
test_case wrong-origin 1 1 0 0 k6
test_case wrong-packaging 1 1 0 0 k6
test_case auth 1 1 0 0 k6
test_case forbidden 1 1 0 0 k6
test_case compile 1 1 0 0 k6
test_case mixed 1 1 0 0 k6
test_case fatal 1 1 0 0 k6
test_case killed 143 1 0 0 k6
test_case log-error 1 1 0 0 k6
test_case success 0 1 0 0 browser-realtime
test_case exact-429 0 2 1 0 browser-realtime
test_case compile 1 1 0 0 browser-realtime
