#!/usr/bin/env bash
# One-time, build-only test-bundle control. No store credentials or upload.
set -euo pipefail
umask 077
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${GITHUB_REPOSITORY:-} == ankitraj6767/nexora && ${GITHUB_EVENT_NAME:-} == push &&
   ${GITHUB_REF:-} == refs/heads/main && ${GITHUB_RUN_ATTEMPT:-} == 1 ]]
[[ $(git show -s --format=%P HEAD) == a873c05d00a83a324db5ff7ee2d11ba25a2bf48b &&
   $(git rev-parse HEAD) == "${GITHUB_WORKFLOW_SHA:?}" &&
   $(git rev-parse HEAD) == "${GITHUB_SHA:?}" ]]
[[ $(git diff --no-renames --name-only HEAD^ HEAD) == $'.github/workflows/ci.yml\napps/mobile/tool/qualify_warm_bundle.sh' ]]
[[ -d "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-/nonexistent}}" &&
   -s build/app/outputs/flutter-apk/app-release.apk ]]
unset NEXORA_ANDROID_KEYSTORE_PATH NEXORA_ANDROID_KEYSTORE_PASSWORD NEXORA_ANDROID_KEY_ALIAS NEXORA_ANDROID_KEY_PASSWORD
work=$(mktemp -d "${RUNNER_TEMP:?}/nexora-warm-bundle.XXXXXX")
phase=setup
cleanup() {
    local result=$?
    trap - EXIT
    cd -- "$RUNNER_TEMP"
    rm -rf -- "$work"
    [[ ! -e "$work" && ! -L "$work" ]] || result=1
    if [[ "$result" != 0 ]]; then
        printf 'Warm test bundle did not qualify (phase: %s).\n' "$phase" >&2
    fi
    exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
lock=5be793ebb245d54d79beaf478b26c5d6d2c939ad
[[ $(git hash-object pubspec.lock) == "$lock" ]]
classify_build() {
    local log=$1
    if grep -Eqi 'Unsupported class file major version|requires Java|invalid source release|kotlin.*incompatible' "$log"; then
        printf '%s\n' toolchain-version
    elif grep -Eqi 'licenses have not been accepted|license.*not accepted|NDK.*not (found|installed)|missing.*platforms;android' "$log"; then
        printf '%s\n' sdk-or-ndk
    elif grep -Eqi 'OutOfMemoryError|GC overhead limit|No space left on device|ENOSPC|daemon disappeared' "$log"; then
        printf '%s\n' runner-resources
    elif grep -Eqi 'Failed to (read|load) key|Keystore.*(invalid|tampered)|validateSigning.*FAILED|signReleaseBundle.*FAILED' "$log"; then
        printf '%s\n' build-signing
    elif grep -Eqi 'Could not (resolve|download|find).*|Received status code (429|5[0-9]{2})|Connection timed out' "$log"; then
        printf '%s\n' dependency-resolution
    elif grep -Eqi 'mergeReleaseResources.*FAILED|processReleaseResources.*FAILED|AAPT: error' "$log"; then
        printf '%s\n' android-resources
    elif grep -Eqi 'Target kernel_snapshot.*failed|compileFlutterBuildRelease.*FAILED' "$log"; then
        printf '%s\n' flutter-compilation
    else
        printf '%s\n' unclassified
    fi
}
phase=warm-app-bundle
if ! flutter --no-version-check build appbundle --release --no-pub > "$work/build.log" 2>&1; then
    printf 'Bundle compilation category: %s.\n' "$(classify_build "$work/build.log")" >&2
    exit 1
fi
aab=build/app/outputs/bundle/release/app-release.aab
[[ -s "$aab" && ! -L "$aab" && $(git hash-object pubspec.lock) == "$lock" ]]
phase=split-test-signing
openssl rand -hex 24 > "$work/password"
keytool -genkeypair -storetype PKCS12 -keystore "$work/test-only.p12" \
    -storepass:file "$work/password" -keypass:file "$work/password" \
    -alias test -keyalg RSA -keysize 2048 -validity 2 \
    -dname 'CN=Nexora Disposable Split Test' > "$work/key.log" 2>&1
phase=bundletool
jar="$work/bundletool.jar"
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 2 \
  --output "$jar" https://github.com/google/bundletool/releases/download/1.18.3/bundletool-all-1.18.3.jar
printf '%s  %s\n' a099cfa1543f55593bc2ed16a70a7c67fe54b1747bb7301f37fdfd6d91028e29 "$jar" | sha256sum --check --status
phase=bundle-config
java -jar "$jar" validate --bundle="$aab" > "$work/validate.log" 2>&1
java -jar "$jar" dump config --bundle="$aab" > "$work/config.log" 2>&1
grep -qw PAGE_ALIGNMENT_16K "$work/config.log"
for abi in arm64-v8a x86_64; do
  phase="$abi-split"
  printf '{"supportedAbis":["%s"],"supportedLocales":["en-US"],"screenDensity":420,"sdkVersion":35}\n' "$abi" > "$work/device.json"
  java -jar "$jar" build-apks --bundle="$aab" --output="$work/$abi.apks" \
    --device-spec="$work/device.json" --ks="$work/test-only.p12" \
    --ks-key-alias=test --ks-pass="file:$work/password" \
    > "$work/bundletool.log" 2>&1
  python3 -I - "$work/$abi.apks" "$work/$abi.apk" <<'PY'
import io, sys, zipfile
from pathlib import Path
src, dst = map(Path, sys.argv[1:])
native = []
with zipfile.ZipFile(src) as splits:
    apk_entries = [entry for entry in splits.infolist() if entry.filename.endswith(".apk")]
    if not 2 <= len(apk_entries) <= 32 or len({entry.filename for entry in apk_entries}) != len(apk_entries):
        raise SystemExit("Unexpected APK set contents")
    for entry in apk_entries:
        if not 0 < entry.file_size <= 200 * 1024**2:
            raise SystemExit("APK size is outside the diagnostic bound")
        payload = splits.read(entry)
        with zipfile.ZipFile(io.BytesIO(payload)) as apk:
            if any(name.startswith("lib/") and name.endswith(".so") for name in apk.namelist()):
                native.append(payload)
if len(native) != 1:
    raise SystemExit("Expected exactly one native payload APK in the device set")
dst.write_bytes(native[0])
PY
  python3 -B tool/check_apk_16k.py "$work/$abi.apk" --split-abi "$abi"
done
printf '%s\n' 'Test bundle configured for 16 KiB; both synthetic device split sets checked. No uploads or device tests.'
