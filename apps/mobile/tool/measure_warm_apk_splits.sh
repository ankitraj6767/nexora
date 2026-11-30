#!/usr/bin/env bash
# Diagnostic on the exact regular CI runner only; no alternate build/prep or upload.
set +x
set -euo pipefail
umask 077
original=b1e075f570cce350790d913f12b7da5d1dd37834
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${GITHUB_REPOSITORY:-} == ankitraj6767/nexora && ${GITHUB_REF:-} == refs/heads/main &&
   ${GITHUB_EVENT_NAME:-} == push && ${GITHUB_RUN_ATTEMPT:-} == 1 &&
   ${GITHUB_WORKFLOW_REF:-} == ankitraj6767/nexora/.github/workflows/ci.yml@refs/heads/main &&
   ${GITHUB_SHA:-} =~ ^[a-f0-9]{40}$ && ${GITHUB_WORKFLOW_SHA:-} == "$GITHUB_SHA" &&
   "$(git rev-parse HEAD)" == "$GITHUB_SHA" && "$(git rev-parse HEAD^)" == "$original" &&
   ${RUNNER_TEMP:-} == /* && -d "$RUNNER_TEMP" && ! -L "$RUNNER_TEMP" ]] ||
  { echo 'Warm Android diagnosis held: exact CI provenance unavailable.' >&2; exit 1; }
paths=$(printf 'M\t.github/workflows/ci.yml\nA\tapps/mobile/tool/measure_warm_apk_splits.sh\nA\tapps/mobile/tool/warm_apk_split_diagnostic.py')
if [[ $(git diff --name-status --no-renames "$original" "$GITHUB_SHA" --) != "$paths" ]]; then
  echo 'Warm Android diagnosis held: this commit is not the exact scoped diagnostic.' >&2
  exit 1
fi
[[ $(git hash-object -- tool/check_apk_size.sh) == 7713f1ac64475346e674caeb04c8c8794e7f1862 &&
   $(git hash-object -- tool/apk_budget.json) == fe8c7beef1845f15893d92d263a50cb98702dcc9 &&
   $(git hash-object -- pubspec.lock) == 5be793ebb245d54d79beaf478b26c5d6d2c939ad &&
   $(git -C "$HOME/flutter" rev-parse HEAD) == c9a6c484230f8b5e408ec57be1ef71dee1e77020 &&
   $(command -v flutter) == "$HOME/flutter/bin/flutter" &&
   -d ${ANDROID_HOME:-${ANDROID_SDK_ROOT:-/nonexistent}} &&
   -z ${NEXORA_ANDROID_KEYSTORE_PATH:-}${NEXORA_ANDROID_KEYSTORE_PASSWORD:-}${NEXORA_ANDROID_KEY_ALIAS:-}${NEXORA_ANDROID_KEY_PASSWORD:-} ]] ||
  { echo 'Warm Android diagnosis held: normal unsigned-for-delivery build prerequisites unavailable.' >&2; exit 1; }
# The exact universal archive was measured by the normal gate above. No
# replacement build can turn an unsuccessful gate into a passing step.
out="$PWD/build/app/outputs/flutter-apk"
[[ "$out" == "$(realpath -e -- "$out")" ]] || exit 1
work=$(mktemp -d "$RUNNER_TEMP/nexora-warm-android.XXXXXXXX")
initialized=false
completed=false
clean() {
  local status=$? summary=''
  trap - EXIT
  trap '' INT TERM
  if [[ $completed == true && $status == 0 ]]; then summary=$(<"$work/summary"); fi
  if [[ $initialized == true ]]; then
    if [[ "$out" == "$(realpath -e -- "$out")" ]]; then
      for abi in armeabi-v7a arm64-v8a x86_64; do rm -f -- "$out/app-$abi-release.apk" || status=1; done
      if compgen -G "$out/app-*-release.apk" >/dev/null; then status=1; fi
    else
      status=1
    fi
  fi
  if ! rm -rf -- "$work" || [[ -e $work || -L $work ]]; then status=1; fi
  if [[ $completed == true && $status == 0 ]]; then
    printf '%s\n' "$summary" 'Three Flutter split archives removed. This diagnostic does not upload any release assets.'
  else
    echo 'Warm Android split measurement did not qualify; original universal gate is unchanged.' >&2
    status=1
  fi
  exit "$status"
}
trap clean EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
before=$(python3 -I -B tool/warm_apk_split_diagnostic.py before 2>"$work/preflight") || exit 1
[[ $before =~ ^[1-9][0-9]{0,8}$ ]] || exit 1
initialized=true
timeout -k 8s 6m "$HOME/flutter/bin/flutter" --no-version-check build apk --release --split-per-abi --no-pub   >"$work/build.log" 2>&1 || exit 1
python3 -I -B tool/warm_apk_split_diagnostic.py after "$before" >"$work/summary" 2>"$work/measure.log" || exit 1
completed=true
