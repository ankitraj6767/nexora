#!/usr/bin/env bash
# Invoke only after the verified ad-hoc simulator build in the same checkout.
# No App Store action, signing, account, external fixture, screenshot export, or diagnostic upload.
set -euo pipefail
umask 077
if [[ "${GITHUB_ACTIONS:-}" != true || "${CI:-}" != true || "${RUNNER_OS:-}" != macOS ||
      -z "${RUNNER_TEMP:-}" || ! -d "$RUNNER_TEMP" ]]; then
  echo "::error::iOS first-screen smoke requires the hosted macOS CI runner" >&2
  exit 1
fi
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
tool_dir="$PWD"
repo="$(git rev-parse --show-toplevel)"
app="$repo/apps/mobile/build/ios/Debug-iphonesimulator/Runner.app"
private="$(mktemp -d "${RUNNER_TEMP:?}/nexora-first-screen.XXXXXXXX")"
device=''
# Leave time for bounded teardown before GitHub's eleven-minute timeout.
deadline=$((SECONDS + 600))

# macOS lacks GNU timeout. Do not print tool arguments, exit diagnostics, or captured output.
run_bounded() {
  python3 -c '
import os
import shutil
import signal
import subprocess
import sys
import tempfile


def stop(process):
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except OSError:
        # Some macOS simulator process groups contain protected services.
        # Treat cleanup as best effort: target only our own direct child as a
        # fallback and preserve the original timeout/interrupt status.
        try:
            process.kill()
        except OSError:
            pass


def report_last_boot_phase(output):
    labels = {
        b"Booting": "booting",
        b"Waiting on Data Migration": "data-migration",
        b"Waiting on BackBoard": "backboard",
        b"Waiting on System App": "system-app",
    }
    observed = "unclassified"
    migration_plugin = "not-observed"
    try:
        end = output.seek(0, os.SEEK_END)
        start = max(0, end - 65536)
        output.seek(start)
        tail = output.read(end - start)
        lines = tail.splitlines()
        if start:
            lines = lines[1:]
        if tail and not tail.endswith((b"\n", b"\r")):
            lines = lines[:-1]
        observed = next(
            (labels[line.strip()] for line in reversed(lines) if line.strip() in labels),
            observed,
        )
        if observed == "data-migration":
            # Emit only an allowlisted label or a fixed other/absent category.
            plugin = next(
                (line.strip() for line in reversed(lines)
                 if line.strip().startswith(b"Reason: Running plugin ")),
                None,
            )
            if plugin == b"Reason: Running plugin com.apple.PreferencesMigrator":
                migration_plugin = "preferences-migrator"
            elif plugin is not None:
                migration_plugin = "other-plugin"
    except OSError:
        pass
    print("iOS smoke last recognized simulator boot phase: " + observed, file=sys.stderr)
    if observed == "data-migration":
        print("iOS smoke last recognized migration plugin: " + migration_plugin, file=sys.stderr)


def report_last_build_phase(output):
    # Only report fixed coarse stage labels; never emit source paths, build
    # arguments, signing details, or captured output.
    labels = (
        (b"CreateBuildDescription", "build-description"),
        (b"SwiftCompile ", "swift-compile"),
        (b"SwiftEmitModule ", "swift-module"),
        (b"CompileC ", "compile"),
        (b"Ld ", "link"),
        (b"CodeSign ", "signing"),
        (b"Touch ", "product-finalization"),
    )
    observed = "unclassified"
    try:
        end = output.seek(0, os.SEEK_END)
        start = max(0, end - 65536)
        output.seek(start)
        tail = output.read(end - start)
        lines = tail.splitlines()
        if start:
            lines = lines[1:]
        if tail and not tail.endswith((b"\n", b"\r")):
            lines = lines[:-1]
        observed = next(
            (label for line in reversed(lines) for prefix, label in labels
             if line.strip().startswith(prefix)),
            observed,
        )
    except OSError:
        pass
    print("iOS smoke last recognized isolated build phase: " + observed, file=sys.stderr)


def report_last_native_test_phase(output):
    observed = "unclassified"
    try:
        end = output.seek(0, os.SEEK_END)
        start = max(0, end - 65536)
        output.seek(start)
        tail = output.read(end - start)
        lines = tail.splitlines()
        if start:
            lines = lines[1:]
        if tail and not tail.endswith((b"\n", b"\r")):
            lines = lines[:-1]
        for raw in reversed(lines):
            line = raw.strip()
            if line in (b"** TEST EXECUTE SUCCEEDED **", b"** TEST SUCCEEDED **"):
                observed = "xcode-test-completed"
            elif line in (b"** TEST EXECUTE FAILED **", b"** TEST FAILED **"):
                observed = "xcode-test-failed"
            elif line.startswith(b"Test Case ") and b"testFirstScreen" in line:
                if b" passed " in line or line.endswith(b" passed."):
                    observed = "required-case-completed"
                elif b" failed " in line or line.endswith(b" failed."):
                    observed = "required-case-failed"
                elif line.endswith(b" started."):
                    observed = "required-case-started"
                else:
                    continue
            elif line.startswith(b"Test Suite ") and b" started" in line:
                observed = "test-suite-started"
            elif line == b"Testing started":
                observed = "testing-started"
            elif line.startswith(b"t =") and b"Launch com.nexora.nexoraMobile" in line:
                observed = "target-app-launch"
            elif line.startswith(b"t =") and b"Start Test at" in line:
                observed = "required-case-started"
            elif line.startswith(b"t =") and line.endswith(b"Tear Down"):
                observed = "case-teardown"
            else:
                continue
            break
    except OSError:
        pass
    print("iOS smoke last recognized native test phase: " + observed, file=sys.stderr)


observe_native = (
    os.environ.get("NEXORA_SMOKE_OBSERVE_NATIVE") == "1"
    and sys.argv[2] == "xcodebuild"
    and "test-without-building" in sys.argv[3:]
)
observe_build = (
    os.environ.get("NEXORA_SMOKE_OBSERVE_BUILD") == "1"
    and sys.argv[2] == "xcodebuild"
    and "build-for-testing" in sys.argv[3:]
)
observe_boot = (
    os.environ.get("NEXORA_SMOKE_OBSERVE_BOOT") == "1"
    and sys.argv[2:5] == ["xcrun", "simctl", "bootstatus"]
)
with tempfile.TemporaryFile() as output:
    try:
        child = subprocess.Popen(
            sys.argv[2:],
            stdout=output,
            stderr=output if observe_boot or observe_build or observe_native else subprocess.DEVNULL,
            start_new_session=True,
        )
    except OSError:
        sys.exit(125)

    def terminate(signum, _frame):
        stop(child)
        sys.exit(128 + signum)

    signal.signal(signal.SIGTERM, terminate)
    try:
        status = child.wait(timeout=int(sys.argv[1]))
    except subprocess.TimeoutExpired:
        stop(child)
        if observe_boot:
            report_last_boot_phase(output)
        elif observe_build:
            report_last_build_phase(output)
        elif observe_native:
            report_last_native_test_phase(output)
        sys.exit(124)
    except KeyboardInterrupt:
        stop(child)
        sys.exit(130)
    if status:
        if observe_boot:
            report_last_boot_phase(output)
        elif observe_build:
            report_last_build_phase(output)
        elif observe_native:
            report_last_native_test_phase(output)
        sys.exit(125)
    output.seek(0)
    shutil.copyfileobj(output, sys.stdout.buffer)
' "$@"
}

fail() {
  printf '::error::%s\n' "$1" >&2
  exit 1
}

phase() {
  local name="$1" cap="$2" remaining status
  shift 2
  remaining=$((deadline - SECONDS))
  if (( remaining <= 0 )); then
    printf '::error::iOS smoke phase %s could not start within the step budget.\n' "$name" >&2
    return 1
  fi
  if (( cap > remaining )); then cap="$remaining"; fi
  printf 'iOS smoke phase %s: start (%ss budget)\n' "$name" "$cap" >&2
  if run_bounded "$cap" "$@"; then
    printf 'iOS smoke phase %s: passed\n' "$name" >&2
    return 0
  else
    status="$?"
  fi
  if [[ "$status" == 124 ]]; then
    printf '::error::iOS smoke phase %s timed out.\n' "$name" >&2
  else
    printf '::error::iOS smoke phase %s failed.\n' "$name" >&2
  fi
  return 1
}

cleanup() {
  if [[ -n "$device" ]]; then
    run_bounded 10 xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
    run_bounded 10 xcrun simctl delete "$device" >/dev/null 2>&1 || true
  fi
  run_bounded 10 rm -rf -- "$private" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

[[ "$(git rev-parse HEAD)" == "${GITHUB_SHA:?}" ]] || fail 'Simulator checkout is not the expected commit.'
proof="$(phase built-app-fingerprint 25 "$tool_dir/verify.py" manifest "$app")" ||
  fail 'Not the expected simulator Runner.app.'
test -n "$proof" || fail 'Missing app fingerprint.'

# This private project contains only a blank test host and XCTRunner. It has no Runner target or packages.
# Do not fall back to signing, rebuilding the real app, or using a different runner.
NEXORA_SMOKE_OBSERVE_BUILD=1 phase isolated-xctest-build 180 xcodebuild -project "$tool_dir/ArtifactSmoke.xcodeproj" -scheme ArtifactSmoke \
  -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$private/DerivedData" -disableAutomaticPackageResolution \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= DEVELOPMENT_TEAM= \
  build-for-testing >/dev/null || fail 'The unsigned isolated XCUI runner did not build.'
plan="$(phase isolated-xctest-plan 15 "$tool_dir/verify.py" test-config "$private/DerivedData/Build/Products")" ||
  fail 'The generated XCUI runner is not isolated from the built app.'
checked="$(phase built-app-retained 25 "$tool_dir/verify.py" manifest "$app")" ||
  fail 'Could not fingerprint the simulator Runner.app after the isolated test build.'
[[ "$checked" == "$proof" ]] || fail 'The isolated test build changed the simulator Runner.app.'

# Start the fresh simulator only after the isolated build has finished. Do not
# contend with CoreSimulator first-boot migration for the hosted runner's resources.
runtimes="$(phase simulator-inventory 20 xcrun simctl list -j)" ||
  fail 'Could not list installed simulator runtimes.'
selection="$(phase runtime-selection 10 "$tool_dir/verify.py" select <<< "$runtimes")" ||
  fail 'No supported installed iPhone simulator runtime.'
read -r device_type runtime <<< "$selection"
device="$(phase simulator-create 20 xcrun simctl create 'Nexora disposable CI' "$device_type" "$runtime")" ||
  fail 'Could not create the disposable simulator.'
if [[ ! "$device" =~ ^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$ ]]; then
  device=''
  fail 'Unexpected disposable simulator reference.'
fi
phase simulator-boot-request 25 xcrun simctl boot "$device" >/dev/null ||
  fail 'Could not boot the disposable simulator.'

if ! NEXORA_SMOKE_OBSERVE_BOOT=1 phase simulator-boot-ready 300 \
    xcrun simctl bootstatus "$device" -b >/dev/null; then
  # An inventory state is not readiness. Report only a fixed label for this
  # device, never dump the inventory or continue to install on this path.
  if inventory="$(run_bounded 8 xcrun simctl list -j 2>/dev/null)"; then
    if boot_state="$(run_bounded 4 "$tool_dir/verify.py" boot-state "$device" <<< "$inventory" 2>/dev/null)"; then
      :
    elif [[ "$?" == 124 ]]; then
      boot_state=inventory-decode-timeout
    else
      boot_state=inventory-decode-failed
    fi
  elif [[ "$?" == 124 ]]; then
    boot_state=inventory-query-timeout
  else
    boot_state=inventory-query-failed
  fi
  printf 'iOS smoke simulator state after readiness failure: %s\n' "$boot_state" >&2
  fail 'The disposable simulator did not become ready.'
fi
phase exact-app-install 45 xcrun simctl install "$device" "$app" >/dev/null ||
  fail 'Could not install the exact Runner.app.'

check_installed() {
  local timing="$1" bundle measured
  bundle="$(phase "${timing}-app-container" 20 xcrun simctl get_app_container "$device" com.nexora.nexoraMobile app)" ||
    return 1
  measured="$(phase "${timing}-app-fingerprint" 25 "$tool_dir/verify.py" manifest "$bundle")" || return 1
  [[ "$measured" == "$proof" ]]
}
check_installed before-test || fail 'The installed application does not match the simulator build.'

if ! NEXORA_SMOKE_OBSERVE_NATIVE=1 phase native-first-screen 145 xcodebuild test-without-building -xctestrun "$plan" \
  -destination "platform=iOS Simulator,id=$device" \
  -parallel-testing-enabled NO -collect-test-diagnostics never -test-timeouts-enabled YES \
  -default-test-execution-time-allowance 60 -maximum-test-execution-time-allowance 60 \
  -only-testing:ArtifactSmokeUITests/FirstScreenSmoke/testFirstScreen \
  -resultBundlePath "$private/result.xcresult" >/dev/null; then
  # A timed-out runner may not have finished writing an xcresult. If a partial
  # result is readable, print only bounded numeric counts as diagnostics. This
  # path always fails, regardless of any partial result, and never retries.
  remaining=$((deadline - SECONDS - 5))
  if (( remaining > 0 )) && [[ -d "$private/result.xcresult" ]]; then
    if (( remaining > 12 )); then remaining=12; fi
    if partial="$(run_bounded "$remaining" xcrun xcresulttool get test-results summary --path "$private/result.xcresult" 2>/dev/null)" &&
        run_bounded 4 "$tool_dir/verify.py" diagnostic-summary <<< "$partial" 2>/dev/null; then
      :
    else
      printf '%s\n' 'iOS smoke partial result summary: unavailable' >&2
    fi
  else
    printf '%s\n' 'iOS smoke partial result summary: unavailable' >&2
  fi
  fail 'The simulator app did not pass the first-screen UI test.'
fi
summary="$(phase native-result-read 20 xcrun xcresulttool get test-results summary --path "$private/result.xcresult")" ||
  fail 'Could not read the first-screen test result.'
phase native-result-witness 10 "$tool_dir/verify.py" summary <<< "$summary" ||
  fail 'Missing or non-passing first-screen test result.'
check_installed after-test || fail 'The UI run did not retain the exact installed application.'
printf '%s\n' 'Unsigned simulator app opened the signed-out welcome and sign-in screens.'
