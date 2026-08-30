#!/usr/bin/env bash
# One command to get a working Nexora development environment.
#
# What this is for
# ----------------
# LOCAL_SETUP.md documents the steps, and a document is not a working environment — every reader
# executes it slightly differently, and the two most common failures (a missing prerequisite, and a
# .env that is missing a key added last week) both produce errors much later that look like something
# else. This script performs the steps, checks the things that are easy to get wrong first, and refuses
# early with a specific instruction.
#
# It is idempotent. Running it on a working environment reports what already exists and changes
# nothing, so it is also the way to check a broken one.
#
# Usage:
#   scripts/bootstrap.sh              # full setup
#   scripts/bootstrap.sh --check      # verify prerequisites and exit, change nothing
#   scripts/bootstrap.sh --no-seed    # set up, but leave the database empty
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT" || exit 1

RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; BLUE=$'\033[34m'; DIM=$'\033[2m'; RESET=$'\033[0m'

CHECK_ONLY=0
RUN_SEED=1
for arg in "$@"; do
  case "$arg" in
    --check) CHECK_ONLY=1 ;;
    --no-seed) RUN_SEED=0 ;;
    -h|--help) sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf '%sUnknown option: %s%s\n' "$RED" "$arg" "$RESET"; exit 2 ;;
  esac
done

step()  { printf '\n%s==>%s %s\n' "$BLUE" "$RESET" "$1"; }
ok()    { printf '  %s✓%s %s\n' "$GREEN" "$RESET" "$1"; }
warn()  { printf '  %s!%s %s\n' "$YELLOW" "$RESET" "$1"; }
die()   { printf '  %s✗%s %s\n' "$RED" "$RESET" "$1"; shift; while [[ $# -gt 0 ]]; do printf '      %s%s%s\n' "$DIM" "$1" "$RESET"; shift; done; exit 1; }

# ---------------------------------------------------------------------------- prerequisites
step 'Checking prerequisites'

# Versions are checked, not just presence. The failures from a too-old toolchain are misleading:
# Java 17 fails on a record pattern with a syntax error, and Node 20 fails inside a dependency with a
# stack trace that names neither Node nor the version.
require_command() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is not installed" "$2"
}

require_command java 'Install Temurin 21: https://adoptium.net  (or `brew install --cask temurin@21`)'
require_command mvn  'brew install maven'
require_command node "Install Node 22+. The repo pins it in .nvmrc — \`nvm use\` if you have nvm."
require_command pnpm 'npm install -g pnpm@9  (or `corepack enable pnpm`)'
require_command docker 'Install Docker Desktop, OrbStack or Colima.'

java_major="$(java -version 2>&1 | head -1 | sed -E 's/.*"([0-9]+).*/\1/')"
if [[ -z "$java_major" ]] || (( java_major < 21 )); then
  die "Java 21+ is required (found ${java_major:-unknown})" \
      'The backend uses record patterns and pattern-matching switch, which 17 cannot parse.'
fi
ok "Java $java_major"

node_major="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
if (( node_major < 22 )); then
  die "Node 22+ is required (found $node_major)" 'See .nvmrc. `nvm install` then `nvm use`.'
fi
ok "Node $node_major"
ok "pnpm $(pnpm --version)"

# The daemon, not the client. `docker` on PATH with no daemon behind it is the single most common
# local failure, and every later step fails obscurely because of it.
if ! docker info >/dev/null 2>&1; then
  die 'the Docker daemon is not reachable' \
      'Start Docker Desktop, or `orb start`, or `colima start`.' \
      'The client being installed is not enough — compose needs a running daemon.'
fi
ok 'Docker daemon reachable'

if [[ $CHECK_ONLY -eq 1 ]]; then
  printf '\n%s✓%s Prerequisites satisfied. Nothing was changed.\n' "$GREEN" "$RESET"
  exit 0
fi

# ---------------------------------------------------------------------------- environment file
step 'Environment file'

if [[ -f .env ]]; then
  ok '.env exists'

  # The failure this catches: .env was copied weeks ago, a variable has been added to .env.example
  # since, and the application starts and then fails on whichever request first needs it. Reported
  # rather than merged, because .env holds local edits this script must not overwrite.
  missing=""
  while IFS= read -r name; do
    grep -qaE "^[[:space:]]*#?[[:space:]]*${name}=" .env || missing+="  ${name}"$'\n'
  done < <(grep -aE '^[[:space:]]*#?[[:space:]]*[A-Z][A-Z0-9_]*=' .env.example \
            | sed -E 's/^[[:space:]]*#?[[:space:]]*//; s/=.*//' | sort -u)

  if [[ -n "$missing" ]]; then
    warn '.env is missing variables that .env.example documents:'
    printf '%s' "$missing" | sed "s/^/    ${DIM}/; s/$/${RESET}/"
    warn 'Add them from .env.example. Not merged automatically — .env holds your own edits.'
  else
    ok '.env has every variable .env.example documents'
  fi
else
  cp .env.example .env
  ok 'created .env from .env.example'
  warn 'Every secret in it is a placeholder. Fine locally; never deploy these values.'
fi

# ---------------------------------------------------------------------------- node workspace
step 'Node workspace'

# --frozen-lockfile so a bootstrap cannot silently change the lockfile. If it is out of date that is a
# thing to fix deliberately, not a side effect of somebody setting up their machine.
if pnpm install --frozen-lockfile 2>&1 | tail -3; then
  ok 'dependencies installed'
else
  die 'pnpm install failed' \
      'If it reports the lockfile is out of date, run `pnpm install` without --frozen-lockfile' \
      'and commit the lockfile change as its own commit.'
fi

# The web app imports @nexora/design-tokens for its Tailwind preset and brand constants, so dist/ has
# to exist before `next build` or `next dev` can resolve it.
if pnpm build:packages 2>&1 | tail -3; then
  ok 'workspace packages built'
else
  die 'pnpm build:packages failed'
fi

# ---------------------------------------------------------------------------- infrastructure
step 'Local infrastructure'

# dev-up.sh owns compose: it starts PostgreSQL, Redis, MinIO, Mailpit, the OTel collector, Prometheus
# and Grafana, waits for each to be healthy, and creates the MinIO buckets. Delegated rather than
# duplicated so there is one definition of "the local stack is up".
if bash scripts/dev-up.sh 2>&1 | tail -8; then
  ok 'infrastructure up'
else
  die 'scripts/dev-up.sh failed' \
      'Inspect with: pnpm infra:logs' \
      'A stale volume is the usual cause — `pnpm infra:reset` recreates everything.'
fi

# ---------------------------------------------------------------------------- backend
step 'Backend'

# Migrations are applied by Flyway at API startup rather than here, and Hibernate then validates every
# entity against the resulting schema — so an entity that disagrees with a migration prevents boot.
# Building without tests here because the suites are the next step and they need the API running.
if mvn -B --no-transfer-progress -f backend/pom.xml -pl api -am install -DskipTests 2>&1 | tail -4; then
  ok 'backend built'
else
  die 'backend build failed'
fi

# ---------------------------------------------------------------------------- seed
if [[ $RUN_SEED -eq 1 ]]; then
  step 'Development data'
  warn 'Seeding needs the API running. Start it in another terminal:'
  printf '      %sscripts/run-api.sh%s\n' "$DIM" "$RESET"
  printf '      %sthen: pnpm seed%s\n' "$DIM" "$RESET"
  # Deliberately not started here. A bootstrap script that backgrounds a server leaves a process
  # nobody owns and no way to read its log, and seed-dev.sh drives the HTTP API rather than INSERTing
  # — precisely so a seeded post has an outbox row and a seeded follow has a counter increment.
fi

# ---------------------------------------------------------------------------- verdict
step 'Repository checks'
if bash scripts/verify.sh 2>&1 | tail -4; then
  ok 'repository checks pass'
else
  warn 'scripts/verify.sh reported problems. Not fatal for local work; fix before opening a PR.'
fi

cat <<EOF

${GREEN}✓${RESET} Bootstrap complete.

  Next:
    ${DIM}scripts/run-api.sh${RESET}          the API on :8080
    ${DIM}pnpm seed${RESET}                   eight accounts, a follow graph, posts, a conversation
    ${DIM}pnpm dev:web${RESET}                the product app on :3000
    ${DIM}pnpm dev:admin${RESET}              the moderation console on :3200
    ${DIM}pnpm verify${RESET}                 every end-to-end suite against the running API

  Seeded sign-in after \`pnpm seed\` — see the addresses it prints. Staff is a separate
  account from the eight, deliberately: a staff role on an account that also posts makes
  the MFA gate refuse every route for it, including /users/me.
EOF
