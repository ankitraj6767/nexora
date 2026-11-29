#!/usr/bin/env bash
# APK size gate.
#
# Builds (or reads) the universal release APK and compares its size against the budget in
# tool/apk_budget.json. Exits non-zero when the APK is over budget, so it can fail CI.
#
# Usage (from anywhere):
#   apps/mobile/tool/check_apk_size.sh                 # flutter build apk --release, then check
#   apps/mobile/tool/check_apk_size.sh --no-build      # check the APK already at the budget's "apk" path
#   apps/mobile/tool/check_apk_size.sh --apk path.apk  # check a specific APK (implies --no-build)
#   apps/mobile/tool/check_apk_size.sh --budget other.json
#
# Exit codes:
#   0  within budget (a ::warning:: is printed past warnAtPercent)
#   1  over budget
#   2  usage, configuration or build error (no APK, no budget, no Android SDK, build failed)
#
# Why release and universal: release is what users download (debug carries the JIT and is several times
# larger), and the universal APK is the upper bound of every per-ABI split, so a budget on it cannot be
# dodged by measuring the smallest ABI. The release build is signed with the debug key per
# android/app/build.gradle.kts, so no signing material is needed.
set -euo pipefail

MOBILE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUDGET="$MOBILE_DIR/tool/apk_budget.json"
APK=""
BUILD=true

die() {
  echo "check_apk_size: $*" >&2
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --apk)
      [ $# -ge 2 ] || die "--apk needs a path"
      APK="$2"
      BUILD=false
      shift 2
      ;;
    --no-build)
      BUILD=false
      shift
      ;;
    --budget)
      [ $# -ge 2 ] || die "--budget needs a path"
      BUDGET="$2"
      shift 2
      ;;
    -h | --help)
      sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      die "unknown argument: $1 (see --help)"
      ;;
  esac
done

[ -f "$BUDGET" ] || die "budget file not found: $BUDGET"
command -v python3 >/dev/null 2>&1 || die "python3 is required to read $BUDGET"

# Read the budget. python3 rather than jq: it is on every GitHub runner and every macOS machine, and it
# validates the JSON instead of silently yielding an empty field.
read_budget() {
  python3 - "$BUDGET" <<'PY'
import json, sys
with open(sys.argv[1]) as fh:
    budget = json.load(fh)
max_bytes = int(budget["maxBytes"])
warn = int(budget.get("warnAtPercent", 90))
estimate = int(budget.get("estimateBytes", 0))
apk = budget.get("apk", "build/app/outputs/flutter-apk/app-release.apk")
if max_bytes <= 0 or not 0 < warn <= 100:
    raise SystemExit("maxBytes must be positive and warnAtPercent in (0, 100]")
print(max_bytes, warn, estimate, apk)
PY
}
budget_line="$(read_budget)" || die "could not read $BUDGET"
read -r MAX_BYTES WARN_PERCENT ESTIMATE_BYTES BUDGET_APK <<<"$budget_line"

if [ -z "$APK" ]; then
  # The budget's path is relative to apps/mobile unless it is absolute.
  case "$BUDGET_APK" in
    /*) APK="$BUDGET_APK" ;;
    *) APK="$MOBILE_DIR/$BUDGET_APK" ;;
  esac
fi

if $BUILD; then
  command -v flutter >/dev/null 2>&1 || die "flutter is not on PATH (or pass --apk / --no-build)"
  if [ -z "${ANDROID_HOME:-}${ANDROID_SDK_ROOT:-}" ]; then
    # Not fatal on its own: flutter may know the SDK from `flutter config --android-sdk`. It fails
    # clearly below if it does not.
    echo "check_apk_size: neither ANDROID_HOME nor ANDROID_SDK_ROOT is set; relying on flutter's own SDK config" >&2
  fi
  echo "building the release APK (flutter build apk --release)"
  (cd "$MOBILE_DIR" && flutter build apk --release) || die "flutter build apk --release failed"
fi

[ -f "$APK" ] || die "APK not found: $APK (build it first, or drop --no-build)"

SIZE_BYTES="$(wc -c <"$APK" | tr -d '[:space:]')"

mib() {
  awk -v b="$1" 'BEGIN { printf "%.2f MiB", b / 1048576 }'
}

PERCENT="$(awk -v s="$SIZE_BYTES" -v m="$MAX_BYTES" 'BEGIN { printf "%.1f", s * 100 / m }')"
HEADROOM=$((MAX_BYTES - SIZE_BYTES))

echo "APK:      $APK"
echo "size:     $SIZE_BYTES bytes ($(mib "$SIZE_BYTES"))"
echo "budget:   $MAX_BYTES bytes ($(mib "$MAX_BYTES")), ${PERCENT}% used"
if [ "$ESTIMATE_BYTES" -gt 0 ]; then
  echo "estimate: $ESTIMATE_BYTES bytes ($(mib "$ESTIMATE_BYTES")) recorded in $(basename "$BUDGET")"
fi

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Android release APK size"
    echo ""
    echo "| APK | Size | Budget | Used |"
    echo "| --- | ---: | ---: | ---: |"
    echo "| \`$(basename "$APK")\` | $(mib "$SIZE_BYTES") | $(mib "$MAX_BYTES") | ${PERCENT}% |"
  } >>"$GITHUB_STEP_SUMMARY"
fi

if [ "$SIZE_BYTES" -gt "$MAX_BYTES" ]; then
  # A read-only diagnosis of the same measured universal file. Never substitute
  # a split APK, print entry names, or turn a budget failure into a pass.
  python3 "$MOBILE_DIR/tool/apk_footprint.py" "$APK" ||
    echo "APK footprint unavailable; the universal size gate is unchanged." >&2
  echo "::error::release APK is $(mib "$SIZE_BYTES"), over its $(mib "$MAX_BYTES") budget by $(mib $((-HEADROOM))). Shrink it, or raise maxBytes in tool/apk_budget.json in a reviewed change that says what grew."
  exit 1
fi

if awk -v p="$PERCENT" -v w="$WARN_PERCENT" 'BEGIN { exit !(p >= w) }'; then
  echo "::warning::release APK is at ${PERCENT}% of its budget ($(mib "$HEADROOM") headroom)"
fi

echo "within budget: $(mib "$HEADROOM") headroom"
