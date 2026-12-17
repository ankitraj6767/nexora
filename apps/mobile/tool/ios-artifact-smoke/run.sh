#!/usr/bin/env bash
# Invoke only after the unchanged, unsigned simulator build in the same checkout.
# No App Store action, signing, account, external fixture, screenshot export, or diagnostic upload.
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
tool_dir="$PWD"
repo="$(git rev-parse --show-toplevel)"
app="$repo/apps/mobile/build/ios/iphonesimulator/Runner.app"
private="$(mktemp -d "${RUNNER_TEMP:?}/nexora-first-screen.XXXXXXXX")"
device=''
cleanup() {
  if [[ -n "$device" ]]; then
    xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
    xcrun simctl delete "$device" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$private"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fail() {
  printf '::error::%s\n' "$1" >&2
  exit 1
}

[[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:?}" ]] || fail 'Simulator checkout is not the expected commit.'
proof="$("$tool_dir/verify.py" manifest "$app" 2>/dev/null)" || fail 'Not the expected unsigned Runner.app.'
test -n "$proof" || fail 'Missing app fingerprint.'

# This private project contains only a blank test host and XCTRunner. It has no Runner target or packages.
# Do not fall back to signing, rebuilding the real app, or using a different runner.
xcodebuild -project "$tool_dir/ArtifactSmoke.xcodeproj" -scheme ArtifactSmoke \
  -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$private/DerivedData" -disableAutomaticPackageResolution \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= DEVELOPMENT_TEAM= \
  build-for-testing >/dev/null 2>&1 || fail 'The unsigned isolated XCUI runner did not build.'
plan="$("$tool_dir/verify.py" test-config "$private/DerivedData/Build/Products" 2>/dev/null)" ||
  fail 'The generated XCUI runner is not isolated from the built app.'
[[ "$("$tool_dir/verify.py" manifest "$app" 2>/dev/null)" == "$proof" ]] ||
  fail 'The isolated test build changed the unsigned Runner.app.'

selection="$(xcrun simctl list -j 2>/dev/null | "$tool_dir/verify.py" select 2>/dev/null)" ||
  fail 'No supported installed iPhone simulator runtime.'
read -r device_type runtime <<< "$selection"
device="$(xcrun simctl create 'Nexora disposable CI' "$device_type" "$runtime" 2>/dev/null)" ||
  fail 'Could not create the disposable simulator.'
if [[ ! "$device" =~ ^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$ ]]; then
  device=''
  fail 'Unexpected disposable simulator reference.'
fi
xcrun simctl boot "$device" >/dev/null 2>&1 || fail 'Could not boot the disposable simulator.'
xcrun simctl bootstatus "$device" -b >/dev/null 2>&1 || fail 'The disposable simulator did not become ready.'
xcrun simctl install "$device" "$app" >/dev/null 2>&1 || fail 'Could not install the exact Runner.app.'

check_installed() {
  local bundle measured
  bundle="$(xcrun simctl get_app_container "$device" com.nexora.nexoraMobile app 2>/dev/null)" || return 1
  measured="$("$tool_dir/verify.py" manifest "$bundle" 2>/dev/null)" || return 1
  [[ "$measured" == "$proof" ]]
}
check_installed || fail 'The installed application does not match the simulator build.'

# The CI step supplies a wall-clock timeout too: the XCTest timeout starts only after the test begins.
xcodebuild test-without-building -xctestrun "$plan" \
  -destination "platform=iOS Simulator,id=$device" \
  -parallel-testing-enabled NO -collect-test-diagnostics never -test-timeouts-enabled YES \
  -default-test-execution-time-allowance 60 -maximum-test-execution-time-allowance 60 \
  -only-testing:ArtifactSmokeUITests/FirstScreenSmoke/testFirstScreen \
  -resultBundlePath "$private/result.xcresult" >/dev/null 2>&1 ||
  fail 'The unsigned app did not pass the first-screen UI test.'
xcrun xcresulttool get test-results summary --path "$private/result.xcresult" 2>/dev/null |
  "$tool_dir/verify.py" summary 2>/dev/null || fail 'Missing or non-passing first-screen test result.'
check_installed || fail 'The UI run did not retain the exact installed application.'
printf '%s\n' 'Unsigned simulator app opened the signed-out welcome and sign-in screens.'
