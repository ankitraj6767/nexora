#!/usr/bin/env bash
# Repository hygiene checks that no compiler or test suite can perform.
#
# Why these are here and not in a test
# ------------------------------------
# Every assertion below is about the repository as a set of files: whether a documented environment
# variable exists in the example file, whether a base image is pinned, whether a workflow action is
# pinned, whether a secret has been committed. None of them is expressible as a unit test, because the
# thing being checked is not code — and each one is a failure that is silent until the moment it is
# expensive.
#
# Distinct from scripts/verify-all.sh, which drives the running API. This needs nothing running.
#
# Usage:
#   scripts/verify.sh            # all checks
#   scripts/verify.sh --list     # what it would check
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT" || exit 1

RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; DIM=$'\033[2m'; RESET=$'\033[0m'

failures=0
checks=0

pass() { checks=$((checks + 1)); printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$1"; }
fail() {
  checks=$((checks + 1)); failures=$((failures + 1))
  printf '  %s✗%s %s\n' "$RED" "$RESET" "$1"
  shift
  while [[ $# -gt 0 ]]; do printf '      %s%s%s\n' "$DIM" "$1" "$RESET"; shift; done
}
note() { printf '      %s%s%s\n' "$DIM" "$1" "$RESET"; }
section() { printf '\n%s%s%s\n' "$YELLOW" "$1" "$RESET"; }

if [[ "${1:-}" == "--list" ]]; then
  cat <<'LIST'
verify.sh checks:
  1. .env.example documents every variable the code reads
  2. .env.example contains no real secret values
  3. no .env file is tracked by git
  4. every FROM in infrastructure/docker is pinned by digest
  5. every third-party GitHub Action is pinned (SHA or a major tag we accept)
  6. no private key material is tracked
  7. Flyway migration versions are unique and contiguous apart from explicit historical reservations
  8. every shell script parses and is executable
  9. no TODO/FIXME without an owner in backend source
LIST
  exit 0
fi

printf '%sNexora repository verification%s\n' "$YELLOW" "$RESET"

# ---------------------------------------------------------------------------- 1. env parity
section '1. Environment variable parity'

# The failure this prevents: somebody adds `System.getenv("NEXORA_NEW_THING")` or a
# `${NEW_THING}` placeholder in application.yml, it works on their machine because it is exported in
# their shell, and the next deployment starts with it unset. `.env.example` is the only checklist a
# deployer has, so a variable missing from it is a variable nobody knows to set.
if [[ ! -f .env.example ]]; then
  fail '.env.example is missing'
else
  DECLARED="$(mktemp)"
  REFERENCED="$(mktemp)"
  trap 'rm -f "$DECLARED" "$REFERENCED"' EXIT

  # Left of the first '=' on any line that declares a variable.
  #
  # Commented-out declarations count. `# NEXORA_COOKIE_SECURE=false` is how this file documents an
  # optional variable whose default is the right answer — it tells a deployer the knob exists and what
  # it does, which is the whole purpose of the check. Treating those as undeclared reported fifteen
  # false positives on the first run, which is exactly how a check like this gets ignored.
  grep -aE '^[[:space:]]*#?[[:space:]]*[A-Z][A-Z0-9_]*=' .env.example \
    | sed -E 's/^[[:space:]]*#?[[:space:]]*//; s/=.*//' \
    | sort -u > "$DECLARED"

  # Every NEXORA_*, SPRING_*, REDIS_* or POSTGRES_* name the code actually reads. Three sources,
  # because the code reads them three ways.
  {
    # System.getenv("X") in Java
    grep -rhoaE 'System\.getenv\("[A-Z][A-Z0-9_]*"\)' backend --include='*.java' 2>/dev/null \
      | sed -E 's/.*"([A-Z0-9_]+)".*/\1/'
    # ${X} and ${X:default} placeholders in Spring config
    grep -rhoaE '\$\{[A-Z][A-Z0-9_]*[:}]' backend/*/src/main/resources 2>/dev/null \
      | sed -E 's/\$\{([A-Z0-9_]+)[:}]/\1/'
    # process.env.X in the web apps and scripts
    grep -rhoaE 'process\.env\.[A-Z][A-Z0-9_]*' apps packages scripts 2>/dev/null \
      | sed -E 's/process\.env\.//'
  } | sort -u | grep -aE '^(NEXORA|SPRING|REDIS|POSTGRES|DATABASE|OTEL)_' > "$REFERENCED" || true

  missing="$(comm -13 "$DECLARED" "$REFERENCED")"
  if [[ -n "$missing" ]]; then
    fail '.env.example does not document every variable the code reads'
    while IFS= read -r name; do [[ -n "$name" ]] && note "missing: $name"; done <<< "$missing"
    note 'Add it with a safe placeholder and a comment saying what it is for.'
  else
    pass ".env.example documents every referenced variable ($(grep -ac . "$REFERENCED") checked)"
  fi
fi

# ---------------------------------------------------------------------------- 2. no real secrets
section '2. No real secrets in the example file'

# A placeholder that looks like a working value is worse than an obviously fake one: somebody copies
# .env.example to .env, it starts, and now a published key is in use. Anything long and
# high-entropy-looking is refused.
if [[ -f .env.example ]]; then
  suspicious=0
  while IFS= read -r line; do
    value="${line#*=}"
    name="${line%%=*}"
    # Real AWS key ids, GitHub tokens and long base64 blobs.
    if [[ "$value" =~ ^AKIA[0-9A-Z]{16}$ ]] \
      || [[ "$value" =~ ^gh[pousr]_[A-Za-z0-9]{36,} ]] \
      || [[ "$value" =~ ^-----BEGIN ]] \
      || { [[ ${#value} -ge 40 ]] && [[ "$value" =~ ^[A-Za-z0-9+/=]+$ ]] \
           && [[ ! "$value" =~ (CHANGE|REPLACE|EXAMPLE|PLACEHOLDER|change_me|xxx|XXX|000) ]]; }; then
      fail ".env.example line for ${name} looks like a real credential"
      suspicious=1
    fi
  done < <(grep -aE '^[A-Z][A-Z0-9_]*=.+' .env.example)
  [[ $suspicious -eq 0 ]] && pass '.env.example contains only placeholders'
fi

# ---------------------------------------------------------------------------- 3. no tracked .env
section '3. No environment file is tracked'

tracked_env="$(git ls-files | grep -aE '(^|/)\.env($|\.)' | grep -av '\.env\.example$' || true)"
if [[ -n "$tracked_env" ]]; then
  fail 'an environment file is tracked by git'
  while IFS= read -r f; do note "$f"; done <<< "$tracked_env"
  note 'git rm --cached it, then rotate anything it contained — it is in the history.'
else
  pass 'no .env file is tracked'
fi

# ---------------------------------------------------------------------------- 4. image pinning
section '4. Base images pinned by digest'

# A tag is mutable, so a tag-pinned build is not reproducible and a compromised tag is invisible in a
# diff. See the long note at the top of Dockerfile.api.
if compgen -G "infrastructure/docker/Dockerfile.*" > /dev/null; then
  unpinned=0
  # Stage names declared with `AS <name>` anywhere in these files. `FROM deps AS build` builds on an earlier
  # stage of the same file, which is not a registry pull and has nothing to pin.
  stages="$(grep -ahoiE '^FROM +.+ +AS +[A-Za-z0-9_.-]+' infrastructure/docker/Dockerfile.* \
    | sed -E 's/.* [Aa][Ss] +//' | sort -u)"
  while IFS= read -r ref; do
    [[ -z "$ref" ]] && continue
    # Multi-stage internal references (AS build / --from=build) are not registry pulls.
    [[ "$ref" =~ ^(build|runtime)$ ]] && continue
    grep -qxF "$ref" <<< "$stages" && continue
    if [[ ! "$ref" =~ @sha256:[0-9a-f]{64} ]]; then
      fail "unpinned base image: $ref"
      unpinned=1
    fi
    # Flags such as --platform=$BUILDPLATFORM precede the image and are skipped by the sed below, so the
    # reference checked is always the image itself.
  done < <(grep -ahE '^FROM +' infrastructure/docker/Dockerfile.* \
    | sed -E 's/^FROM +//; s/^(--[a-z-]+=[^ ]+ +)*//; s/ .*//')
  [[ $unpinned -eq 0 ]] && pass 'every FROM is pinned by digest'
else
  note 'no Dockerfiles found; skipped'
fi

# ---------------------------------------------------------------------------- 5. action pinning
section '5. GitHub Actions pinned'

# A third-party action runs with access to the workflow's secrets. `@v4` is a mutable tag on somebody
# else's repository, so a compromise of it is a compromise of this pipeline. First-party `actions/*`
# and `github/*` are accepted at a major tag because GitHub controls them; everything else needs a SHA.
if [[ -d .github/workflows ]]; then
  unpinned=0
  while IFS= read -r use; do
    ref="${use#*uses:}"
    # Strip a trailing `# vX.Y.Z` comment BEFORE trimming whitespace. Doing it the other way round
    # glues the comment onto the SHA and makes the anchored match below fail for every correctly
    # pinned action — which is what this check did on its first run, reporting the pins it had just
    # been given as unpinned.
    ref="${ref%%#*}"
    ref="$(printf '%s' "$ref" | tr -d '[:space:]')"
    # Local composite actions and docker:// references are not third-party tags.
    [[ "$ref" == ./* ]] && continue
    [[ "$ref" == docker://* ]] && continue
    owner="${ref%%/*}"
    case "$owner" in
      actions|github) continue ;;
    esac
    if [[ ! "$ref" =~ @[0-9a-f]{40}$ ]]; then
      fail "third-party action not pinned to a SHA: $ref"
      unpinned=1
    fi
  done < <(grep -rhaE '^\s*-?\s*uses:' .github/workflows)
  if [[ $unpinned -eq 0 ]]; then
    pass 'every third-party action is pinned to a commit SHA'
  else
    note 'Pin with: uses: owner/repo@<40-char-sha>  # vX.Y.Z'
  fi
fi

# ---------------------------------------------------------------------------- 6. key material
section '6. No key material tracked'

keys="$(git ls-files | grep -aE '\.(pem|key|p12|jks|pfx|ppk)$' || true)"
if [[ -n "$keys" ]]; then
  fail 'key material is tracked by git'
  while IFS= read -r f; do note "$f"; done <<< "$keys"
else
  pass 'no key files tracked'
fi

# Also catch an inline private key in any tracked text file.
inline="$(git grep -laE 'BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY' -- \
  ':!scripts/verify.sh' ':!*.md' 2>/dev/null || true)"
if [[ -n "$inline" ]]; then
  fail 'an inline private key is tracked'
  while IFS= read -r f; do note "$f"; done <<< "$inline"
else
  pass 'no inline private keys'
fi

# ---------------------------------------------------------------------------- 7. migrations
section '7. Flyway migrations'

if [[ -d database/migrations ]]; then
  versions="$(find database/migrations -name 'V*__*.sql' -exec basename {} \; \
    | sed -E 's/^V([0-9]+)__.*/\1/' | sort -n)"
  count="$(printf '%s\n' "$versions" | grep -ac . || true)"
  unique="$(printf '%s\n' "$versions" | sort -u | grep -ac . || true)"

  if [[ "$count" != "$unique" ]]; then
    # Two files with the same version is a deploy that fails at Flyway, after the previous release has
    # already been replaced.
    fail "duplicate migration versions ($count files, $unique distinct)"
    printf '%s\n' "$versions" | uniq -d | while IFS= read -r v; do note "duplicated: V$v"; done
  else
    pass "$count migrations, all versions distinct"
  fi

  # Contiguity is a convention rather than a Flyway requirement, and it is worth keeping: a gap
  # usually means a migration was renamed or dropped on a branch that had already been applied
  # somewhere.
  #
  # Reserved version numbers must not be backfilled: they sort before migrations already applied.
  # Add a number only after confirming it was never published or applied.
  #   1030, 1031  reserved on a feature branch that landed its schema as V1032/V1033.
  #   1061, 1072, 1077, 1079, 1080  absent throughout the published migration history through b0b594b.
  # An environment with conflicting history must be reconciled separately, not repaired by renumbering SQL.
  SKIPPED_VERSIONS=" 1030 1031 1061 1072 1077 1079 1080 "
  gaps=0
  prev=""
  while IFS= read -r v; do
    if [[ -n "$prev" ]]; then
      expected=$((prev + 1))
      while [[ "$SKIPPED_VERSIONS" == *" $expected "* ]]; do expected=$((expected + 1)); done
      if (( v != expected )); then
        note "gap between V$prev and V$v"
        gaps=1
      fi
    fi
    prev="$v"
  done <<< "$versions"
  for skipped in $SKIPPED_VERSIONS; do
    if printf '%s\n' "$versions" | grep -qx "$skipped"; then
      note "V$skipped is listed as deliberately skipped but now exists"
      gaps=1
    fi
  done
  [[ $gaps -eq 0 ]] && pass 'migration versions are contiguous' \
    || fail 'migration versions have gaps' 'Usually a migration renamed after being applied.'
fi

# ---------------------------------------------------------------------------- 8. shell scripts
section '8. Shell scripts'

bad_parse=0
not_exec=0
while IFS= read -r script; do
  if ! bash -n "$script" 2>/dev/null; then
    fail "does not parse: $script"
    bash -n "$script" 2>&1 | head -3 | while IFS= read -r l; do note "$l"; done
    bad_parse=1
  fi
  if [[ ! -x "$script" ]]; then
    note "not executable: $script"
    not_exec=1
  fi
done < <(git ls-files 'scripts/*.sh' 'scripts/**/*.sh')

[[ $bad_parse -eq 0 ]] && pass 'every shell script parses'
if [[ $not_exec -eq 1 ]]; then
  fail 'some scripts are not executable'
  note 'git update-index --chmod=+x <file>'
else
  pass 'every shell script is executable'
fi

# ---------------------------------------------------------------------------- 9. unowned markers
section '9. Unowned TODO markers'

# A TODO with no name attached is one nobody will ever pick up. TODO.md is the backlog; an inline
# marker is a note to a specific person and should say who.
unowned="$(git grep -naE '(TODO|FIXME|XXX|HACK)([^(]|$)' -- \
  'backend/*/src/main/**/*.java' 2>/dev/null | grep -av 'TODO.md' || true)"
if [[ -n "$unowned" ]]; then
  count="$(printf '%s\n' "$unowned" | grep -ac .)"
  fail "$count unowned marker(s) in backend source"
  printf '%s\n' "$unowned" | head -5 | while IFS= read -r l; do note "${l:0:120}"; done
  note 'Write TODO(name): or move it to TODO.md.'
else
  pass 'no unowned TODO/FIXME markers in backend source'
fi

# ---------------------------------------------------------------------------- verdict
printf '\n'
if [[ $failures -eq 0 ]]; then
  printf '%s✓%s %d checks passed.\n' "$GREEN" "$RESET" "$checks"
  exit 0
fi
printf '%s✗%s %d of %d checks failed.\n' "$RED" "$RESET" "$failures" "$checks"
exit 1
