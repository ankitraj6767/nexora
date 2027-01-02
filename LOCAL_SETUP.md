# Local Setup

Use this guide to bring up a local development stack from a clean clone. Initial dependency downloads
and builds may take longer on an uncached machine.

## Prerequisites

| Tool    | Version                  | Check                                                                                 |
| ------- | ------------------------ | ------------------------------------------------------------------------------------- |
| Java    | 21 (Temurin recommended) | `java -version`                                                                       |
| Maven   | 3.9+                     | `mvn -v`                                                                              |
| Node    | 22                       | `node -v`                                                                             |
| pnpm    | 9.15.4                   | `pnpm -v` — install with `corepack enable && corepack prepare pnpm@9.15.4 --activate` |
| Flutter | 3.44.2 (Dart 3.12.2)     | `flutter --version` (mobile only)                                                     |
| Docker  | 24+ with Compose v2      | `docker compose version`                                                              |

FFmpeg and FFprobe are needed for local video transcoding and voice-note duration probing outside
Docker (for example, `brew install ffmpeg` or `apt install ffmpeg`). The required transcoder mode
fails startup if the encoder is unavailable; the default auto mode reports the capability honestly.

## Steps

All four client applications exist. These steps start a local development stack; feature coverage,
test results and release readiness are tracked separately in [TODO.md](TODO.md) and the
[testing strategy](docs/testing/TEST_STRATEGY.md).

From a clean clone, run these commands at the repository root:

```bash
cp .env.example .env
corepack enable
corepack prepare pnpm@9.15.4 --activate
pnpm install --frozen-lockfile
pnpm infra:up                       # PostgreSQL, Redis, MinIO and other local dependencies
pnpm build:packages                 # design tokens and generated API types
bash scripts/run-api.sh 2>&1 | tee /tmp/nexora-api.log
```

The API wrapper installs the shared platform and sets the dedicated development ports. Flyway
migrates at API startup. Leave this terminal running; in a second terminal at the repository root,
wait for `http://localhost:8080/actuator/health` to respond successfully before continuing.

```bash
# Optional, for a disposable development database only:
pnpm seed http://localhost:8080 /tmp/nexora-api.log
# Optional local end-to-end verification (creates synthetic fixture data):
scripts/verify-all.sh http://localhost:8080 /tmp/nexora-api.log
```

Run each client in its own terminal from the repository root:

```bash
pnpm dev:web                            # http://localhost:3000
pnpm dev:admin                          # http://localhost:3200
pnpm --filter @nexora/creator-studio dev # http://localhost:3300
bash scripts/run-realtime.sh            # ws://localhost:8081/ws — messaging/presence
```

For mobile, install the pinned Flutter toolchain and the Android or iOS SDK as appropriate.
From the repository root:

```bash
cd apps/mobile
flutter pub get
flutter gen-l10n
flutter run --dart-define=NEXORA_API_URL=http://10.0.2.2:8080  # Android emulator
```

On an iOS simulator use `http://localhost:8080` instead; physical devices need the host's LAN address
and a reachable API. See [apps/mobile/README.md](apps/mobile/README.md) for platform prerequisites
and verification commands. These are development instructions, not a signed device or release
qualification.

## A port collision will silently give you the wrong database

Read this before running `docker compose up` directly.

The compose file publishes PostgreSQL on 5432 and Redis on 6379. Those are the right defaults, and on
a developer machine they are frequently already taken — by Homebrew, by Postgres.app, by another
project. The failure mode is not a clear error:

- the container starts and reports healthy;
- `docker ps` shows `0.0.0.0:5432->5432/tcp`, because that mapping is inside the Docker VM;
- the application connects successfully — **to the other server**;
- your migrations, your rows and your Redis keys all go somewhere you are not looking.

This happened during development of this repository, twice. The application had been reading a
Homebrew Redis 8.4 and a host PostgreSQL for an hour before the mismatch was spotted, and it was only
spotted because that other PostgreSQL happened to have a role our container did not.

`scripts/dev-up.sh` exists for this. It publishes PostgreSQL on **55432** and Redis on **56379**,
warns if even those are occupied, and prints the exact environment the backend needs. Override with
`POSTGRES_PORT` and `REDIS_PORT` if you prefer different ones.

```bash
eval "$(scripts/dev-up.sh)"        # start and export
scripts/dev-up.sh --print          # just the exports
scripts/dev-up.sh --down           # stop
```

If you insist on the defaults, confirm what is actually answering before trusting it:

```bash
docker exec nexora-postgres psql -U nexora -d nexora -c "select 1"   # the container
psql -h localhost -p 5432 -U nexora -d nexora -c "select 1"          # what your app will reach
```

## Database roles

Two logins, as in production (`docs/operations/DATABASE_ACCESS.md` §2):

| Login        | Password                | Used by                                     | Can                                                           |
| ------------ | ----------------------- | ------------------------------------------- | ------------------------------------------------------------- |
| `nexora`     | `nexora_local_only`     | Flyway (`NEXORA_DB_MIGRATION_USER`), psql   | everything — it owns the schema                               |
| `nexora_api` | `nexora_api_local_only` | the API pool (`SPRING_DATASOURCE_USERNAME`) | DML via `nexora_app`; `INSERT`/`SELECT` only on the audit log |

A **fresh** volume gets `nexora_api` from `infrastructure/docker/postgres/initdb` automatically.
An **existing** volume (anything created before this change) needs it once — the container keeps
running, no data is touched, and it is safe to repeat:

```bash
infrastructure/docker/postgres/ensure-app-role.sh
# with dev-up's container name and defaults; override NEXORA_POSTGRES_CONTAINER if yours differs
```

Then start the API with the split (the grants arrive with migration V1050, which Flyway applies as
`nexora` on that boot):

```bash
SPRING_DATASOURCE_USERNAME=nexora_api SPRING_DATASOURCE_PASSWORD=nexora_api_local_only \
NEXORA_DB_MIGRATION_USER=nexora NEXORA_DB_MIGRATION_PASSWORD=nexora_local_only \
  scripts/run-api.sh
```

Nothing is required: with none of these set the API connects as `nexora` for both, exactly as
before, and logs `Database login 'nexora' owns … the grant layer … is NOT in force`. To check which
you are running, `curl -s localhost:8080/actuator/prometheus | grep nexora_db_app_role_privileged`
(`0` = split in force).

## Ports

| Service        | Port      | Notes                                                                                                    |
| -------------- | --------- | -------------------------------------------------------------------------------------------------------- |
| API            | 8080      | `/api/v1`, `/swagger-ui.html`, `/actuator/health`                                                        |
| Realtime       | 8081      | `/ws`, `/actuator/health`. Serves nothing else — asserted by `scripts/smoke-realtime.sh`                 |
| Web            | 3000      | `apps/web` — `pnpm dev:web`                                                                              |
| Admin          | 3200      | `apps/admin`, the staff console — `pnpm dev:admin`                                                       |
| Creator Studio | 3300      | `apps/creator-studio` — `pnpm --filter @nexora/creator-studio dev`                                       |
| PostgreSQL     | **55432** | `nexora` / `nexora` / `nexora_local_only`. 5432 in the compose default; `dev-up.sh` moves it — see above |
| Redis          | **56379** | no password locally. 6379 in the compose default; `dev-up.sh` moves it                                   |
| MinIO API      | 9000      | `nexora_minio` / `nexora_minio_local_only`                                                               |
| MinIO console  | 9001      |                                                                                                          |
| Mailpit        | 8025      | Mailpit UI for an explicitly configured local SMTP provider; default log mail prints to the API console  |
| OTel collector | 4317/4318 |                                                                                                          |
| Prometheus     | 9090      |                                                                                                          |
| Grafana        | 3001      | `admin` / `admin`                                                                                        |

## Seeded accounts

```bash
pnpm seed http://localhost:8080 /tmp/nexora-api.log  # explicit API log path
```

Needs the API already running, because it drives the HTTP API rather than the database. Safe to re-run:
handles are fixed rather than timestamped, an account that already exists is signed in instead of
registered, and every graph and content step tolerates "already done" — so running it twice does not
double anybody's follower count. A repeat run reports `accounts created: 0   reused: 9   problems: 0`
and exits 0.

**One step is not idempotent, on purpose:** the group conversation "River walk" is created again on
every run, because a group has no natural key — two groups with the same title and members are
legitimately different groups. Searching the inbox by title to avoid it would make a genuine duplicate
impossible to seed deliberately, so the duplication is stated rather than worked around.

It refuses to run against a non-local base URL, because it prints known passwords to the terminal.
`NEXORA_SEED_ALLOW_REMOTE=1` overrides that, and should not be used.

**Password for every account below: `nexora-dev-seed-passphrase`.** Emails are `<handle>@nexora.dev`.
The password is deliberately long and deliberately unrelated to any handle — `PasswordPolicy` refuses a
password containing the handle or the email local part, compared _folded_, so a handle-derived password
fails registration outright.

| Handle  | Name                | Role               | What it is for                                                                                    |
| ------- | ------------------- | ------------------ | ------------------------------------------------------------------------------------------------- |
| `amara` | Amara Okafor        | `USER`             | The busiest account: followers, two friends, public/followers/private posts, a DM thread, a group |
| `bela`  | Béla Kovács         | `USER`             | Friend of `amara`; tightened privacy settings, so gates are visible                               |
| `chen`  | Chen Wei            | `USER`             | Kept the default `WHO_CAN_MESSAGE`, so `amara`'s DM sits in a **message request**                 |
| `dara`  | Dara Ó Súilleabháin | `USER`             | Friend of `amara`; member of the group conversation                                               |
| `eshe`  | Eshe Ndiaye         | `USER`             | Friend of `chen`                                                                                  |
| `farid` | Farid Haddad        | `USER`             | Follower only — the plain stranger-ish case                                                       |
| `gita`  | Gita Raman          | `CREATOR`          | Filed the seeded moderation report; owns the page `bridgeworks-studio`                            |
| `hana`  | Hana Yoshida        | `USER`             | Subject of the seeded report                                                                      |
| `nadia` | Nadia Farrell       | `SENIOR_MODERATOR` | The staff account, for `apps/admin`. **Enrol TOTP before using it**                               |

Two things about `nadia` are deliberate and were learned by getting them wrong:

- **It is a separate account from the eight.** The first version granted the role to `@hana`, who also
  posts. `AuthorizationInterceptor` refuses a staff principal whose session carries no second factor on
  **every** route, including `/users/me` — so on the next run that account could not do any of the
  ordinary user things the seed needs it to do. A staff account and a content account cannot be the
  same account.
- **`SENIOR_MODERATOR`, not `ADMIN`.** It is the widest role usable with an authenticator app instead of
  a passkey, so it can actually sign in to the console today. An `ADMIN` seed would be a role nobody
  could use until hardware was enrolled.

The role grant is the one step that is a SQL `INSERT` rather than an API call. That is not a shortcut:
granting a role needs `admin:role:grant`, held only by `ADMIN`, and `ADMIN` requires a passkey — so the
**first** staff role in any deployment comes from the database. It is the ordering
[`docs/operations/RUNBOOKS.md`](docs/operations/RUNBOOKS.md) already prescribes. The seed clears the
principal cache afterwards so the grant is visible immediately rather than after 30 seconds.

To create an account by hand instead, register through the API — the verification code appears in the
API console, because the local mail provider is `log`. `scripts/smoke-auth.sh` does exactly that.

`NEXORA_BOOTSTRAP_ADMIN_ENABLED` is honoured **only** when `NEXORA_ENV` is `local` or `test`. The
application refuses to start if it is `true` in staging or production.

## What runs where

Local development uses no external provider. Every integration has a `log` or `noop` implementation:

| Concern          | Local                               | Effect                                                                                                 |
| ---------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Email            | `NEXORA_MAIL_PROVIDER=log`          | Default verification messages printed to the API console; Mailpit is available for explicit local SMTP |
| SMS / OTP        | `NEXORA_SMS_PROVIDER=log`           | The code is printed to the API console                                                                 |
| Push             | `NEXORA_PUSH_PROVIDER=noop`         | In-app notifications work; push is a no-op and the UI does not pretend otherwise                       |
| Malware scanning | `NEXORA_MALWARE_SCANNER=noop`       | Uploads skip scanning locally. In production it **fails closed**                                       |
| Object storage   | MinIO                               | Same S3 API path as production                                                                         |
| Search           | `NEXORA_SEARCH_ENGINE=postgres`     | PostgreSQL FTS                                                                                         |
| Events           | `NEXORA_EVENTS_TRANSPORT=inprocess` | Outbox drain publishes in-process                                                                      |
| OAuth            | unconfigured                        | Provider buttons are **hidden**; the endpoint returns `501 NOT_IMPLEMENTED`                            |

You never need production credentials to build, test or debug a feature. If you think you do, the
abstraction is missing and that is the bug to fix.

## Common tasks

```bash
# --- works today --------------------------------------------------------
# Rebuild and install the shared kernel plus the API
scripts/mvnq.sh -pl api -am install -DskipTests

# Start a clean database ONLY if you intend to discard the disposable local database.
# Flyway re-applies migrations on the next boot.
docker compose -f infrastructure/docker/docker-compose.yml rm -sf postgres
docker volume rm nexora_postgres-data
eval "$(scripts/dev-up.sh)"

# Verify (needs the API log; see step 4 above)
scripts/verify-all.sh http://localhost:8080 /tmp/nexora-api.log
scripts/verify-schema.sh          # schema invariants only, no API needed

# Add a migration: create database/migrations/V1NNN__description.sql and restart
# the API. Flyway applies it at boot. Editing an applied migration changes its
# checksum and Flyway will refuse to start - drop the volume and rebuild instead.

# JUnit — the default suite runs without service configuration; real-PG tests are opt-in
pnpm backend:test

# Regenerate the API types from the running API
pnpm --filter @nexora/contracts sync && pnpm --filter @nexora/contracts build
pnpm --filter @nexora/contracts check   # fails if the committed copy has drifted

# Browser suites. Require the local API and its log; follow TESTING.md for fixture prerequisites.
NEXORA_API_LOG=/tmp/nexora-api.log pnpm --filter @nexora/web test:e2e
NEXORA_API_LOG=/tmp/nexora-api.log pnpm --filter @nexora/admin test:e2e
NEXORA_API_LOG=/tmp/nexora-api.log pnpm --filter @nexora/creator-studio test:e2e

# Mobile (from repository root)
(cd apps/mobile && flutter pub get && flutter gen-l10n && flutter analyze --fatal-infos && flutter test --concurrency=2)
```

## Troubleshooting

| Symptom                                                            | Cause                                                                                                                              | Fix                                                                                                |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Backend exits at startup with `CHANGE_ME` in the message           | A required secret is still a placeholder                                                                                           | Set it in `.env`. This check is deliberate                                                         |
| Backend exits with "endpoint has no authorization declaration"     | A controller method lacks `@PermitAnonymous` or `@RequiresPermission`                                                              | Add the declaration. Deny-by-default is intentional (`adr/0007`)                                   |
| `Connection refused: localhost:5432`                               | Compose not up, or still starting                                                                                                  | `pnpm infra:logs`; PostgreSQL takes ~5 s                                                           |
| Flyway checksum mismatch                                           | An applied migration was edited                                                                                                    | Migrations are immutable once applied. `pnpm infra:reset`, or write a new migration                |
| `INVALID_CURSOR` while clicking around                             | A cursor from another account or endpoint, or older than 1 hour                                                                    | Expected — cursors are bound to `{principal, endpoint}` (`adr/0006`)                               |
| `404` on a post you can see in the database                        | The privacy gate denied it                                                                                                         | Expected. Check audience, block state and the viewer's relationship                                |
| `429` on login after a few attempts                                | Rate limiter working                                                                                                               | Wait for the local limit window to expire; never clear a shared cache                              |
| Login fails while Redis is down                                    | Security-critical limiters **fail closed** by design (`adr/0003`)                                                                  | Start Redis. This is not a bug                                                                     |
| Media stuck in `PROCESSING`                                        | Worker not running, or ffmpeg missing                                                                                              | Start `nexora-workers`; check `NEXORA_FFMPEG_PATH`                                                 |
| MinIO `NoSuchBucket`                                               | The bucket step in `dev-up.sh` did not run or did not finish                                                                       | `pnpm infra:up` again; check `pnpm infra:logs` for the `mc mb` step                                |
| Staff account gets `MFA_REQUIRED` on every route, even `/users/me` | Working as designed. A staff principal with no second factor in its session is refused everywhere except the routes that enrol one | Enrol TOTP for that account. Do not grant a staff role to an account you also use as a normal user |
| Verification email never arrives                                   | Default log provider writes it to the API log                                                                                      | Check `/tmp/nexora-api.log`; Mailpit UI is at http://localhost:8025 for local SMTP                 |
| Testcontainers cannot start                                        | Docker not running, or no socket permission                                                                                        | Start Docker; on Colima set `DOCKER_HOST`                                                          |
| Web shows a stale API type                                         | The committed OpenAPI document has drifted from the running API                                                                    | `pnpm --filter @nexora/contracts sync && pnpm --filter @nexora/contracts build`                    |
| A suite fails with `HANDLE_TAKEN`                                  | Two `verify-all.sh` runs overlapped; fixture handles come from `date +%s`                                                          | Wait for the first to finish and re-run. Do not run two at once                                    |

## Running only what you need

Most backend work needs only `api`:

```bash
pnpm infra:up
bash scripts/run-api.sh 2>&1 | tee /tmp/nexora-api.log
```

Add `nexora-workers` when touching media, feeds, notifications or retention; add `nexora-realtime`
when touching messaging or presence. `scripts/dev.sh` starts all three with prefixed logs.

## Everything in containers (`apps` profile)

For a production-shaped stack without a JDK or Node on the host — reviewing a branch, reproducing an image-only
bug, demoing — the compose file has an opt-in `apps` profile that builds and runs `api`, `realtime`, `workers`,
`web`, `admin` and `creator-studio` from the same Dockerfiles CI uses. Plain `docker compose up` is unchanged and
starts none of them.

```bash
cp -n .env.example .env                       # optional; read by every app container when present
docker compose -f infrastructure/docker/docker-compose.yml --profile apps up -d --build
docker compose -f infrastructure/docker/docker-compose.yml --profile apps ps    # wait for backend-ready: healthy
docker compose -f infrastructure/docker/docker-compose.yml logs -f api > /tmp/nexora-api.log &
scripts/seed-dev.sh http://localhost:8080 /tmp/nexora-api.log
docker compose -f infrastructure/docker/docker-compose.yml --profile apps down  # stop (volumes kept)
```

How it starts: PostgreSQL, Redis and MinIO become healthy → `migrate` applies the migrations as the schema owner
and exits → `api`, `realtime` and `workers` start with `NEXORA_FLYWAY_ENABLED=false` and the `nexora_api` login →
`backend-ready` (a probe container, because the JVM images are distroless and cannot run a healthcheck themselves)
turns healthy once all three readiness endpoints answer → the three Next.js apps start.

| Container        | Host port | Notes                                                                 |
| ---------------- | --------- | --------------------------------------------------------------------- |
| `api`            | 8080      | Outbox drain and media processing off, as in Kubernetes               |
| `realtime`       | 8081      |                                                                       |
| `workers`        | 8082      | Actuator only (container port 8090); 8082 is where Prometheus scrapes |
| `web`            | 3000      |                                                                       |
| `admin`          | 3200      |                                                                       |
| `creator-studio` | 3300      |                                                                       |

Things to know:

- **It uses the compose defaults, 5432 and 6379**, not `dev-up.sh`'s 55432/56379 — read the port-collision
  section above. Inside the network the apps reach `postgres:5432` and `redis:6379` directly, so a host server on
  those ports does not capture them, but it will stop the containers from publishing.
- **An existing Postgres volume needs the `nexora_api` role once** (`infrastructure/docker/postgres/ensure-app-role.sh`,
  see "Database roles"). Without it `api` fails to connect.
- **The host-run and containerised stacks share ports**, so stop one before starting the other.
- **Browser uploads need `minio` to resolve on the host.** Presigned upload URLs are signed for
  `http://minio:9000`, the address the API uses. Add `127.0.0.1 minio` to `/etc/hosts`, or run the API on the host
  for media work.
- **Images are production builds.** No hot reload; rebuild with `--build` after a change. The web images send the
  `NEXORA_EDGE_BFF_SHARED_SECRET` the API expects (the local default unless `.env` sets one) and set
  `NEXORA_COOKIE_SECURE=false` because they are served over plain HTTP.
- ClamAV stays opt-in: add `--profile scanning` and set `NEXORA_MALWARE_SCANNER=clamav` in `.env`.
