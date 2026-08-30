#!/usr/bin/env bash
# Asserts that Prettier is *idempotent* on this repository, not merely that it has been run.
#
# Why this exists
# ---------------
# `pnpm format:check` answers "is every file formatted?". It cannot distinguish between the two
# reasons it might say no:
#
#   1. somebody forgot to run the formatter  — remedy: run it
#   2. the formatter cannot stabilise a file — remedy: change the file, because running the
#      formatter makes it worse
#
# The second happened. An inline code span in TODO.md wrapped across a line break inside a list
# item, and Prettier 3.4.2 responded by indenting the following paragraph two spaces further on
# every pass, without bound. So the documented remedy — run `pnpm format` — moved the file further
# from clean each time, while the failure output said only "[warn] TODO.md". The gate was red, the
# fix instruction was actively harmful, and nothing said so.
#
# How it works, and why it never writes to the working tree
# --------------------------------------------------------
# A file that `--check` already considers clean cannot oscillate: clean means
# `prettier(file) == file`, so a second pass is the same function on the same input. Only files that
# need formatting can be unstable, and `--check` names exactly those.
#
# So for each of those files this computes `A = prettier(file)` and then
# `B = prettier(A)` — the second pass fed through `--stdin-filepath`, which makes Prettier resolve
# the same config and the same parser as it would for the real path. If `A != B`, the file
# oscillates.
#
# Nothing is written anywhere. An earlier draft formatted the tree and diffed it with git, which
# meant the script refused to run whenever somebody had uncommitted work — i.e. exactly when they
# were most likely to have introduced the problem.
#
# Deliberately separate from `format:check`, and run after it: when both are red, "you forgot to
# format" is the far more likely explanation and should be the message a developer sees first.
#
# Usage:
#   scripts/verify-format.sh
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT" || exit 1

RED=$'\033[31m'; GREEN=$'\033[32m'; RESET=$'\033[0m'

GLOB='**/*.{ts,tsx,js,jsx,json,md,yml,yaml,css}'

run_prettier() {
  if command -v pnpm >/dev/null 2>&1; then
    pnpm exec prettier "$@"
  else
    npx --yes prettier "$@"
  fi
}

version="$(run_prettier --version 2>/dev/null | tr -d '[:space:]')"
if [[ -z "$version" ]]; then
  printf '%s✗%s could not run prettier. Run `pnpm install` first.\n' "$RED" "$RESET"
  exit 1
fi

echo "Prettier idempotency check"
printf '  version : %s\n' "$version"

# --list-different prints the files that are not formatted, one per line, and exits non-zero when
# there is at least one. The non-zero exit is expected here and is not a failure of this check.
#
# Collected through files rather than arrays and `mapfile`: macOS ships bash 3.2, which has neither
# `mapfile` nor a safe way to expand an empty array under `set -u`. Every other script in this repo
# has to run on both a developer's Mac and the Ubuntu runner, and so does this one.
CANDIDATES="$(mktemp)"
UNSTABLE="$(mktemp)"
trap 'rm -f "$CANDIDATES" "$UNSTABLE"' EXIT

run_prettier --list-different "$GLOB" 2>/dev/null \
  | while IFS= read -r file; do
      # Drop anything that is not a readable file. --list-different is well behaved, but a stray
      # warning on stdout would otherwise be treated as a filename and reported as unstable.
      [[ -n "$file" && -r "$file" ]] && printf '%s\n' "$file"
    done > "$CANDIDATES"

# `grep -c` prints 0 *and* exits 1 when there is no match, so a `|| printf 0` fallback appends a
# second zero and every later arithmetic test becomes a syntax error. Take the output, then default.
count_lines() {
  local n
  n="$(grep -c . "$1" 2>/dev/null)"
  printf '%s' "${n:-0}"
}

candidate_count="$(count_lines "$CANDIDATES")"
printf '  unformatted files : %s\n\n' "$candidate_count"

if [[ "$candidate_count" -eq 0 ]]; then
  printf '%s✓%s nothing to check: every file is already formatted, so none can oscillate.\n' \
      "$GREEN" "$RESET"
  exit 0
fi

while IFS= read -r file; do
  [[ -n "$file" ]] || continue
  first="$(run_prettier "$file" 2>/dev/null)"
  if [[ -z "$first" ]]; then
    # Prettier produced nothing for a file it just said was different. Reported rather than skipped:
    # silently passing over a file this check exists to examine is the one outcome that would make
    # the whole script decorative.
    printf '%s (prettier produced no output)\n' "$file" >> "$UNSTABLE"
    continue
  fi
  second="$(printf '%s\n' "$first" | run_prettier --stdin-filepath "$file" 2>/dev/null)"
  if [[ "$first" != "$second" ]]; then
    printf '%s\n' "$file" >> "$UNSTABLE"
  fi
done < "$CANDIDATES"

unstable_count="$(count_lines "$UNSTABLE")"

if [[ "$unstable_count" -eq 0 ]]; then
  printf '%s✓%s formatting is idempotent. The %s unformatted file(s) above settle after one pass,\n' \
      "$GREEN" "$RESET" "$candidate_count"
  printf '  so `pnpm format` is the correct fix for them.\n'
  exit 0
fi

printf '%s✗%s Prettier does not converge on:\n' "$RED" "$RESET"
sed 's/^/    /' "$UNSTABLE"
printf '\n'
printf '  A second formatting pass changed these again, so running the formatter will NOT fix them —\n'
printf '  it moves them further each time. Change the file instead.\n'
printf '\n'
printf '  The known trigger in Markdown is an inline code span that wraps across a line break inside\n'
printf '  a list item. Unwrap it, or reword so it fits on one line.\n'
exit 1
