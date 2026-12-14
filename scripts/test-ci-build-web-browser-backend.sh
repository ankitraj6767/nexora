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
[ "$#" = 7 ]
[[ "$1" == -B && "$2" == --no-transfer-progress && "$3" == -pl &&
   "$4" == api && "$5" == -am && "$6" == package && "$7" == -DskipTests ]]
printf '.\n' >> "$ATTEMPTS"
if [ "$(wc -l < "$ATTEMPTS")" -gt 1 ]; then
  exit "$SECOND_EXIT"
fi
case "$CASE" in
  success) exit 0 ;;
  compile) printf '%s\n' '[ERROR] Compilation failure'; exit 1 ;;
esac

artifact=org.apache.maven.plugins:maven-jar-plugin
version=3.4.2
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
[[ "$#" == 1 && "$1" == 15 ]]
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
  local name="$1" expected_status="$2" expected_attempts="$3" expected_sleeps="$4" second="${5:-0}" status=0
  : > "$sandbox/attempts"
  : > "$sandbox/sleeps"
  PATH="$sandbox/bin:$PATH" CASE="$name" SECOND_EXIT="$second" REAL_TEE="$real_tee" \
    EXPECTED_BACKEND="$sandbox/repo/backend" ATTEMPTS="$sandbox/attempts" SLEEPS="$sandbox/sleeps" \
    bash "$sandbox/repo/scripts/ci-build-web-browser-backend.sh" >"$sandbox/out" 2>&1 || status=$?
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
